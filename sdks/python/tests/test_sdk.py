"""SDK unit tests. Run: .venv/bin/python -m unittest discover -s tests"""

import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

import inspectra
from inspectra import _client
from inspectra._client import _ContextProcessor
from inspectra._dotenv import load_dotenv

# One global test provider: OpenTelemetry only allows setting it once per process.
_EXPORTER = InMemorySpanExporter()
_TEST_PROVIDER = TracerProvider()
_TEST_PROVIDER.add_span_processor(_ContextProcessor())
_TEST_PROVIDER.add_span_processor(SimpleSpanProcessor(_EXPORTER))
trace.set_tracer_provider(_TEST_PROVIDER)


class DotenvTests(unittest.TestCase):
    def test_loads_values_without_overriding(self):
        with tempfile.TemporaryDirectory() as tmp:
            env = Path(tmp) / ".env"
            env.write_text('# comment\nINSP_TEST_A=one\nexport INSP_TEST_B="two"\nINSP_TEST_C=keep\n')
            with mock.patch.dict(os.environ, {"INSP_TEST_C": "original"}, clear=False):
                load_dotenv(env)
                self.assertEqual(os.environ["INSP_TEST_A"], "one")
                self.assertEqual(os.environ["INSP_TEST_B"], "two")
                self.assertEqual(os.environ["INSP_TEST_C"], "original")
            os.environ.pop("INSP_TEST_A", None)
            os.environ.pop("INSP_TEST_B", None)


class InitTests(unittest.TestCase):
    def setUp(self):
        _client._provider = None

    def test_disabled_flag_turns_tracing_off(self):
        with mock.patch.dict(os.environ, {"INSPECTRA_ENABLED": "false", "INSPECTRA_API_KEY": "insp_x"}):
            self.assertIsNone(inspectra.init())

    def test_missing_key_warns_instead_of_raising(self):
        env = {k: v for k, v in os.environ.items() if k != "INSPECTRA_API_KEY"}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
            _client, "load_dotenv", return_value=None
        ), self.assertLogs("inspectra", level="WARNING"):
            self.assertIsNone(inspectra.init())


class ObserveTests(unittest.TestCase):
    def setUp(self):
        _EXPORTER.clear()

    def test_records_kind_io_context_and_nesting(self):
        @inspectra.observe(kind="tool")
        def lookup(order_id):
            return {"status": "shipped"}

        @inspectra.observe(kind="agent", name="agent")
        def agent(question):
            inspectra.update_span(model="gpt-4o-mini", input_tokens=10, output_tokens=5)
            return lookup("A1")

        with inspectra.trace_context(session_id="s1", user_id="u1", tags=["t"]):
            agent("hi")

        spans = {s.name: s for s in _EXPORTER.get_finished_spans()}
        self.assertEqual(spans["lookup"].attributes["openinference.span.kind"], "TOOL")
        self.assertEqual(spans["lookup"].attributes["input.value"], "A1")
        self.assertEqual(spans["lookup"].parent.span_id, spans["agent"].context.span_id)
        self.assertEqual(spans["agent"].attributes["llm.model_name"], "gpt-4o-mini")
        self.assertEqual(spans["agent"].attributes["session.id"], "s1")
        self.assertEqual(tuple(spans["agent"].attributes["tag.tags"]), ("t",))

    def test_errors_are_recorded_and_reraised(self):
        @inspectra.observe(kind="tool")
        def broken():
            raise KeyError("missing")

        with self.assertRaises(KeyError):
            broken()
        (span,) = _EXPORTER.get_finished_spans()
        self.assertEqual(span.status.status_code, trace.StatusCode.ERROR)
        self.assertTrue(any(e.name == "exception" for e in span.events))

    def test_async_functions(self):
        import asyncio

        @inspectra.observe(kind="llm")
        async def call():
            return "ok"

        self.assertEqual(asyncio.run(call()), "ok")
        (span,) = _EXPORTER.get_finished_spans()
        self.assertEqual(span.attributes["output.value"], "ok")


if __name__ == "__main__":
    unittest.main()
