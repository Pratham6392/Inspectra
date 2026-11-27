"""Inspectra Python SDK.

    import inspectra
    inspectra.init()   # reads INSPECTRA_API_KEY / INSPECTRA_HOST from env or .env

    @inspectra.observe(kind="agent")
    def my_agent(question): ...
"""

from ._client import enabled_integrations, flush, init, shutdown
from ._context import trace_context
from ._decorators import observe, update_span
from ._instrumentation import instrument

__all__ = [
    "init",
    "flush",
    "shutdown",
    "enabled_integrations",
    "observe",
    "update_span",
    "trace_context",
    "instrument",
]
__version__ = "0.1.0"
