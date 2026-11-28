# Inspectra Python SDK

Send traces from any Python AI agent to Inspectra. Built on OpenTelemetry, so it works
alongside other tracing and with any OpenInference instrumentor.

## Setup (two lines)

```bash
pip install -e sdks/python                       # from the Inspectra repo
pip install -e "sdks/python[openai]"             # + auto-tracing for a library you use
```

Put your key in the environment or a `.env` file next to your code:

```bash
INSPECTRA_API_KEY=insp_...
INSPECTRA_HOST=http://localhost:4318             # default; change for a hosted Inspectra
```

```python
import inspectra
inspectra.init()        # reads .env, auto-traces every supported library you have installed
```

That's it: every OpenAI / Anthropic / Gemini / LangChain / Pydantic AI call is now a trace.
Call `init()` before you create your LLM client.

## Trace your own steps

```python
@inspectra.observe(kind="tool")
def search(query: str) -> list[str]: ...

@inspectra.observe(kind="agent")
def my_agent(question: str) -> str:
    docs = search(question)
    ...

with inspectra.trace_context(session_id="chat-42", user_id="u-1", tags=["beta"]):
    my_agent("What is our refund policy?")

inspectra.flush()       # in short scripts, before exit
```

| API | Purpose |
|---|---|
| `init(api_key=, host=, service_name=, environment=, instrument="auto")` | Start exporting. Every argument is optional |
| `@observe(kind=..., name=...)` | Trace a sync or async function. Kinds: agent, llm, tool, retriever, embedding, chain, span |
| `update_span(model=, input_tokens=, output_tokens=, cost=, ...)` | Add details to the current span |
| `trace_context(session_id, user_id, tags)` | Group runs by conversation and user |
| `enabled_integrations()` | Which libraries are being auto-traced |
| `flush()` / `shutdown()` | Send buffered spans now |
| `bind_context(fn)` / `ContextThreadPoolExecutor` | Keep spans in the same trace when work runs in other threads |
| `get_trace_headers()` / `continue_trace(headers)` | Continue one trace across processes and services |

## Async, streaming, threads and other processes

A span finds its parent through Python `contextvars`. Here is how each case behaves:

| Case | What to do |
|---|---|
| `async def` functions | Nothing. `@observe` awaits them, so the span covers the whole call |
| Parallel async calls (`asyncio.gather`, `create_task`) | Nothing. asyncio copies the context into each task, so they show as siblings under the right parent |
| Streaming: generators and async generators (`yield`) | Nothing. The span stays open until the stream is consumed. String chunks are joined into the output, other items become a list. Closing early is marked `inspectra.stream.closed_early` |
| `asyncio.to_thread(...)` | Nothing. Python copies the context |
| Plain threads, `ThreadPoolExecutor` | Use `inspectra.ContextThreadPoolExecutor` or wrap the target in `inspectra.bind_context(fn)`. Otherwise the thread's spans start a new trace |
| Another process or service (Celery, a queue, an HTTP call) | Send `inspectra.get_trace_headers()` with the work and wrap the remote side in `with inspectra.continue_trace(headers):`. This uses W3C `traceparent` plus the session, user and tags |
| Fire-and-forget tasks (`create_task` without `await`) | They are traced with the right parent, but can finish after the parent span. The trace view then shows them running past their parent's end time. `await` them if that matters |

```python
# Threads
with inspectra.ContextThreadPoolExecutor(max_workers=4) as pool:
    results = list(pool.map(lookup_order, order_ids))

# Across processes
headers = inspectra.get_trace_headers()          # sender, inside a traced function
queue.publish({"order_id": "A100", "trace": headers})

with inspectra.continue_trace(message["trace"]):  # worker
    process(message)
```

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `INSPECTRA_API_KEY` | none | Project key from Inspectra Settings. Without it tracing stays off (with a warning) |
| `INSPECTRA_HOST` | `http://localhost:4318` | Ingest URL |
| `INSPECTRA_SERVICE_NAME` | script name | Shown on traces |
| `INSPECTRA_ENVIRONMENT` | none | e.g. `dev`, `prod` |
| `INSPECTRA_ENABLED` | `true` | Set `false` in tests to send nothing |

Supported auto-tracing: `openai`, `anthropic`, `google-genai`, `langchain`, `pydantic-ai`
(install the matching extra, e.g. `pip install -e "sdks/python[anthropic]"`).

Tracing never raises into your app: problems are logged to the `inspectra` logger.

## Examples

```bash
python examples/demo_support_agent.py     # simulated agent, no LLM key needed
python examples/gemini_agent.py           # real Gemini agent (needs GEMINI_API_KEY)
```

## Tests

```bash
.venv/bin/python -m unittest discover -s tests
```
