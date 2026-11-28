"""Streaming, threads and cross-process propagation. Run: .venv/bin/python -m unittest discover -s tests"""

from __future__ import annotations

import asyncio
import threading
import unittest

from opentelemetry import trace

import inspectra
from _otel import EXPORTER as _EXPORTER


def _spans():
    return {s.name: s for s in _EXPORTER.get_finished_spans()}


class GeneratorTests(unittest.TestCase):
    def setUp(self):
        _EXPORTER.clear()

    def test_span_stays_open_until_the_stream_is_consumed(self):
        @inspectra.observe(kind="tool")
        def child():
            return "c"

        @inspectra.observe(kind="llm")
        def stream(n):
            for i in range(n):
                child()
                yield f"tok{i} "

        @inspectra.observe(kind="agent")
        def agent():
            return "".join(stream(3))

        self.assertEqual(agent(), "tok0 tok1 tok2 ")
        spans = _spans()
        self.assertEqual(spans["stream"].attributes["output.value"], "tok0 tok1 tok2 ")
        self.assertEqual(spans["stream"].attributes["inspectra.stream.items"], 3)
        self.assertEqual(spans["stream"].parent.span_id, spans["agent"].context.span_id)
        # Work done inside the generator body nests under the generator's span.
        children = [s for s in _EXPORTER.get_finished_spans() if s.name == "child"]
        self.assertEqual(len(children), 3)
        for c in children:
            self.assertEqual(c.parent.span_id, spans["stream"].context.span_id)
        self.assertEqual(spans["stream"].status.status_code, trace.StatusCode.OK)

    def test_caller_code_between_items_is_not_a_child_of_the_stream(self):
        @inspectra.observe(kind="tool")
        def caller_step():
            return 1

        @inspectra.observe(kind="llm")
        def stream():
            yield "a"
            yield "b"

        @inspectra.observe(kind="agent")
        def agent():
            for _ in stream():
                caller_step()

        agent()
        spans = _spans()
        self.assertEqual(spans["caller_step"].parent.span_id, spans["agent"].context.span_id)

    def test_closing_early_ends_the_span(self):
        @inspectra.observe(kind="llm")
        def stream():
            yield 1
            yield 2
            yield 3

        for item in stream():
            if item == 2:
                break
        # CPython closes the abandoned generator immediately (refcount); force it elsewhere.
        import gc

        gc.collect()
        span = _spans()["stream"]
        self.assertTrue(span.attributes["inspectra.stream.closed_early"])
        self.assertEqual(span.attributes["inspectra.stream.items"], 2)
        self.assertEqual(span.attributes["output.value"], "[1, 2]")

    def test_error_mid_stream_is_recorded_and_reraised(self):
        @inspectra.observe(kind="llm")
        def stream():
            yield "a"
            raise ValueError("boom")

        with self.assertRaises(ValueError):
            list(stream())
        span = _spans()["stream"]
        self.assertEqual(span.status.status_code, trace.StatusCode.ERROR)

    def test_send_and_return_value_pass_through(self):
        @inspectra.observe(kind="tool")
        def echo():
            received = yield "ready"
            yield f"got {received}"

        gen = echo()
        self.assertEqual(next(gen), "ready")
        self.assertEqual(gen.send("x"), "got x")
        with self.assertRaises(StopIteration):
            next(gen)

    def test_async_generator(self):
        @inspectra.observe(kind="llm")
        async def stream():
            for i in range(2):
                await asyncio.sleep(0)
                yield f"t{i}"

        @inspectra.observe(kind="agent")
        async def agent():
            return [x async for x in stream()]

        self.assertEqual(asyncio.run(agent()), ["t0", "t1"])
        spans = _spans()
        self.assertEqual(spans["stream"].attributes["output.value"], "t0t1")
        self.assertEqual(spans["stream"].parent.span_id, spans["agent"].context.span_id)

    def test_async_generator_closed_early(self):
        @inspectra.observe(kind="llm")
        async def stream():
            for i in range(10):
                yield i

        async def consume():
            gen = stream()
            async for item in gen:
                if item == 1:
                    break
            await gen.aclose()

        asyncio.run(consume())
        span = _spans()["stream"]
        self.assertTrue(span.attributes["inspectra.stream.closed_early"])
        self.assertEqual(span.attributes["inspectra.stream.items"], 2)

    def test_exception_thrown_into_generator_reaches_it(self):
        @inspectra.observe(kind="tool")
        def worker():
            try:
                yield "first"
            except KeyError:
                yield "handled"

        gen = worker()
        next(gen)
        self.assertEqual(gen.throw(KeyError("x")), "handled")
        gen.close()

    def test_large_streams_are_truncated_but_counted(self):
        @inspectra.observe(kind="llm")
        def stream():
            for _ in range(100):
                yield "x" * 1_000

        list(stream())
        span = _spans()["stream"]
        self.assertEqual(span.attributes["inspectra.stream.items"], 100)
        self.assertTrue(span.attributes["output.value"].endswith("…"))
        self.assertLessEqual(len(span.attributes["output.value"]), 32_001)


class ThreadTests(unittest.TestCase):
    def setUp(self):
        _EXPORTER.clear()

    def test_plain_thread_without_helper_loses_the_parent(self):
        # Documents the problem the helpers solve.
        @inspectra.observe(kind="tool")
        def work():
            return 1

        @inspectra.observe(kind="agent")
        def agent():
            t = threading.Thread(target=work)
            t.start()
            t.join()

        agent()
        spans = _spans()
        self.assertIsNone(spans["work"].parent)

    def test_bind_context_keeps_parent_and_session(self):
        @inspectra.observe(kind="tool")
        def work():
            return 1

        @inspectra.observe(kind="agent")
        def agent():
            t = threading.Thread(target=inspectra.bind_context(work))
            t.start()
            t.join()

        with inspectra.trace_context(session_id="s-thread"):
            agent()
        spans = _spans()
        self.assertEqual(spans["work"].parent.span_id, spans["agent"].context.span_id)
        self.assertEqual(spans["work"].attributes["session.id"], "s-thread")

    def test_context_thread_pool_executor(self):
        @inspectra.observe(kind="tool")
        def work(i):
            return i * 2

        @inspectra.observe(kind="agent")
        def agent():
            with inspectra.ContextThreadPoolExecutor(max_workers=3) as pool:
                return list(pool.map(work, range(5)))

        self.assertEqual(agent(), [0, 2, 4, 6, 8])
        agent_span = _spans()["agent"]
        workers = [s for s in _EXPORTER.get_finished_spans() if s.name == "work"]
        self.assertEqual(len(workers), 5)
        for w in workers:
            self.assertEqual(w.parent.span_id, agent_span.context.span_id)


class PropagationTests(unittest.TestCase):
    def setUp(self):
        _EXPORTER.clear()

    def test_headers_continue_the_trace_in_another_process(self):
        captured = {}

        @inspectra.observe(kind="agent")
        def sender():
            captured.update(inspectra.get_trace_headers())

        with inspectra.trace_context(session_id="s1", user_id="u1", tags=["remote"]):
            sender()

        self.assertIn("traceparent", captured)

        # Simulate the receiving process: empty context, headers in a different case.
        @inspectra.observe(kind="tool")
        def remote_work():
            return "done"

        headers = {k.title(): v for k, v in captured.items()}
        thread = threading.Thread(target=lambda: _run_remote(headers, remote_work))
        thread.start()
        thread.join()

        spans = _spans()
        self.assertEqual(spans["remote_work"].context.trace_id, spans["sender"].context.trace_id)
        self.assertEqual(spans["remote_work"].parent.span_id, spans["sender"].context.span_id)
        self.assertEqual(spans["remote_work"].attributes["session.id"], "s1")
        self.assertEqual(spans["remote_work"].attributes["user.id"], "u1")

    def test_no_headers_outside_a_span(self):
        self.assertNotIn("traceparent", inspectra.get_trace_headers())

    def test_bad_headers_never_raise(self):
        @inspectra.observe(kind="tool")
        def remote_work():
            return "ok"

        for headers in (None, {}, {"traceparent": "garbage", "x-inspectra-context": "{not json"}):
            with inspectra.continue_trace(headers):
                self.assertEqual(remote_work(), "ok")
        self.assertIsNone(_spans()["remote_work"].parent)


def _run_remote(headers, fn):
    with inspectra.continue_trace(headers):
        fn()


if __name__ == "__main__":
    unittest.main()
