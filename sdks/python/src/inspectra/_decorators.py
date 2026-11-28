"""@observe: turn any function into a span, recording its arguments, result and errors."""

import functools
import inspect
import json
from typing import Any, Callable, List, Optional, TypeVar

from opentelemetry import trace
from opentelemetry.trace import Status, StatusCode

from . import _attributes as attr
from ._client import tracer

F = TypeVar("F", bound=Callable[..., Any])
MAX_CHARS = 32_000
# Span attributes describing a streamed (generator) result.
STREAM_ITEMS = "inspectra.stream.items"
STREAM_CLOSED_EARLY = "inspectra.stream.closed_early"


def _serialize(value: Any) -> str:
    if isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, default=str, ensure_ascii=False)
        except (TypeError, ValueError):
            text = repr(value)
    return text if len(text) <= MAX_CHARS else text[:MAX_CHARS] + "…"


def _inputs(fn: Callable, args: tuple, kwargs: dict) -> str:
    try:
        bound = inspect.signature(fn).bind_partial(*args, **kwargs)
        params = {k: v for k, v in bound.arguments.items() if k not in ("self", "cls")}
        if len(params) == 1:
            return _serialize(next(iter(params.values())))
        return _serialize(params)
    except (TypeError, ValueError):
        return _serialize({"args": args, "kwargs": kwargs})


def observe(
    name: Optional[str] = None,
    kind: str = "span",
    capture_input: bool = True,
    capture_output: bool = True,
) -> Callable[[F], F]:
    """Trace a function. `kind` is one of: agent, llm, tool, retriever, embedding, chain, span.

    @inspectra.observe(kind="tool")
    def lookup_order(order_id): ...
    """
    if kind not in attr.KINDS:
        raise ValueError(f"kind must be one of {sorted(attr.KINDS)}")

    def decorator(fn: F) -> F:
        span_name = name or fn.__name__

        def start(args, kwargs):
            span = tracer().start_span(span_name)
            span.set_attribute(attr.SPAN_KIND, attr.KINDS[kind])
            span.set_attribute("inspectra.span.kind", kind)
            if capture_input:
                span.set_attribute(attr.INPUT_VALUE, _inputs(fn, args, kwargs))
            return span

        def finish(span, result=None, error: Optional[BaseException] = None):
            if error is not None:
                span.record_exception(error)
                span.set_status(Status(StatusCode.ERROR, str(error)))
            else:
                if capture_output and result is not None:
                    span.set_attribute(attr.OUTPUT_VALUE, _serialize(result))
                span.set_status(Status(StatusCode.OK))
            span.end()

        def finish_stream(span, stream: "_StreamCollector", *, closed_early: bool = False):
            span.set_attribute(STREAM_ITEMS, stream.count)
            if closed_early:
                span.set_attribute(STREAM_CLOSED_EARLY, True)
            finish(span, stream.output() if capture_output else None)

        if inspect.isasyncgenfunction(fn):
            return _wrap_async_generator(fn, start, finish, finish_stream)  # type: ignore[return-value]

        if inspect.isgeneratorfunction(fn):
            return _wrap_generator(fn, start, finish, finish_stream)  # type: ignore[return-value]

        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def async_wrapper(*args, **kwargs):
                span = start(args, kwargs)
                with trace.use_span(span, end_on_exit=False):
                    try:
                        result = await fn(*args, **kwargs)
                    except BaseException as err:
                        finish(span, error=err)
                        raise
                    finish(span, result)
                    return result

            return async_wrapper  # type: ignore[return-value]

        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            span = start(args, kwargs)
            with trace.use_span(span, end_on_exit=False):
                try:
                    result = fn(*args, **kwargs)
                except BaseException as err:
                    finish(span, error=err)
                    raise
                finish(span, result)
                return result

        return wrapper  # type: ignore[return-value]

    return decorator


class _StreamCollector:
    """Keeps what a generator yielded, within the same size budget as a normal output.

    All-string streams (LLM token chunks) are joined into one text; anything else becomes a
    list. Items past the budget are counted but not stored, so a long stream can't use
    unbounded memory.
    """

    def __init__(self) -> None:
        self.count = 0
        self._items: List[Any] = []
        self._chars = 0
        self._truncated = False

    def add(self, item: Any) -> None:
        self.count += 1
        if self._truncated:
            return
        size = len(item) if isinstance(item, str) else len(_serialize(item))
        if self._chars + size > MAX_CHARS:
            self._truncated = True
            return
        self._chars += size
        self._items.append(item)

    def output(self) -> Any:
        if self.count == 0:
            return None
        if all(isinstance(i, str) for i in self._items):
            text = "".join(self._items)
            return text + "…" if self._truncated else text
        return self._items + ["…"] if self._truncated else self._items


def _wrap_generator(fn: Callable, start: Callable, finish: Callable, finish_stream: Callable):
    """Keep the span open while the caller consumes the generator.

    The span is made current only while the generator body runs (each `next`/`send`), never
    across a `yield`: the caller's own code between items must not appear as a child.
    """

    @functools.wraps(fn)
    def gen_wrapper(*args, **kwargs):
        span = start(args, kwargs)
        stream = _StreamCollector()
        try:
            with trace.use_span(span, end_on_exit=False):
                inner = fn(*args, **kwargs)
        except BaseException as err:
            finish(span, error=err)
            raise
        to_send: Any = None
        to_throw: Optional[BaseException] = None
        while True:
            try:
                with trace.use_span(span, end_on_exit=False):
                    if to_throw is not None:
                        error, to_throw = to_throw, None
                        item = inner.throw(error)
                    else:
                        item = inner.send(to_send)
            except StopIteration:
                finish_stream(span, stream)
                return
            except BaseException as err:
                finish(span, error=err)
                raise
            stream.add(item)
            try:
                to_send = yield item
            except GeneratorExit:
                # The caller stopped early (break, close, garbage collection).
                inner.close()
                finish_stream(span, stream, closed_early=True)
                raise
            except BaseException as err:
                to_throw, to_send = err, None

    return gen_wrapper


def _wrap_async_generator(fn: Callable, start: Callable, finish: Callable, finish_stream: Callable):
    """Async twin of `_wrap_generator`, for `async def` functions that `yield`."""

    @functools.wraps(fn)
    async def agen_wrapper(*args, **kwargs):
        span = start(args, kwargs)
        stream = _StreamCollector()
        try:
            with trace.use_span(span, end_on_exit=False):
                inner = fn(*args, **kwargs)
        except BaseException as err:
            finish(span, error=err)
            raise
        to_send: Any = None
        to_throw: Optional[BaseException] = None
        while True:
            try:
                with trace.use_span(span, end_on_exit=False):
                    if to_throw is not None:
                        error, to_throw = to_throw, None
                        item = await inner.athrow(error)
                    else:
                        item = await inner.asend(to_send)
            except StopAsyncIteration:
                finish_stream(span, stream)
                return
            except BaseException as err:
                finish(span, error=err)
                raise
            stream.add(item)
            try:
                to_send = yield item
            except GeneratorExit:
                await inner.aclose()
                finish_stream(span, stream, closed_early=True)
                raise
            except BaseException as err:
                to_throw, to_send = err, None

    return agen_wrapper


def update_span(
    *,
    model: Optional[str] = None,
    provider: Optional[str] = None,
    input_tokens: Optional[int] = None,
    output_tokens: Optional[int] = None,
    cost: Optional[float] = None,
    input: Any = None,
    output: Any = None,
    tags: Optional[List[str]] = None,
    **metadata: Any,
) -> None:
    """Add details to the current span, e.g. token usage for a hand-written LLM call."""
    span = trace.get_current_span()
    if not span.is_recording():
        return
    pairs = {
        attr.LLM_MODEL: model,
        attr.LLM_PROVIDER: provider,
        attr.LLM_INPUT_TOKENS: input_tokens,
        attr.LLM_OUTPUT_TOKENS: output_tokens,
        attr.LLM_COST: cost,
    }
    for key, value in pairs.items():
        if value is not None:
            span.set_attribute(key, value)
    if input is not None:
        span.set_attribute(attr.INPUT_VALUE, _serialize(input))
    if output is not None:
        span.set_attribute(attr.OUTPUT_VALUE, _serialize(output))
    if tags:
        span.set_attribute(attr.TAGS, tags)
    for key, value in metadata.items():
        span.set_attribute(f"metadata.{key}", value if isinstance(value, (str, int, float, bool)) else _serialize(value))
