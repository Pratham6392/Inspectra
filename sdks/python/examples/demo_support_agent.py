"""A simulated customer-support agent that sends realistic traces to Inspectra.

No LLM key needed: model calls are faked, but the trace shape (agent → LLM → tool → LLM)
and token counts match a real agent. Some runs fail on purpose so judges have work to do.

    export INSPECTRA_API_KEY=insp_...
    python examples/demo_support_agent.py
"""

import contextvars
import random
import time

import inspectra

ORDERS = {
    "A100": {"status": "shipped", "eta": "Thursday"},
    "A200": {"status": "processing", "eta": "next week"},
    "A300": {"status": "delivered", "eta": None},
}

QUESTIONS = [
    ("Where is my order A100?", "A100", "ok"),
    ("Has order A300 arrived yet?", "A300", "ok"),
    ("When will A200 ship?", "A200", "ok"),
    ("Where is order A999?", "A999", "tool_error"),            # unknown order → tool fails
    ("Status of my order A100 please", "A100", "wrong_order"),  # agent looks up the wrong order
    ("Did A200 ship already?", "A200", "hallucination"),        # agent invents a tracking number
    ("Where's A300?", "A300", "wrong_order"),
    ("Can you check B777 for me?", "B777", "tool_error"),
]


@inspectra.observe(kind="llm", name="plan_step")
def plan(question: str) -> str:
    time.sleep(random.uniform(0.05, 0.15))
    inspectra.update_span(model="gpt-4o-mini", provider="openai", input_tokens=random.randint(180, 260), output_tokens=random.randint(20, 40))
    return "I should look up the order status with the lookup_order tool."


@inspectra.observe(kind="tool")
def lookup_order(order_id: str) -> dict:
    time.sleep(random.uniform(0.02, 0.08))
    if order_id not in ORDERS:
        raise KeyError(f"Order {order_id} not found")
    return {"order_id": order_id, **ORDERS[order_id]}


@inspectra.observe(kind="llm", name="extract_order_id")
def extract_order_id(question: str) -> str:
    """Simulated LLM call that pulls the order id out of the question."""
    time.sleep(random.uniform(0.05, 0.12))
    inspectra.update_span(model="gpt-4o-mini", provider="openai", input_tokens=random.randint(90, 140), output_tokens=4)
    order_id = _SCENARIO.get()[0]
    if _SCENARIO.get()[1] == "wrong_order":
        # The simulated model misreads the question: visible in the trace, not hidden.
        return random.choice([o for o in ORDERS if o != order_id])
    return order_id


@inspectra.observe(kind="llm", name="write_answer")
def answer(question: str, order: dict) -> str:
    time.sleep(random.uniform(0.1, 0.25))
    inspectra.update_span(model="gpt-4o-mini", provider="openai", input_tokens=random.randint(300, 420), output_tokens=random.randint(40, 90))
    if _SCENARIO.get()[1] == "hallucination":
        return f"Yes! Order {order['order_id']} shipped yesterday with tracking number 1Z999AA10123456784."
    status, eta = order["status"], order["eta"]
    return f"Order {order['order_id']} is {status}" + (f", expected {eta}." if eta else ".")


@inspectra.observe(kind="agent", name="support_agent")
def support_agent(question: str) -> str:
    plan(question)
    order_id = extract_order_id(question)
    try:
        order = lookup_order(order_id)
    except KeyError:
        return "Sorry, something went wrong. Please try again later."
    return answer(question, order)


# The scenario (true order id + intended failure) lives here, outside every span, so a judge
# has to find failures from what the agent actually did, exactly like with real traffic.
_SCENARIO: contextvars.ContextVar = contextvars.ContextVar("scenario")


def main() -> None:
    inspectra.init(service_name="demo-support-agent", environment="dev")
    for i, (question, order_id, mode) in enumerate(QUESTIONS):
        _SCENARIO.set((order_id, mode))
        with inspectra.trace_context(session_id=f"chat-{i // 2}", user_id=f"user-{i % 3}", tags=["demo"]):
            reply = support_agent(question)
        print(f"[{mode:>13}] {question} -> {reply}")
    inspectra.flush()
    print("\nSent", len(QUESTIONS), "traces. Open the Traces page in Inspectra.")


if __name__ == "__main__":
    main()
