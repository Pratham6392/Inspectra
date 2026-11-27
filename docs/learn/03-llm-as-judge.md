# Lesson 03: LLM-as-Judge

## Under the hood, a judge is a prompt plus a form

An **LLM judge** is a second model that reads what your agent did and fills in a form: passed or
failed, and why. Nothing more mysterious. It is useful because many failures ("answered about the
wrong order", "invented a fact") are easy for a reader to spot but hard to write code for.

## How Inspectra's judge works

Open `packages/judges/src/run-judge.ts`. The whole judge is about 60 lines.

**1. A judge row.** A judge is a row in the `judges` table (`packages/db/src/schema/intelligence.ts`):
a `name`, a user-written `prompt` (the criteria), a `sampleRate` from 0 to 100, and `enabled`.
Templates in `packages/judges/src/templates.ts` give starting criteria, for example _Task failure_:
"Did the agent fail to complete the user's request? Mark it failed if the final answer is
missing, wrong, incomplete, or the agent gave up."

**2. The trace becomes text.** `compactTrace` (`packages/judges/src/compact.ts`) prints the span
tree as an indented outline, children ordered by start time:

```
Trace: support_agent
Status: error · 3 steps · 241 tokens

- [agent] support_agent · 120ms
  input: {"question": "Where is order A999?", "order_id": "A999", "mode": "tool_error"}
  output: Sorry, something went wrong. Please try again later.
  - [llm] plan_step · model=gpt-4o-mini · 95ms
    ...
  - [tool] lookup_order · ERROR: 'Order A999 not found' · 40ms
    input: A999
```

Each input/output is clipped to 4,000 characters and the whole outline to 60,000, with an
explicit "[remaining steps omitted]" marker. This keeps cost bounded and stays inside the
model's **context window** (the maximum text it can read at once).

Notice something in that demo input: `"mode": "tool_error"`. The demo's `support_agent` takes
`mode` as an argument, so the judge can literally read the answer key. Real agents do not leak
labels like this, and when you measure a judge on demo data you should remember it is easier
than real life.

**3. The prompt.** A fixed **system prompt** sets the role and rules, and the user prompt is
`Criteria:\n<judge.prompt>\n\nAgent run:\n<compact trace>`. Two rules in the system prompt are
design decisions worth understanding:

- _"If the trace lacks the information needed to decide, mark it as passed."_ This trades recall
  for precision: fewer false alarms, more missed failures.
- _"Write the summary so that similar failures in other runs would get a similar summary."_
  This exists for lesson 04: similar summaries produce similar embeddings, which makes grouping work.

**4. Structured output.** Instead of parsing free text, the call passes a **schema** (a zod
object) and the model must return JSON that matches it:

```ts
{ failed: boolean, summary: string, reason: string, severity: "low" | "medium" | "high" }
```

`LlmClient.generateObject` (`packages/llm/src/index.ts`) uses the Vercel AI SDK's structured
output with Gemini (`JUDGE_MODEL`, default `gemini-2.5-flash`). Structured output removes a
whole class of bugs ("the model said 'Verdict: FAIL-ish'"), but it does not make the _content_
correct. The field descriptions in the schema are part of the prompt; the model reads them.

**5. Stored idempotently.** `upsertFinding` (`packages/judges/src/repository.ts`) writes to
`findings` with an id derived from `(project, trace, judge)` via `stableId`. A retried job
overwrites the same row instead of creating a duplicate. Failed findings then go on to
`pattern-assign`.

## Deterministic sampling

Judging every trace can be expensive. `sampleRate = 20` means "judge about 20% of traces". The
naive way, `random() < 0.2`, has a problem: if a job is retried, the coin is flipped again, so
the same trace might be judged on one attempt and skipped on another.

`shouldJudge` (`packages/judges/src/sampling.ts`) instead uses `hashToPercent(traceId, judgeId)`
from `packages/core/src/ids.ts`: SHA-256 of the two ids, first 4 bytes as a number, modulo 100.
That gives a number from 0 to 99 that looks random but is always the same for the same pair.
Judge if it is below the sample rate.

Two useful consequences: retries never change the decision; and because the judge id is part of
the hash, two judges at 20% pick _different_ 20% slices instead of the same traces.

## Known failure modes of LLM judges

Research and practice have found judges are biased in consistent ways. Names and evidence come
mostly from studies comparing two answers side by side; how strongly each applies to single-trace
grading like Inspectra's varies by model and prompt, so treat these as things to test for, not
facts about your judge.

| Failure mode    | What it looks like                                            | Mitigation                                                                               |
| --------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Position bias   | When comparing two answers, prefers the first (or second) one | Swap order and average; or grade one at a time (Inspectra does)                          |
| Verbosity bias  | Longer, more confident answers get rated higher               | Criteria that say "length is not quality"; check with short correct answers              |
| Self-preference | Rates outputs from its own model family higher                | Use a different model family for judging than for the agent, when possible               |
| Leniency        | Marks borderline cases as passed                              | Concrete fail conditions; Inspectra's "pass when unsure" rule pushes this way on purpose |
| Inconsistency   | Same trace, different verdicts across calls                   | Lower temperature; run several times and take majority; tighten criteria                 |
| Vague criteria  | "Was the answer good?" means different things on each call    | Turn criteria into checkable questions with examples                                     |

## Measuring a judge

You would not trust a unit test you had never seen fail. Same with a judge. The recipe:

1. **Collect** 30 to 100 traces, deliberately including likely failures.
2. **Label by hand**, before looking at the judge's verdicts, using the same criteria text.
   Ideally two people label independently, so you also learn how much humans disagree.
3. **Compare** human labels with the judge's `failed` field.
4. **Compute** agreement, precision, recall and Cohen's kappa.
5. **Read the disagreements.** Each one is either a bad label, vague criteria or a judge error.
   Fix the prompt, re-run, and recompute. Keep the labelled set; it is now a dataset for the judge itself.

### Worked example: 50 labelled traces

|                   | Human: failed | Human: passed | Total |
| ----------------- | ------------- | ------------- | ----- |
| **Judge: failed** | 12            | 3             | 15    |
| **Judge: passed** | 4             | 31            | 35    |
| **Total**         | 16            | 34            | 50    |

- Observed agreement p_o = (12 + 31) / 50 = **0.86**
- Precision = 12 / 15 = **0.80**; recall = 12 / 16 = **0.75**

86% agreement sounds great, but some agreement happens by luck. **Cohen's kappa** subtracts it.
If the judge and the human were guessing independently at their own rates, how often would they
agree?

- Both say failed by chance: (16/50) x (15/50) = 0.32 x 0.30 = 0.096
- Both say passed by chance: (34/50) x (35/50) = 0.68 x 0.70 = 0.476
- Chance agreement p_e = 0.096 + 0.476 = **0.572**

kappa = (p_o - p_e) / (1 - p_e) = (0.86 - 0.572) / (1 - 0.572) = 0.288 / 0.428 = **0.67**

Sanity check: a lazy judge that always says "passed" agrees 34/50 = 0.68 of the time, but its
p_e is also 0.68 (0.68 x 1 + 0.32 x 0), so kappa = 0. Kappa is 1 for perfect agreement, 0 for
chance level, and negative for worse than chance. A commonly quoted rough scale calls 0.61 to
0.80 "substantial" agreement; these cut-offs are conventions, not laws. A useful target: the
judge should agree with a human about as well as two humans agree with each other.

### Calibrating the prompt

**Calibration** here means adjusting the criteria until the judge's verdicts match human labels.
Typical moves: replace "wrong" with explicit conditions ("failed if the order id in the answer
differs from the order id in the user's question"); add one short example of a pass and a fail;
state what does _not_ count as failure. Change one thing at a time and re-measure on the same
labelled set, otherwise you cannot tell which change helped.

## Key takeaways

- A judge is a prompt plus a schema; Inspectra's lives in `packages/judges/src/run-judge.ts`.
- Structured output guarantees the shape of the verdict, not its correctness.
- Deterministic hash-based sampling keeps decisions stable across retries and spreads judges across different traces.
- Judges have known biases (position, verbosity, self-preference, leniency, inconsistency); test for them.
- Measure a judge against human labels with precision, recall and Cohen's kappa before trusting it.

## Check yourself

1. Why does Inspectra hash `(traceId, judgeId)` instead of calling `Math.random()` to sample?
2. A judge agrees with humans on 90% of 100 traces, where humans marked 90 as passed. Should you be impressed?
3. Which line of Inspectra's system prompt makes the judge lean towards fewer false positives, and what is the cost?

<details>
<summary>Answers</summary>

1. So the decision is deterministic: retries and re-runs judge the same traces, and different judges sample different slices. `Math.random()` would re-roll on every attempt.
2. Not yet. A judge that always says "passed" would also score 90%. Compute kappa and recall; it might be catching no failures at all.
3. "If the trace lacks the information needed to decide, mark it as passed." It raises precision but lowers recall: genuinely failed runs with incomplete traces will be missed.

</details>
