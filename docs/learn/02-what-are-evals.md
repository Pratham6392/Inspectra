# Lesson 02: What Are Evals?

## Under the hood, an eval is a unit test with a score

An **eval** (short for evaluation) is a repeatable measurement of how well an AI system does a
job. Under the hood it is just this loop:

```python
results = []
for case in dataset:                    # 1. fixed set of inputs
    output = my_agent(case.input)       # 2. run the system
    score = scorer(case, output)        # 3. grade the output
    results.append(score)
print(sum(results) / len(results))      # 4. summarise as a metric
```

Dataset, system, scorer, metric. Everything else in this lesson is detail about those four.

## Why "vibes-based" testing fails

The usual first approach is: change the prompt, try three questions in a chat window, it looks
better, ship it. This fails for LLMs for three reasons.

**1. The same input can give different outputs.** An LLM produces text one token (word piece)
at a time by _sampling_ from a probability distribution. **Temperature** controls how random
that sampling is: near 0 it almost always picks the most likely token; higher values spread the
choice out. Even at temperature 0, providers do not always guarantee identical outputs (batching
and floating-point effects on their servers can vary). So "I tried it once and it worked" is one
sample, not a result.

**2. Fixes cause regressions elsewhere.** Telling the support agent "always confirm the order
number" can fix wrong-order answers and simultaneously make it refuse to answer general
questions. You only notice if you re-check the old cases.

**3. Humans remember the last few examples.** Three hand-picked questions are not
representative of a thousand production conversations.

Evals replace "looks better" with "passed 46 of 50 before, 48 of 50 now, and these 2 cases
changed".

## Offline vs online evals

|                      | Offline eval                       | Online eval                                             |
| -------------------- | ---------------------------------- | ------------------------------------------------------- |
| Runs on              | A fixed dataset you curated        | Live production traffic                                 |
| When                 | Before you ship a change (like CI) | Continuously, after you ship                            |
| Ground truth         | Often available (expected answers) | Usually not; you grade without knowing the right answer |
| Answers the question | "Is version B better than A?"      | "What is going wrong right now?"                        |
| In Inspectra today   | Not built yet (see lesson 05)      | Yes: judges run on settled traces                       |

Inspectra's judges are an **online eval**: `apps/worker/src/processors/trace-settle.ts` fans out
every settled trace to each enabled judge, and the verdict is stored as a row in `findings`
(`packages/db/src/schema/intelligence.ts`). The product's next milestone is offline evals.

## Datasets and test cases

A **dataset** is a versioned list of **test cases** (also called examples or items). Each case
usually has:

| Field                           | Example (demo support agent)                        |
| ------------------------------- | --------------------------------------------------- |
| `input`                         | `"Where is my order A100?"`                         |
| `expected` (optional reference) | mentions order A100, status "shipped", ETA Thursday |
| `metadata`                      | `category: status_lookup`, `source_trace: 4bf9...`  |

Good datasets are small and deliberate, not huge and random. 30 to 100 cases that cover each
important behaviour and each failure you have seen in production beat 5,000 scraped ones.
Include the boring happy path, edge cases (unknown order id), and every bug you have fixed, so it
can never silently return. **Versioned** means you never edit a dataset in place; you create a
new version, so scores from last month are still comparable to scores today.

## Scorers: four ways to grade

A **scorer** (also called a grader or metric function) turns `(case, output)` into a score.

| Scorer                 | How it works                                                                                                           | Good for                                           | Weakness                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------- |
| Exact match            | `output == expected`                                                                                                   | Classification, ids, yes/no                        | Useless for free text               |
| Code / heuristic check | Any function: regex, JSON schema, "mentions order id", "called `lookup_order` with the right argument", "cost < $0.01" | Hard rules, tool-call correctness, format          | Cannot judge tone or meaning        |
| LLM-as-judge           | Another LLM grades the output against criteria                                                                         | Helpfulness, faithfulness, policy                  | Costs money, has biases (lesson 03) |
| Human label            | A person grades it                                                                                                     | The ground truth everyone else is measured against | Slow, expensive, also inconsistent  |

Rule of thumb: **use the cheapest scorer that can actually decide**. If a regex can tell you
the agent mentioned the wrong order id, do not pay an LLM to guess. Use LLM judges for the
things code cannot check, and use human labels to check the judges.

For an agent, scorers can look at the whole trace, not just the final answer: "did it call
`lookup_order` with the same id the user asked about?" is a code check on a span's `input`.

## Metrics: summarising many scores

**Pass rate** (or accuracy, for pass/fail scorers) is `passed / total`. Simple, and often enough
for comparing two versions on the same dataset.

But when the thing you grade is itself a detector, like a judge that flags failures, pass rate
hides what matters. You need **precision** and **recall**.

### Worked example

You have 100 traces. A human checked them all: 20 are real failures. Your judge flagged 25 as
failed. Of those 25, 16 really were failures.

|                   | Human: failed          | Human: passed          | Total |
| ----------------- | ---------------------- | ---------------------- | ----- |
| **Judge: failed** | 16 (true positive, TP) | 9 (false positive, FP) | 25    |
| **Judge: passed** | 4 (false negative, FN) | 71 (true negative, TN) | 75    |
| **Total**         | 20                     | 80                     | 100   |

- **Accuracy** = (TP + TN) / total = (16 + 71) / 100 = **0.87**
- **Precision** = TP / (TP + FP) = 16 / 25 = **0.64**. "When the judge says failed, it is right 64% of the time."
- **Recall** = TP / (TP + FN) = 16 / 20 = **0.80**. "The judge catches 80% of real failures."
- **F1** = 2 x P x R / (P + R) = 2 x 0.64 x 0.80 / 1.44 = **0.71**, a single number balancing both.

Why accuracy misleads: a judge that says "passed" for _everything_ scores 80 / 100 = 0.80
accuracy, while catching zero failures (recall 0). When failures are rare, accuracy looks good
for free.

Which matters more depends on cost. Low precision means engineers waste time on false alarms
and stop trusting the Patterns page. Low recall means real failures go unseen. For a failure
detector feeding a human review queue, many teams prefer precision; for safety issues, recall.

## Regression testing

A **regression** is something that used to work and now does not. **Regression testing** for
LLM systems means: keep a dataset of cases that pass today, re-run it on every prompt or model
change, and compare case by case:

| Case         | Baseline | Candidate | Verdict       |
| ------------ | -------- | --------- | ------------- |
| A100 status  | pass     | pass      | unchanged     |
| A999 unknown | fail     | pass      | **improved**  |
| A300 arrived | pass     | fail      | **regressed** |

A higher overall pass rate with even one regression on a critical case may still mean "do not
ship". Comparing per case, not just averages, is the point. Lesson 05 builds on this.

## Key takeaways

- An eval is a loop: dataset, run the system, score each output, summarise.
- LLM outputs are non-deterministic, so one manual try proves nothing; measure over many cases.
- Offline evals test a change before shipping; online evals (Inspectra's judges) watch production.
- Use the cheapest scorer that can decide: exact match, then code checks, then LLM judges, with humans as ground truth.
- For detectors, report precision and recall, not just accuracy.

## Check yourself

1. A judge flags 10 traces; 6 are real failures. There were 12 real failures in total. What are precision and recall?
2. Why is "the new prompt worked on the three examples I tried" weak evidence, even at temperature 0?
3. You want to check that the agent never quotes a tracking number that is not in the tool result. Which scorer type would you start with?

<details>
<summary>Answers</summary>

1. Precision = 6 / 10 = 0.60. Recall = 6 / 12 = 0.50.
2. Three examples are not representative of production, they do not re-check previously passing cases for regressions, and outputs can still vary between calls even at temperature 0.
3. A code check: extract anything shaped like a tracking number from the answer with a regex and verify it appears in the `lookup_order` span's output. It is cheap, deterministic and exact. Reach for an LLM judge only for fuzzier "unsupported claims".

</details>
