"""Inspectra Python SDK.

    import inspectra
    inspectra.init()   # reads INSPECTRA_API_KEY / INSPECTRA_HOST from env or .env

    @inspectra.observe(kind="agent")
    def my_agent(question): ...

    inspectra.evaluate("support-regressions", my_agent, version_tag="v2", trials=3)
"""

from ._client import enabled_integrations, flush, init, shutdown
from ._context import trace_context
from ._decorators import observe, update_span
from ._evals import EvalResult, evaluate
from ._http import InspectraAPIError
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
    "evaluate",
    "EvalResult",
    "InspectraAPIError",
]
__version__ = "0.1.0"
