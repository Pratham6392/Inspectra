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
