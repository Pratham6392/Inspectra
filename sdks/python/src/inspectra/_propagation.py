"""Keep one trace together when work leaves the current thread or process.

Spans find their parent through Python `contextvars`. asyncio tasks copy that context
automatically, but plain threads and other processes start with an empty one, so their spans
would become separate traces. These helpers carry the context across:

- threads:   `bind_context(fn)` or `ContextThreadPoolExecutor`
- processes: `get_trace_headers()` on the sending side, `continue_trace(headers)` on the
             receiving side (W3C `traceparent`, plus Inspectra's session/user/tags)
"""

from __future__ import annotations

import contextlib
import contextvars
import functools
import json
import logging
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any, Callable, Dict, Iterator, List, Mapping, Optional, TypeVar

from opentelemetry import context as otel_context
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

from . import _context

logger = logging.getLogger("inspectra")

T = TypeVar("T")
# Inspectra's own trace context (session, user, tags) travels in one JSON header.
CONTEXT_HEADER = "x-inspectra-context"
_MAX_CONTEXT_HEADER = 8_192
_propagator = TraceContextTextMapPropagator()


# ----------------------------------------------------------------------------------------------
# Threads
# ----------------------------------------------------------------------------------------------


def bind_context(fn: Callable[..., T]) -> Callable[..., T]:
    """Return `fn` bound to the current context, so spans it creates in another thread keep
    their parent (and the session, user and tags of `trace_context`).

        threading.Thread(target=inspectra.bind_context(lookup_order), args=("A100",)).start()

    The context is captured now; each call runs in its own copy of it, so the bound function
    can safely run in several threads at once.
    """
    captured = contextvars.copy_context()

    @functools.wraps(fn)
    def bound(*args: Any, **kwargs: Any) -> T:
        return captured.copy().run(fn, *args, **kwargs)

    return bound


class ContextThreadPoolExecutor(ThreadPoolExecutor):
    """A drop-in `ThreadPoolExecutor` whose tasks run in the submitter's context.

        with inspectra.ContextThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lookup_order, order_ids))
    """

    def submit(self, fn: Callable[..., T], /, *args: Any, **kwargs: Any) -> "Future[T]":
        # `map` calls `submit`, so it is covered too.
        return super().submit(bind_context(fn), *args, **kwargs)


# ----------------------------------------------------------------------------------------------
# Processes and services
# ----------------------------------------------------------------------------------------------


def get_trace_headers() -> Dict[str, str]:
    """Headers that let another process continue the current trace.

    Send them with the work (HTTP headers, a Celery task argument, a queue message) and wrap
    the remote work in `continue_trace(headers)`. Returns an empty dict outside any span.
    """
    headers: Dict[str, str] = {}
    try:
        _propagator.inject(headers)
        current = _context.current()
        extra = {
            key: value
            for key, value in (
                ("session_id", current["session_id"]),
                ("user_id", current["user_id"]),
                ("tags", list(current["tags"]) or None),
            )
            if value
        }
        if extra:
            headers[CONTEXT_HEADER] = json.dumps(extra, ensure_ascii=True, separators=(",", ":"))
    except Exception as err:  # never break the caller over tracing
        logger.warning("could not build trace headers: %s", err)
    return headers


def _parse_context_header(value: Optional[str]) -> Dict[str, Any]:
    if not value or len(value) > _MAX_CONTEXT_HEADER:
        return {}
    try:
        data = json.loads(value)
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    tags = data.get("tags")
    return {
        "session_id": data["session_id"] if isinstance(data.get("session_id"), str) else None,
        "user_id": data["user_id"] if isinstance(data.get("user_id"), str) else None,
        "tags": [t for t in tags if isinstance(t, str)] if isinstance(tags, list) else None,
    }


def _lower_keys(headers: Mapping[str, Any]) -> Dict[str, str]:
    # HTTP header names are case-insensitive; frameworks pass them in any case.
    return {str(k).lower(): str(v) for k, v in headers.items() if v is not None}


@contextlib.contextmanager
def continue_trace(headers: Optional[Mapping[str, Any]]) -> Iterator[None]:
    """Make spans started inside the block children of the remote span that sent `headers`.

        @app.post("/work")
        def work(request):
            with inspectra.continue_trace(request.headers):
                run_tool(...)

    Missing or malformed headers are ignored: the work is still traced, as a new trace.
    """
    token = None
    extra: Dict[str, Any] = {}
    try:
        carrier = _lower_keys(headers or {})
        token = otel_context.attach(_propagator.extract(carrier))
        extra = _parse_context_header(carrier.get(CONTEXT_HEADER))
    except Exception as err:  # never break the caller over tracing
        logger.warning("could not continue trace from headers: %s", err)
    tags: Optional[List[str]] = extra.get("tags")
    try:
        with _context.trace_context(
            session_id=extra.get("session_id"), user_id=extra.get("user_id"), tags=tags
        ):
            yield
    finally:
        if token is not None:
            otel_context.detach(token)
