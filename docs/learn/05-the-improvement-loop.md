# Lesson 05: The Improvement Loop

## Why this lesson matters most

Seeing failures is useful. Fixing them _without breaking something else_, and proving it, is what
teams actually pay for. Observability tells you what went wrong; evals tell you whether your fix
worked. Put them in a loop and every production failure makes the agent permanently better.

## The loop

```
   ┌──────────────────────────────────────────────────────────────┐
   │                                                              │
   ▼                                                              │
 1. Production traces ──▶ 2. Judges ──▶ 3. Patterns               │
   (lesson 01)              (lesson 03)    (lesson 04)            │
                                              │                   │
                                              ▼                   │
                              4. Turn failures into test cases    │
                                 (dataset, versioned)             │
                                              │                   │
                                              ▼                   │
                              5. Change prompt / model / code     │
                                              │                   │
                                              ▼                   │
                              6. Run eval: candidate vs baseline  │
                                 improved / regressed / unchanged │
                                              │                   │
                                              ▼                   │
                              7. Ship if better ─────────────────┘
```

Steps 1 to 3 exist in Inspectra today. Steps 4 to 6 do not yet. Step 7 is up to the user.

## Walking the loop with the demo agent

**1 to 3: find the problem.** You run the demo, the _Task failure_ judge flags several traces, and
the Patterns page shows "Answered about a different order than requested" with a few hits. You
open one: the user asked about A300, `lookup_order` was called with A100.

**4: turn failures into test cases.** For each trace in the pattern, copy the user input into a
dataset item, and write down what a correct run looks like:

| input                            | expected                                                | scorer                                 |
| -------------------------------- | ------------------------------------------------------- | -------------------------------------- |
| "Status of my order A100 please" | `lookup_order` called with `A100`; answer mentions A100 | code check on tool span input + answer |
| "Where's A300?"                  | `lookup_order` called with `A300`; says "delivered"     | code check                             |

Add a few passing cases too ("Where is my order A100?"), so you will notice if the fix breaks
the happy path. Keep `source_trace_id` on each item so you can always see where it came from.

**5: change something.** Edit the planning prompt, switch model, or fix the code that extracts
the order id.

**6: run the eval and compare.** Run the dataset against the old version (the **baseline**) and
the new one (the **candidate**), score each item, and compare per item:

| Baseline | Candidate | Verdict                  |
| -------- | --------- | ------------------------ |
| fail     | pass      | improved                 |
| pass     | fail      | **regressed**            |
| pass     | pass      | unchanged                |
| fail     | fail      | unchanged (still broken) |

**7: ship, then watch.** After deploying, the same judges keep running on production. If the
pattern gets new hits after you marked it resolved, `assignPattern` reopens it (lesson 04). The
loop closes.

## Dealing with noise

Because LLM outputs vary (lesson 02), a single run per item can flip by luck. Two practical defences:

**Repeat runs.** Run each item 3 times and call it passed if at least 2 of 3 pass. Treat an item
as "flaky" if its results disagree across runs, and report flaky items separately rather than as
regressions.

**Respect small numbers.** Suppose the baseline passes 40 of 50 items (80%) and the candidate 42
of 50 (84%). That is 2 items. A rough standard error for a pass rate is
`sqrt(p x (1 - p) / n) = sqrt(0.8 x 0.2 / 50) = sqrt(0.0032) ≈ 0.057`, about 6 percentage
points. A 4-point difference is well within noise. The per-item table is more informative: if
those 2 items are exactly the wrong-order cases you targeted and nothing regressed, that is
real evidence. If 5 items improved and 3 regressed, it is not.

## Replay

**Replay** means re-running one recorded LLM step with something changed (the prompt, the model,
the temperature) and comparing the new output to the old one, without re-running the whole
agent.

Under the hood: an LLM span already stores what was sent. With an OpenInference instrumentor,
the chat messages arrive as `llm.input_messages.N.message.role/content`, and
`packages/otel/src/map.ts` (`collectMessages`) rebuilds them into a JSON array in `spans.input`.
The model name is in `spans.model`. So replay is:

```
1. load span: messages = JSON.parse(span.input), model = span.model
2. edit:      messages[0].content = new_system_prompt
3. call:      new_output = llm(model, messages)
4. compare:   old span.output vs new_output (and score both with the same scorer)
```

Why it is valuable: you can test a prompt change against 50 real production inputs in a minute,
for the cost of 50 LLM calls.

Why it is harder than it looks:

- **Downstream steps depend on the output.** If the replayed planning step now picks a different
  tool, every later step in the recorded trace is out of date. Single-step replay tests one
  decision; to test the whole run you must re-run the agent.
- **Tools have side effects.** Re-running an agent that issues refunds must not issue real
  refunds. Full re-runs need tool calls stubbed with their recorded outputs from the trace.
- **The recording must be complete.** Missing system prompts, tool definitions or parameters
  like temperature make the replay a different experiment. The demo agent is a good warning:
  its `@observe(kind="llm")` spans record the _function arguments_ (the question), not real
  chat messages, because no real LLM is called. Those spans cannot be faithfully replayed.

## What Inspectra has vs still needs

| Capability                                                  | Status                                          | Where                                                                            |
| ----------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------- |
| Trace capture (SDK, OTLP ingest, storage)                   | Built                                           | `sdks/python/`, `apps/ingest/`, `packages/otel/`, `packages/storage/`            |
| Online LLM judges with sampling                             | Built                                           | `packages/judges/`, `apps/worker/src/processors/trace-settle.ts`, `judge-run.ts` |
| Failure patterns with resolve/reopen                        | Built                                           | `packages/patterns/src/assign.ts`                                                |
| Re-judging old traces after editing a judge                 | Not built; judges run only when a trace settles |                                                                                  |
| Datasets (versioned test cases, "add trace to dataset")     | Not built                                       |                                                                                  |
| Eval runs (run agent or replay over a dataset, score items) | Not built                                       |                                                                                  |
| Code / heuristic scorers alongside LLM judges               | Not built; judges are prompt-only               |                                                                                  |
| Run comparison (improved / regressed / unchanged)           | Not built                                       |                                                                                  |
| Replay of an LLM span                                       | Not built                                       |                                                                                  |
| Human labels on findings, judge agreement metrics           | Not built                                       |                                                                                  |

The README lists "evals with versioned datasets" and "trace replay" as next up.

A _possible_ shape for these, offered as a starting point for design rather than a decision:
`datasets` and `dataset_versions`; `dataset_items` (input, expected, metadata,
`source_trace_id`); `eval_runs` (dataset version, config such as prompt and model, status);
`eval_results` (run, item, scorer, score, output, trace id of the run). Comparison is then a
join of two runs' results on item id. Note that the existing pieces already fit: an eval run can
itself emit traces through the SDK, and the existing judges can act as scorers.

## Why the loop is the product

Many tools can show a span tree. The hard, valuable part is the chain: _this_ production failure
became _this_ test case, _this_ change fixed it, _nothing else_ regressed, and if it ever comes
back the pattern reopens. Each piece is simple (a table, a queue job, a prompt); the value is in
connecting them so the user does not have to.

## Key takeaways

- The loop: traces, judges, patterns, datasets, change, eval against baseline, ship, watch.
- Compare per item (improved / regressed / unchanged), not just average pass rates.
- With 50 items, a few points of pass-rate change is usually noise; repeat runs and read the items.
- Replay re-runs one recorded LLM step with a change; it needs complete recordings and stubbed side effects.
- Inspectra has steps 1 to 3; datasets, eval runs, comparison and replay are still to build.

## Check yourself

1. Baseline passes 45/50, candidate passes 47/50, but one previously passing safety case now fails. Ship?
2. Why can the demo agent's `plan_step` spans not be faithfully replayed?
3. Why keep `source_trace_id` on a dataset item?

<details>
<summary>Answers</summary>

1. Probably not, or not without looking. The 2-point gain is within noise, and a regression on a critical case is a concrete, known harm. Investigate the regressed case first.
2. They record the Python function's arguments, not the actual messages sent to a model (there is no real model), and no system prompt or parameters. Replay needs the exact input that was sent to the LLM.
3. To trace a test case back to the real production run (and its pattern) that motivated it. That makes it possible to explain why the case exists and to check the fix against the original context.

</details>
