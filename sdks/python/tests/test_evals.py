"""evaluate() with mocked HTTP and flush. Run: .venv/bin/python -m unittest discover -s tests"""

from __future__ import annotations

import io
import unittest
from typing import Any, Dict, List, Optional
from unittest import mock

from opentelemetry import trace

import inspectra
from _otel import EXPORTER as _EXPORTER
from inspectra import _evals
from inspectra._http import InspectraAPIError

DATASET = {
    "id": "ds_1",
    "name": "support",
    "current_version": 1,
    "items": [
        {"id": "dsi_a", "input": "Where is A100?", "expected_output": {"must_contain": ["A100"]}},
        {"id": "dsi_b", "input": "boom", "expected_output": None},
    ],
}

SUMMARY = {
    "pass_rate": 0.5,
    "pass_at_k": 0.5,
    "pass_pow_k": 0.5,
    "avg_latency_ms": 12.0,
    "total_cost_usd": 0.001,
    "total_trials": 6,
    "graded_trials": 6,
    "k": 3,
}


class FakeHttp:
    """Records calls; answers like the ingest API. Polls report `running` once, then done."""

    def __init__(self, polls_before_done: int = 1, compare: Optional[Dict[str, Any]] = None) -> None:
        self.calls: List[tuple] = []
        self.polls_left = polls_before_done
        self.compare = compare

    def get(self, path: str) -> Any:
        self.calls.append(("GET", path, None))
        if path.startswith("/v1/datasets/"):
            if path.endswith("/missing"):
                raise InspectraAPIError(404, "not_found", "Dataset not found")
            return DATASET
        if "/compare" in path:
            return self.compare
        status = "running" if self.polls_left > 0 else "completed"
        self.polls_left -= 1
        return {"id": "run_1", "status": status, "summary_metrics": SUMMARY, "items": [{"id": "eri"}]}

    def post(self, path: str, body: Any) -> Any:
        self.calls.append(("POST", path, body))
        if path == "/v1/eval-runs":
            return {"id": "run_1", "status": "running"}
        return {"items": []}

    def posted(self, path: str) -> List[Any]:
        return [c[2] for c in self.calls if c[0] == "POST" and c[1] == path]


def support_agent(question: str) -> str:
    if question == "boom":
        raise RuntimeError("tool exploded")

    @inspectra.observe(kind="tool")
    def lookup(order_id: str) -> str:
        return f"{order_id} shipped"

    return f"Order {lookup('A100')}"


def mentions_order(output):
    return "A100" in output


def matches_expected(input, output, expected):
    if not expected:
        return True
    missing = [s for s in expected["must_contain"] if s not in output]
    return (not missing, f"missing {missing}" if missing else "all present")


def broken_evaluator(output):
    raise ValueError("bad evaluator")


class EvaluateTests(unittest.TestCase):
    def setUp(self) -> None:
        _EXPORTER.clear()
        self.out = io.StringIO()
        patches = [
            mock.patch.object(_evals, "_ensure_tracing"),
            mock.patch.object(_evals._client, "flush", return_value=True),
            mock.patch.object(_evals.time, "sleep"),
            mock.patch.object(_evals.sys, "stdout", self.out),
        ]
        self.mocks = [p.start() for p in patches]
        self.flush = self.mocks[1]
        for p in patches:
            self.addCleanup(p.stop)

    def run_eval(self, http: FakeHttp, **kwargs: Any) -> inspectra.EvalResult:
        with mock.patch.object(_evals, "HttpClient", return_value=http):
            return inspectra.evaluate("support", support_agent, **kwargs)

    def test_runs_every_item_times_trials_and_registers_after_flush(self):
        http = FakeHttp()
        order: List[str] = []
        self.flush.side_effect = lambda *a, **k: order.append("flush") or True
        original_post = http.post

        def post(path, body):
            if path.endswith("/items"):
                order.append("register")
            return original_post(path, body)

        http.post = post  # type: ignore[assignment]
        result = self.run_eval(http, trials=3, version_tag="v2", judges=["Helpfulness"])

        run_body = http.posted("/v1/eval-runs")[0]
        self.assertEqual(run_body, {"dataset": "ds_1", "trials": 3, "version_tag": "v2", "judges": ["Helpfulness"]})
        items = http.posted("/v1/eval-runs/run_1/items")[0]["items"]
        self.assertEqual(len(items), 6)
        self.assertEqual(sorted({(i["dataset_item_id"], i["trial_index"]) for i in items}), [
            ("dsi_a", 0), ("dsi_a", 1), ("dsi_a", 2), ("dsi_b", 0), ("dsi_b", 1), ("dsi_b", 2),
        ])
        self.assertEqual(len({i["trace_id"] for i in items}), 6, "each trial is its own trace")
        self.assertEqual(order, ["flush", "register"])
        self.assertEqual(result.status, "completed")
        self.assertEqual(result.pass_rate, 0.5)
        self.assertIn("pass@3", self.out.getvalue())

    def test_stamps_eval_attributes_on_every_span(self):
        http = FakeHttp()
        self.run_eval(http, trials=1, version_tag="v2")
        spans = _EXPORTER.get_finished_spans()
        tool_spans = [s for s in spans if s.name == "lookup"]
        roots = [s for s in spans if s.name == "eval_case"]
        self.assertEqual(len(roots), 2)
        self.assertEqual(len(tool_spans), 1)
        for span in spans:
            self.assertEqual(span.attributes["inspectra.eval.run_id"], "run_1")
            self.assertEqual(span.attributes["inspectra.version_tag"], "v2")
            self.assertEqual(span.attributes["inspectra.trial_index"], 0)
            self.assertEqual(span.attributes["inspectra.eval.trial"], 0)
            self.assertEqual(span.attributes["inspectra.dataset_item_id"], span.attributes["inspectra.eval.case_id"])
        self.assertEqual(tool_spans[0].attributes["inspectra.dataset_item_id"], "dsi_a")
        self.assertIsNone(roots[0].parent)
        registered = {i["dataset_item_id"]: i["trace_id"] for i in http.posted("/v1/eval-runs/run_1/items")[0]["items"]}
        self.assertEqual(registered["dsi_a"], format(tool_spans[0].context.trace_id, "032x"))

    def test_target_that_raises_is_a_failed_trial_not_an_exception(self):
        http = FakeHttp()
        self.run_eval(http, trials=1, evaluators=[mentions_order])
        items = {i["dataset_item_id"]: i for i in http.posted("/v1/eval-runs/run_1/items")[0]["items"]}
        failed = items["dsi_b"]["grader_results"]
        self.assertEqual(len(failed), 1, "evaluators are skipped when the target raised")
        self.assertEqual(failed[0]["name"], "target")
        self.assertFalse(failed[0]["passed"])
        self.assertIn("RuntimeError: tool exploded", failed[0]["reason"])
        root = [s for s in _EXPORTER.get_finished_spans() if s.name == "eval_case" and s.attributes["inspectra.dataset_item_id"] == "dsi_b"][0]
        self.assertEqual(root.status.status_code, trace.StatusCode.ERROR)

    def test_local_evaluators_one_or_three_args_bool_or_tuple(self):
        http = FakeHttp()
        self.run_eval(http, trials=1, evaluators=[mentions_order, matches_expected, broken_evaluator])
        results = http.posted("/v1/eval-runs/run_1/items")[0]["items"][0]["grader_results"]
        by_name = {r["name"]: r for r in results}
        self.assertTrue(by_name["mentions_order"]["passed"])
        self.assertTrue(by_name["matches_expected"]["passed"])
        self.assertEqual(by_name["matches_expected"]["reason"], "all present")
        self.assertFalse(by_name["broken_evaluator"]["passed"])
        self.assertIn("bad evaluator", by_name["broken_evaluator"]["reason"])

    def test_no_wait_returns_immediately_with_local_records(self):
        http = FakeHttp()
        result = self.run_eval(http, wait=False)
        self.assertEqual(result.status, "running")
        self.assertEqual(len(result.items), 2)
        self.assertFalse([c for c in http.calls if c[1] == "/v1/eval-runs/run_1"])

    def test_times_out_and_says_so(self):
        http = FakeHttp(polls_before_done=10_000)
        result = self.run_eval(http, timeout_s=0)
        self.assertTrue(result.timed_out)
        self.assertIn("timed out", self.out.getvalue())

    def test_baseline_comparison_is_printed(self):
        compare = {
            "baseline": {"id": "run_0"},
            "deltas": {"pass_rate": {"baseline": 0.8, "candidate": 0.5, "delta": -0.3}},
            "mcnemar": {"improved": 0, "regressed": 3, "p_value": 0.25, "note": "Not significant."},
            "warnings": [],
        }
        result = self.run_eval(FakeHttp(compare=compare), baseline_run_id="run_0")
        self.assertEqual(result.comparison, compare)
        text = self.out.getvalue()
        self.assertIn("vs baseline run_0", text)
        self.assertIn("-30.0 pts", text)
        self.assertIn("3 regressed", text)

    def test_unknown_dataset_raises_api_error(self):
        with mock.patch.object(_evals, "HttpClient", return_value=FakeHttp()):
            with self.assertRaises(InspectraAPIError):
                inspectra.evaluate("missing", support_agent)


if __name__ == "__main__":
    unittest.main()
