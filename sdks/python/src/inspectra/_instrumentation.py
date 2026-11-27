"""Auto-instrumentation via OpenInference.

Each integration needs two things installed: the library itself (e.g. `openai`) and its
OpenInference instrumentor (`pip install "inspectra[openai]"`). With `instrument="auto"`
(the default), every integration whose two packages are present is switched on.
"""

import importlib
import importlib.util
import logging
from dataclasses import dataclass
from typing import Callable, List, Optional

from opentelemetry.sdk.trace import TracerProvider

logger = logging.getLogger("inspectra")


@dataclass(frozen=True)
class _Integration:
    library: str  # import name of the traced library
    instrumentor_module: str
    instrumentor_class: Optional[str] = None  # None = custom setup (see _SETUP)


_INTEGRATIONS = {
    "openai": _Integration("openai", "openinference.instrumentation.openai", "OpenAIInstrumentor"),
    "anthropic": _Integration(
        "anthropic", "openinference.instrumentation.anthropic", "AnthropicInstrumentor"
    ),
    "google-genai": _Integration(
        "google.genai", "openinference.instrumentation.google_genai", "GoogleGenAIInstrumentor"
    ),
    "langchain": _Integration(
        "langchain_core", "openinference.instrumentation.langchain", "LangChainInstrumentor"
    ),
    # Pydantic AI emits its own OpenTelemetry spans; OpenInference translates them with a
    # span processor instead of an instrumentor.
    "pydantic-ai": _Integration("pydantic_ai", "openinference.instrumentation.pydantic_ai"),
}


def _installed(module: str) -> bool:
    try:
        return importlib.util.find_spec(module) is not None
    except (ImportError, ValueError):
        return False


def _setup_pydantic_ai(provider: TracerProvider) -> None:
    from openinference.instrumentation.pydantic_ai import OpenInferenceSpanProcessor
    from pydantic_ai import Agent

    provider.add_span_processor(OpenInferenceSpanProcessor())
    Agent.instrument_all()


_SETUP: dict = {"pydantic-ai": _setup_pydantic_ai}


def available() -> List[str]:
    """Integrations whose library and instrumentor are both installed."""
    return [
        name
        for name, spec in _INTEGRATIONS.items()
        if _installed(spec.library) and _installed(spec.instrumentor_module)
    ]


def instrument(*names: str, provider: Optional[TracerProvider] = None) -> List[str]:
    """Enable auto-tracing for the given libraries. Returns the ones that were enabled."""
    enabled = []
    for name in names:
        spec = _INTEGRATIONS.get(name)
        if spec is None:
            logger.warning(
                "unknown integration %r (known: %s)", name, ", ".join(_INTEGRATIONS)
            )
            continue
        if not _installed(spec.instrumentor_module):
            logger.warning(
                '%s skipped, install it with: pip install "inspectra[%s]"', name, name
            )
            continue
        try:
            custom: Optional[Callable] = _SETUP.get(name)
            if custom is not None:
                if provider is None:
                    raise RuntimeError("needs an initialized tracer provider")
                custom(provider)
            else:
                module = importlib.import_module(spec.instrumentor_module)
                getattr(module, spec.instrumentor_class)().instrument()
            enabled.append(name)
        except Exception as err:  # never break the user's app over tracing
            logger.warning("could not enable %s: %s", name, err)
    return enabled
