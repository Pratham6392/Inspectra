"""Attribute keys. Inspectra reads the OpenInference conventions, so spans from any
OpenInference instrumentor and from this SDK look the same to the backend."""

SPAN_KIND = "openinference.span.kind"
INPUT_VALUE = "input.value"
OUTPUT_VALUE = "output.value"
SESSION_ID = "session.id"
USER_ID = "user.id"
TAGS = "tag.tags"
METADATA = "metadata"
LLM_MODEL = "llm.model_name"
LLM_PROVIDER = "llm.provider"
LLM_INPUT_TOKENS = "llm.token_count.prompt"
LLM_OUTPUT_TOKENS = "llm.token_count.completion"
LLM_COST = "llm.cost.total"

KINDS = {
    "agent": "AGENT",
    "llm": "LLM",
    "tool": "TOOL",
    "retriever": "RETRIEVER",
    "embedding": "EMBEDDING",
    "chain": "CHAIN",
    "span": "CHAIN",
}
