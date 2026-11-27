"""Evaluate the demo support agent on a dataset, end to end.

Creates the dataset `support-regressions` from the demo's questions if it does not exist yet
(you can also create and edit it in the Inspectra UI), then runs every question 3 times,
grades each trial with local evaluators, a server-side code check and any judges you name,
and prints pass rate, pass@3 and pass^3. Pass a previous run id to compare against it.

Needs the ingest service and the worker running (`pnpm dev`).

    export INSPECTRA_API_KEY=insp_...
    python examples/run_eval.py                         # first run
    python examples/run_eval.py --baseline run_...      # compare with an earlier run
    python examples/run_eval.py --judge "Helpfulness"   # also grade with a judge
"""

from __future__ import annotations

import argparse

import inspectra
from demo_support_agent import _SCENARIO, QUESTIONS, support_agent
from inspectra._http import HttpClient, InspectraAPIError

DATASET = "support-regressions"


def ensure_dataset(http: HttpClient) -> None:
    try:
        http.get(f"/v1/datasets/{DATASET}")
        return
    except InspectraAPIError as err:
        if err.status != 404:
            raise
    http.post("/v1/datasets", {"name": DATASET, "description": "Demo support questions"})
    items = [
        {
            "input": {"question": question, "order_id": order_id, "mode": mode},
            # Healthy answers mention the order the customer asked about.
            "expected_output": {"must_contain": [order_id]} if mode == "ok" else None,
        }
        for question, order_id, mode in QUESTIONS
    ]
    http.post(f"/v1/datasets/{DATASET}/items", {"items": items})
    print(f"Created dataset {DATASET} with {len(items)} items.")


def target(item_input: dict) -> str:
    # The demo agent reads its (simulated) failure mode from a context variable.
    _SCENARIO.set((item_input["order_id"], item_input["mode"]))
    return support_agent(item_input["question"])


def mentions_order(input: dict, output: str, expected) -> tuple:
    ok = input["order_id"] in output
    return ok, "mentions the order" if ok else f"does not mention {input['order_id']}"


def no_apology(output: str) -> bool:
    return "something went wrong" not in output.lower()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--version-tag", default="demo-v1")
    parser.add_argument("--trials", type=int, default=3)
    parser.add_argument("--baseline", default=None, help="run id to compare against")
    parser.add_argument("--judge", action="append", default=[], help="judge name or id")
    args = parser.parse_args()

    inspectra.init(service_name="demo-support-agent", environment="eval")
    ensure_dataset(HttpClient())
    result = inspectra.evaluate(
        DATASET,
        target,
        version_tag=args.version_tag,
        trials=args.trials,
        judges=args.judge,
        evaluators=[mentions_order, no_apology],
        code_checks=[{"type": "max_latency_ms", "threshold_ms": 5000}],
        baseline_run_id=args.baseline,
    )
    print(f"\nRun id: {result.run_id} (pass it as --baseline next time)")


if __name__ == "__main__":
    main()
