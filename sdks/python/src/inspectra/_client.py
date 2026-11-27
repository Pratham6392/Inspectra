"""SDK setup: an OpenTelemetry tracer provider that batches spans to Inspectra over OTLP/HTTP.

Zero-config by design: `inspectra.init()` reads INSPECTRA_* settings from the environment
or the nearest .env file and auto-traces every supported LLM library that is installed.
Tracing problems never raise into the user's application; they are logged instead.
"""

import atexit
import logging
import os
import sys
from pathlib import Path
from typing import Iterable, List, Optional, Union

from opentelemetry import trace
from opentelemetry.context import Context
from opentelemetry.exporter.otlp.proto.http import Compression
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import Span, SpanProcessor, TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

from . import _attributes as attr
from . import _context
from ._dotenv import load_dotenv

logger = logging.getLogger("inspectra")

_provider: Optional[TracerProvider] = None
_enabled_integrations: List[str] = []
DEFAULT_HOST = "http://localhost:4318"
_FALSY = {"0", "false", "no", "off"}


class _ContextProcessor(SpanProcessor):
    """Stamps session, user, tags and context attributes (eval runs) onto every new span."""

    def on_start(self, span: Span, parent_context: Optional[Context] = None) -> None:
        ctx = _context.current()
        if ctx["session_id"]:
            span.set_attribute(attr.SESSION_ID, ctx["session_id"])
        if ctx["user_id"]:
            span.set_attribute(attr.USER_ID, ctx["user_id"])
        if ctx["tags"]:
            span.set_attribute(attr.TAGS, list(ctx["tags"]))
        for key, value in ctx["attributes"].items():
            span.set_attribute(key, value)

    def on_end(self, span) -> None:
        pass


def _default_service_name() -> str:
    if os.environ.get("INSPECTRA_SERVICE_NAME"):
        return os.environ["INSPECTRA_SERVICE_NAME"]
    script = Path(sys.argv[0]).stem if sys.argv and sys.argv[0] else ""
    return script or "agent"


def init(
    api_key: Optional[str] = None,
    host: Optional[str] = None,
    service_name: Optional[str] = None,
    environment: Optional[str] = None,
    instrument: Union[str, Iterable[str], None] = "auto",
    flush_interval_ms: int = 2000,
) -> Optional[TracerProvider]:
    """Start sending traces to Inspectra.

    Every argument is optional and falls back to an environment variable (also read from .env):
      api_key      INSPECTRA_API_KEY
      host         INSPECTRA_HOST (default http://localhost:4318)
      service_name INSPECTRA_SERVICE_NAME (default: the script name)
      environment  INSPECTRA_ENVIRONMENT
    `instrument`: "auto" (default) traces every installed supported library; or pass a list
    like ["openai"]; or None to disable auto-tracing.
    Set INSPECTRA_ENABLED=false to turn tracing off entirely (e.g. in tests).
    Returns the tracer provider, or None if tracing is disabled.
    """
    global _provider, _enabled_integrations
    if _provider is not None:
        return _provider

    load_dotenv()

    if os.environ.get("INSPECTRA_ENABLED", "true").strip().lower() in _FALSY:
        logger.info("disabled by INSPECTRA_ENABLED")
        return None

    api_key = api_key or os.environ.get("INSPECTRA_API_KEY")
    if not api_key:
        logger.warning(
            "no API key (pass api_key= or set INSPECTRA_API_KEY); tracing is off"
        )
        return None
    host = (host or os.environ.get("INSPECTRA_HOST") or DEFAULT_HOST).rstrip("/")

    resource_attrs = {"service.name": service_name or _default_service_name()}
    environment = environment or os.environ.get("INSPECTRA_ENVIRONMENT")
    if environment:
        resource_attrs["deployment.environment"] = environment

    exporter = OTLPSpanExporter(
        endpoint=f"{host}/v1/traces",
        headers={"Authorization": f"Bearer {api_key}"},
        compression=Compression.Gzip,
    )
    provider = TracerProvider(resource=Resource.create(resource_attrs))
    provider.add_span_processor(_ContextProcessor())
    provider.add_span_processor(
        BatchSpanProcessor(exporter, schedule_delay_millis=flush_interval_ms)
    )
    trace.set_tracer_provider(provider)
    _provider = provider
    atexit.register(shutdown)

    if instrument:
        from . import _instrumentation

        names = _instrumentation.available() if instrument == "auto" else list(instrument)
        _enabled_integrations = _instrumentation.instrument(*names, provider=provider)

    logger.info(
        "tracing to %s (auto-traced: %s)",
        host,
        ", ".join(_enabled_integrations) or "none",
    )
    return provider


def enabled_integrations() -> List[str]:
    """Libraries that are being auto-traced."""
    return list(_enabled_integrations)


def flush(timeout_ms: int = 10_000) -> bool:
    """Send all buffered spans now (call before a short script exits)."""
    return _provider.force_flush(timeout_ms) if _provider else True


def shutdown() -> None:
    global _provider
    if _provider is not None:
        _provider.shutdown()
        _provider = None


def tracer() -> trace.Tracer:
    return trace.get_tracer("inspectra")
