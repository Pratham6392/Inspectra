"""evaluate(): run an agent over a dataset in Inspectra and get the run graded server-side.

    result = inspectra.evaluate("support-regressions", support_agent, version_tag="v2", trials=3)

Each item x trial runs `target(item["input"])` inside an `eval_case` root span. Every span
started under it (including auto-traced LLM calls) carries the run, item and trial, so the
backend links the trace to the trial and keeps it out of production views. Local evaluators
run here; judges and code checks run in the worker once the trace has arrived.
"""

from __future__ import annotations

import inspect
import sys
import time
import urllib.parse
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, TextIO, Tuple, Union

from opentelemetry import trace
from opentelemetry.trace import Status, StatusCode

from . import _attributes as attr
from . import _client
from ._context import span_attributes
from ._decorators import _serialize
from ._http import HttpClient, InspectraAPIError

# Read by the backend's OTLP mapper (packages/otel/src/map.ts).
ATTR_RUN_ID = "inspectra.eval.run_id"
ATTR_CASE_ID = "inspectra.eval.case_id"
ATTR_TRIAL = "inspectra.eval.trial"
# Plain names for people filtering spans in other tools.
ATTR_DATASET_ITEM_ID = "inspectra.dataset_item_id"
ATTR_TRIAL_INDEX = "inspectra.trial_index"
ATTR_VERSION_TAG = "inspectra.version_tag"

REGISTER_BATCH = 200
POLL_INTERVAL_S = 2.0
MAX_REASON = 2000

EvaluatorResult = Union[bool, Tuple[bool, str]]
Evaluator = Callable[..., EvaluatorResult]


@dataclass
class EvalResult:
    run_id: str
    status: str
    """`running` when wait=False or the wait timed out; `completed` once every trial is graded."""
    summary: Optional[Dict[str, Any]] = None
    items: List[Dict[str, Any]] = field(default_factory=list)
    """Server-side trials (with grader results) when waited for; else the local records."""
    comparison: Optional[Dict[str, Any]] = None
    timed_out: bool = False

    @property
    def pass_rate(self) -> Optional[float]:
        return (self.summary or {}).get("pass_rate")


def evaluate(
    dataset: str,
    target: Callable[[Any], Any],
    *,
    version_tag: Optional[str] = None,
    trials: int = 1,
    judges: Optional[Sequence[str]] = None,
    evaluators: Optional[Sequence[Evaluator]] = None,
    baseline_run_id: Optional[str] = None,
    wait: bool = True,
    code_checks: Optional[Sequence[Dict[str, Any]]] = None,
    timeout_s: float = 600,
) -> EvalResult:
    """Run `target` on every item of `dataset` (`trials` times each) as one eval run.

    dataset         dataset name or id (create it in the Inspectra UI first)
    judges          judge names or ids to grade every trial with
    evaluators      local checks: fn(output) or fn(input, output, expected), returning
                    a bool or (bool, reason)
    code_checks     server-side code checks, e.g. [{"type": "max_latency_ms", "threshold_ms": 5000}]
    baseline_run_id compare against this run once done (McNemar on paired items)
    wait            poll until every trial is graded (up to timeout_s) and print a summary

    A target that raises is recorded as a failed trial; the exception is never re-raised.
    API errors (unknown dataset, bad judge name) raise InspectraAPIError.
    """
    if trials < 1:
        raise ValueError("trials must be at least 1")
    http = HttpClient()
    _ensure_tracing()

    ds = http.get(f"/v1/datasets/{urllib.parse.quote(dataset, safe='')}")
    body: Dict[str, Any] = {"dataset": ds["id"], "trials": trials}
    if version_tag:
        body["version_tag"] = version_tag
    if judges:
        body["judges"] = list(judges)
    if code_checks:
        body["code_checks"] = list(code_checks)
    run = http.post("/v1/eval-runs", body)
    run_id = run["id"]

    records = []
    for item in ds.get("items", []):
        for trial in range(trials):
            records.append(_run_case(run_id, item, trial, version_tag, target, evaluators or ()))

    _client.flush()
    for start in range(0, len(records), REGISTER_BATCH):
        http.post(f"/v1/eval-runs/{run_id}/items", {"items": records[start : start + REGISTER_BATCH]})

    result = EvalResult(run_id=run_id, status=run.get("status", "running"), items=records)
    if not wait:
        return result

    deadline = time.monotonic() + timeout_s
    while True:
        state = http.get(f"/v1/eval-runs/{run_id}")
        if state.get("status") != "running" or time.monotonic() >= deadline:
            break
        time.sleep(POLL_INTERVAL_S)
    result.status = state.get("status", "running")
    result.summary = state.get("summary_metrics")
    result.items = state.get("items", [])
    result.timed_out = result.status == "running"
    if baseline_run_id and not result.timed_out:
        try:
            result.comparison = http.get(
                f"/v1/eval-runs/{run_id}/compare?baseline={urllib.parse.quote(baseline_run_id, safe='')}"
            )
        except InspectraAPIError as err:
            print(f"inspectra: baseline comparison failed: {err}", file=sys.stderr)
    print_summary(result)
    return result


def _ensure_tracing() -> None:
    if _client._provider is None and _client.init() is None:
        print(
            "inspectra: tracing is off, so the server cannot grade these trials "
            "(set INSPECTRA_API_KEY and call inspectra.init()).",
            file=sys.stderr,
        )


def _run_case(
    run_id: str,
    item: Dict[str, Any],
    trial: int,
    version_tag: Optional[str],
    target: Callable[[Any], Any],
    evaluators: Sequence[Evaluator],
) -> Dict[str, Any]:
    """Runs one trial in its own trace and returns the record to register with the API."""
    item_id = item["id"]
    attrs: Dict[str, Union[str, int]] = {
        ATTR_RUN_ID: run_id,
        ATTR_CASE_ID: item_id,
        ATTR_TRIAL: trial,
        ATTR_DATASET_ITEM_ID: item_id,
        ATTR_TRIAL_INDEX: trial,
    }
    if version_tag:
        attrs[ATTR_VERSION_TAG] = version_tag

    results: List[Dict[str, Any]] = []
    with span_attributes(attrs):
        # A fresh root: an eval case never nests under whatever span the caller is in.
        span = _client.tracer().start_span("eval_case", context=trace.set_span_in_context(trace.INVALID_SPAN))
        span.set_attribute(attr.SPAN_KIND, attr.KINDS["agent"])
        span.set_attribute("inspectra.span.kind", "agent")
        span.set_attribute(attr.INPUT_VALUE, _serialize(item.get("input")))
        trace_id = format(span.get_span_context().trace_id, "032x")
        output: Any = None
        error: Optional[BaseException] = None
        with trace.use_span(span, end_on_exit=False):
            try:
                output = target(item.get("input"))
            except Exception as err:  # noqa: BLE001 - a failing target is a failed trial
                error = err
        if error is not None:
            span.record_exception(error)
            span.set_status(Status(StatusCode.ERROR, str(error)))
            results.append(_local("target", False, f"target raised {type(error).__name__}: {error}"))
        else:
            if output is not None:
                span.set_attribute(attr.OUTPUT_VALUE, _serialize(output))
            span.set_status(Status(StatusCode.OK))
        span.end()

    if error is None:
        for fn in evaluators:
            results.append(_run_evaluator(fn, item.get("input"), output, item.get("expected_output")))
    return {
        "dataset_item_id": item_id,
        "trial_index": trial,
        "trace_id": trace_id,
        "grader_results": results,
    }


def _local(name: str, passed: bool, reason: str) -> Dict[str, Any]:
    return {"name": name[:200], "passed": passed, "reason": reason[:MAX_REASON]}


def _wants_three_args(fn: Callable[..., Any]) -> bool:
    try:
        params = inspect.signature(fn).parameters.values()
    except (TypeError, ValueError):
        return False
    if any(p.kind == p.VAR_POSITIONAL for p in params):
        return True
    positional = [p for p in params if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD)]
    return len(positional) >= 3


def _run_evaluator(fn: Evaluator, input: Any, output: Any, expected: Any) -> Dict[str, Any]:
    name = getattr(fn, "__name__", None) or type(fn).__name__
    try:
        value = fn(input, output, expected) if _wants_three_args(fn) else fn(output)
    except Exception as err:  # noqa: BLE001 - a broken evaluator fails its check, not the run
        return _local(name, False, f"evaluator raised {type(err).__name__}: {err}")
    if isinstance(value, tuple):
        passed, reason = (bool(value[0]), str(value[1]) if len(value) > 1 else "")
    else:
        passed, reason = bool(value), ""
    return _local(name, passed, reason or ("passed" if passed else "failed"))


def _pct(value: Optional[float]) -> str:
    return "-" if value is None else f"{value * 100:.1f}%"


def _signed(value: Optional[float], pct: bool) -> str:
    if value is None:
        return "-"
    return f"{value * 100:+.1f} pts" if pct else f"{value:+.2f}"


def print_summary(result: EvalResult, out: Optional[TextIO] = None) -> None:
    """Prints the run's metrics, and the baseline comparison when there is one."""
    out = out or sys.stdout
    s = result.summary or {}
    k = s.get("k", "k")
    latency = s.get("avg_latency_ms")
    rows = [
        ("pass rate", _pct(s.get("pass_rate"))),
        (f"pass@{k}", _pct(s.get("pass_at_k"))),
        (f"pass^{k}", _pct(s.get("pass_pow_k"))),
        ("avg latency", "-" if latency is None else f"{latency:.0f} ms"),
        ("total cost", f"${s.get('total_cost_usd', 0) or 0:.4f}"),
        ("graded trials", f"{s.get('graded_trials', 0)}/{s.get('total_trials', 0)}"),
    ]
    status = "timed out (still grading)" if result.timed_out else result.status
    print(f"\nInspectra eval run {result.run_id}: {status}", file=out)
    width = max(len(r[0]) for r in rows)
    for label, value in rows:
        print(f"  {label:<{width}}  {value}", file=out)

    c = result.comparison
    if not c:
        return
    print(f"\nvs baseline {c['baseline']['id']}:", file=out)
    for key, label, pct in (
        ("pass_rate", "pass rate", True),
        ("pass_at_k", "pass@k", True),
        ("pass_pow_k", "pass^k", True),
        ("avg_latency_ms", "avg latency ms", False),
        ("total_cost_usd", "total cost $", False),
    ):
        d = c.get("deltas", {}).get(key, {})
        print(f"  {label:<{width}}  {_signed(d.get('delta'), pct)}", file=out)
    m = c.get("mcnemar", {})
    print(
        f"  McNemar: {m.get('improved', 0)} improved, {m.get('regressed', 0)} regressed, "
        f"p={m.get('p_value', 1):.3g}. {m.get('note', '')}",
        file=out,
    )
    for warning in c.get("warnings", []):
        print(f"  warning: {warning}", file=out)
