# Learn: Evals and Agent Observability, the Inspectra Way

A short course for engineers building or extending Inspectra. You do not need any machine
learning background. You need to read TypeScript and Python, and to be willing to do a little
arithmetic by hand.

## What Inspectra does under the hood

An AI agent is just a `while` loop that calls an LLM, reads its reply, maybe calls a function
(a "tool"), and repeats until it has an answer. Inspectra wraps each of those calls in a timer
with a notebook attached: it writes down what went in, what came out, how long it took and what
it cost. Each note is a **span**; one full run of the loop is a **trace**. The Python SDK sends
these notes over HTTP to an ingest service, which drops them on a Redis queue. A worker picks
them up, turns them into rows in Postgres, waits until the trace has gone quiet for 30 seconds,
then asks a second LLM (the **judge**) "did this run fail your criteria?". Failed verdicts are
turned into a list of numbers (an **embedding**), compared against known failure groups using
pgvector, and a third LLM call decides whether this failure belongs to an existing **pattern**
or starts a new one. So the whole product is: record, grade, group. The next step, which is not
built yet, is to _prove fixes work_: turn failures into test cases and re-run them. That is what
"evals" means, and it is the heart of this course.

```
 agent.py ──spans──▶ ingest ──Redis──▶ worker ──▶ Postgres
   (SDK)            (auth, queue)      │ decode + store  (traces, spans)
                                       │ settle (30 s)
                                       │ judge  ──────▶ findings
                                       └ group  ──────▶ patterns (+ pgvector)
```

## Course map

| #   | Lesson                                             | You will be able to...                                                             |
| --- | -------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 01  | [Traces and spans](01-traces-and-spans.md)         | Follow one Python function call all the way to a Postgres row.                     |
| 02  | [What are evals](02-what-are-evals.md)             | Explain datasets, scorers and metrics; compute precision and recall by hand.       |
| 03  | [LLM-as-judge](03-llm-as-judge.md)                 | Read Inspectra's judge prompt critically and measure a judge with Cohen's kappa.   |
| 04  | [Clustering failures](04-clustering-failures.md)   | Compute cosine similarity and explain "shortlist, then let the LLM decide".        |
| 05  | [The improvement loop](05-the-improvement-loop.md) | Describe the full loop from production failure to a safe fix, and what is missing. |
| 06  | [Exercises](06-exercises.md)                       | Practise all of the above on a locally running Inspectra.                          |
| 07  | [Glossary](07-glossary.md)                         | Look up any term used in the course.                                               |

## How to use this course

1. **Read lessons 01 to 05 in order.** Each builds on the previous one. Plan about 30 minutes per
   lesson if you open the cited source files alongside (you should).
2. **Keep the code open.** Whenever a lesson cites a path such as
   `packages/judges/src/run-judge.ts`, open it. The code is short; the lessons explain _why_
   it looks the way it does.
3. **Answer "Check yourself" before opening the answers.** Write your answer down first.
   Recognising an answer is much easier than producing one, and only producing one teaches you.
4. **Do at least four exercises in lesson 06.** Exercises 2, 4 and 9 are the most important;
   they turn the theory into instinct.
5. **Use the glossary freely.** If a word is unfamiliar, look it up rather than guess.

## Prerequisites for the exercises

Follow "Run it locally" in the repository `README.md`: Postgres with pgvector and Redis via
Docker, `pnpm dev`, a project and API key, and a Gemini API key for judges and patterns. The
demo agent in `sdks/python/examples/demo_support_agent.py` needs no LLM key of its own; its
"LLM" calls are fake, but the trace shape is realistic and some runs fail on purpose.

## A note on honesty

Where this course describes a third-party tool (OpenTelemetry, OpenInference, pgvector, Gemini)
it sticks to what the Inspectra code actually relies on. Where a fact depends on a version or is
uncertain, the lesson says so. Where a feature is _proposed_ rather than built (datasets, eval
runs, replay), the lesson labels it clearly.
