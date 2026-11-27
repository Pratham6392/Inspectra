# Lesson 04: Clustering Failures

## The problem

After a week, a judge may produce 400 failed findings. Nobody reads 400 findings. But perhaps
they are really only 6 problems: "answered about the wrong order" 180 times, "gave up after a
tool error" 120 times, and so on. Grouping findings into **patterns** turns a pile into a
to-do list. To group text automatically, we need a way to measure "these two sentences mean
roughly the same thing". That is what embeddings give us.

## Embeddings: meaning as a list of numbers

An **embedding model** turns a piece of text into a fixed-length list of numbers (a **vector**),
trained so that texts with similar meaning land close together. Inspectra uses Gemini's
`gemini-embedding-001` with 768 numbers per text (`EMBEDDING_MODEL` and `EMBEDDING_DIMENSIONS`
in `packages/config/src/index.ts`; the column size is fixed in
`packages/db/src/schema/intelligence.ts`, so changing it needs a migration).

You cannot read meaning off individual numbers. Only _distances between_ vectors mean anything.

## Cosine similarity, by hand

Real embeddings have 768 dimensions; we will pretend there are 3.

| Text                                        | Vector          |
| ------------------------------------------- | --------------- |
| A: "Answered about the wrong order"         | [0.9, 0.1, 0.2] |
| B: "Looked up a different order than asked" | [0.8, 0.2, 0.1] |
| C: "Invented a tracking number"             | [0.1, 0.9, 0.3] |

**Cosine similarity** is the cosine of the angle between two vectors:
`cos(A, B) = (A · B) / (|A| x |B|)`, where `A · B` multiplies matching positions and adds them,
and `|A|` is the vector's length, `sqrt(A · A)`.

A vs B:

- A · B = 0.9x0.8 + 0.1x0.2 + 0.2x0.1 = 0.72 + 0.02 + 0.02 = 0.76
- |A| = sqrt(0.81 + 0.01 + 0.04) = sqrt(0.86) = 0.927
- |B| = sqrt(0.64 + 0.04 + 0.01) = sqrt(0.69) = 0.831
- cos = 0.76 / (0.927 x 0.831) = 0.76 / 0.770 = **0.99**

A vs C:

- A · C = 0.09 + 0.09 + 0.06 = 0.24
- |C| = sqrt(0.01 + 0.81 + 0.09) = sqrt(0.91) = 0.954
- cos = 0.24 / (0.927 x 0.954) = 0.24 / 0.885 = **0.27**

A and B point almost the same way (same problem, different words); A and C do not. Cosine
ignores length, so a long and a short description of the same problem can still match. Values
range from -1 to 1; with real text embeddings you mostly see values between about 0.3 and 1, and
what counts as "similar" differs from model to model. **Cosine distance** is simply
`1 - similarity`.

## Vector search with pgvector

**pgvector** is a Postgres extension that adds a `vector` column type and distance operators.
`<=>` is cosine distance. Inspectra's `patterns` table stores one 768-number `embedding` per
pattern, and `packages/patterns/src/assign.ts` builds the query with Drizzle's `cosineDistance`
(which compiles to `<=>`):

```sql
SELECT id, title, description, 1 - (embedding <=> $new) AS similarity
FROM patterns
WHERE project_id = $p AND judge_id = $j AND status <> 'dismissed'
ORDER BY embedding <=> $new
LIMIT 10;
```

Right now there is no vector index on that column, so Postgres compares against every pattern
for that project and judge. That is exact and fine for hundreds or thousands of patterns.
pgvector also offers approximate indexes (HNSW and IVFFlat) that trade a little accuracy for
speed when tables get large; Inspectra does not need them yet.

## Inspectra's approach: shortlist by similarity, then let an LLM decide

`assignPattern` in `packages/patterns/src/assign.ts`, triggered by
`apps/worker/src/processors/pattern-assign.ts` for every _failed_ finding:

```
failed finding ──▶ embed(summary + "\n" + reason)
                         │
                         ▼
     top 10 most similar patterns (same project, same judge, not dismissed)
                         │
          ┌──────────────┴──────────────┐
     shortlist empty               shortlist exists
          │                              │
   create pattern from            LLM reads the failure + candidates
   the finding's summary          returns {action: attach | create, ...}
                                         │
                            guard: attach to an id not in the shortlist? → create instead
                                         │
                       transaction: insert/update pattern, insert pattern_hit
```

Details worth noticing:

- **Why not a pure similarity threshold?** "Attach if similarity > 0.85" is cheap, but there is
  no single good number. Two failures can be worded alike yet differ ("refunded wrong order" vs
  "refunded twice"), or be worded differently yet be the same bug. Embeddings are good at
  _finding candidates_; an LLM is better at _deciding sameness_. The shortlist keeps the LLM
  prompt small, and the similarity score is shown to the LLM as a hint.
- **Guard against invented ids.** If the LLM says "attach to `pat_xyz`" and that id was not in the
  shortlist, the code falls back to creating a new pattern. Never trust an id an LLM hands back
  without checking it.
- **Patterns are per judge.** A trace failing both _Task failure_ and _Hallucination_ produces
  two findings, which land in two separate pattern lists.
- **Idempotent.** A finding already in `pattern_hits` is skipped; `pattern_hits` has a unique
  index on `finding_id`, so a finding belongs to at most one pattern.
- **Regressions resurface.** Attaching to a `resolved` pattern flips it back to `open`. If you
  marked "wrong order" fixed and it happens again, you see it.
- **The pattern's embedding is frozen.** It is the embedding of the _first_ finding that created
  it and is never updated. If later members drift in wording, matching depends on the LLM.
- **This is why the judge summary matters.** Lesson 03's system prompt asks for summaries naming
  the _kind_ of failure. "Refunded the wrong order" clusters; "Refunded order #8812 for Priya on
  Tuesday" does not.

## Trade-offs and thresholds

| Knob                                                     | Too low                                          | Too high                                                             |
| -------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------- |
| Shortlist size (10)                                      | The right pattern may not be shown to the LLM    | Longer, costlier prompts; LLM gets distracted                        |
| Merge strictness ("clearly the same underlying problem") | Everything merges into a few vague buckets       | Near-duplicate patterns ("Wrong order", "Incorrect order looked up") |
| Text embedded (summary + reason)                         | Summary alone may be too short to separate cases | Long reasons add run-specific noise                                  |

Each new failure costs one embedding call and, once at least one pattern exists, one LLM call.
Over-splitting is easier to live with than over-merging: a human can merge two patterns by eye,
but a bucket that hides three different bugs is hard to notice. Watch for near-duplicate titles
on the Patterns page; that is your signal the prompt is too strict.

## Key takeaways

- An embedding turns text into a vector; similar meanings produce vectors pointing the same way.
- Cosine similarity = dot product divided by the product of lengths; distance = 1 - similarity.
- pgvector stores vectors in Postgres and sorts by `<=>` (cosine distance).
- Inspectra shortlists the 10 nearest patterns, then lets an LLM decide attach vs create, and validates the answer.
- Clustering quality depends heavily on the judge writing general, comparable summaries.

## Check yourself

1. Compute the cosine similarity of [1, 0] and [0.6, 0.8].
2. Why does `assignPattern` check that the returned `patternId` is in the shortlist?
3. A user marks the pattern "Gave up after tool error" as resolved. Two days later a new matching failure arrives. What happens?

<details>
<summary>Answers</summary>

1. Dot product = 0.6. Lengths are 1 and sqrt(0.36 + 0.64) = 1. Similarity = 0.6.
2. LLMs can invent or mistype ids. Attaching to a non-existent or wrong pattern would corrupt the data, so an unknown id falls back to creating a new pattern.
3. If the LLM attaches it, the update sets the status back to `open` (the `case when ... = 'resolved' then 'open'` clause), increments `hit_count` and updates `last_seen`. The regression becomes visible.

</details>
