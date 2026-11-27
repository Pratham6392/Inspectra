"""Trace-level context (session, user, tags) applied to every span started inside it."""

import contextlib
import contextvars
from typing import Dict, Iterator, List, Optional, Union

_session_id: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar("inspectra_session", default=None)
_user_id: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar("inspectra_user", default=None)
_tags: contextvars.ContextVar[List[str]] = contextvars.ContextVar("inspectra_tags", default=[])
# Extra span attributes stamped on every span started inside `span_attributes` (eval runs).
_attrs: contextvars.ContextVar[Dict[str, Union[str, int]]] = contextvars.ContextVar("inspectra_attrs", default={})


@contextlib.contextmanager
def trace_context(
    session_id: Optional[str] = None,
    user_id: Optional[str] = None,
    tags: Optional[List[str]] = None,
) -> Iterator[None]:
    """Group spans by conversation and user:

    with inspectra.trace_context(session_id="chat-42", user_id="u-1"):
        my_agent("hi")
    """
    tokens = []
    if session_id is not None:
        tokens.append((_session_id, _session_id.set(session_id)))
    if user_id is not None:
        tokens.append((_user_id, _user_id.set(user_id)))
    if tags:
        tokens.append((_tags, _tags.set([*_tags.get(), *tags])))
    try:
        yield
    finally:
        for var, token in reversed(tokens):
            var.reset(token)


@contextlib.contextmanager
def span_attributes(attrs: Dict[str, Union[str, int]]) -> Iterator[None]:
    """Stamp `attrs` on every span started inside the block, including auto-traced ones."""
    token = _attrs.set({**_attrs.get(), **attrs})
    try:
        yield
    finally:
        _attrs.reset(token)


def current() -> dict:
    return {
        "session_id": _session_id.get(),
        "user_id": _user_id.get(),
        "tags": _tags.get(),
        "attributes": _attrs.get(),
    }
