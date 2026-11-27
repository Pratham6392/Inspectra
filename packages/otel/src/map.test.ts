import { describe, expect, it } from "vitest";
import { decodeOtlp } from "./decode";
import { mapOtlpToSpans } from "./map";
import { estimateCost } from "./pricing";
import { ExportTraceServiceRequest } from "./proto";

const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const ROOT_ID = "b7ad6b7169203331";
const CHILD_ID = "00f067aa0ba902b7";

const kv = (key: string, value: Record<string, unknown>) => ({ key, value });

function encodeSample(): Buffer {
  const payload = {
    resourceSpans: [
      {
        resource: { attributes: [kv("deployment.environment", { stringValue: "prod" })] },
        scopeSpans: [
          {
            spans: [
              {
                traceId: Buffer.from(TRACE_ID, "hex"),
                spanId: Buffer.from(ROOT_ID, "hex"),
                name: "support_agent",
                startTimeUnixNano: "1700000000000000000",
                endTimeUnixNano: "1700000002500000000",
                attributes: [
                  kv("openinference.span.kind", { stringValue: "AGENT" }),
                  kv("input.value", { stringValue: "Where is my order?" }),
                  kv("session.id", { stringValue: "sess-1" }),
                  kv("tag.tags", { arrayValue: { values: [{ stringValue: "beta" }] } }),
                  kv("inspectra.eval.run_id", { stringValue: "run_1" }),
                  kv("inspectra.eval.case_id", { stringValue: "case-7" }),
                  kv("inspectra.eval.trial", { intValue: 2 }),
                ],
                status: { code: 1 },
              },
              {
                traceId: Buffer.from(TRACE_ID, "hex"),
                spanId: Buffer.from(CHILD_ID, "hex"),
                parentSpanId: Buffer.from(ROOT_ID, "hex"),
                name: "ChatCompletion",
                startTimeUnixNano: "1700000000100000000",
                endTimeUnixNano: "1700000001100000000",
                attributes: [
                  kv("openinference.span.kind", { stringValue: "LLM" }),
                  kv("llm.model_name", { stringValue: "gpt-4o-mini" }),
                  kv("llm.token_count.prompt", { intValue: 1000 }),
                  kv("llm.token_count.completion", { intValue: 200 }),
                  kv("llm.input_messages.0.message.role", { stringValue: "user" }),
                  kv("llm.input_messages.0.message.content", { stringValue: "hi" }),
                ],
                status: { code: 2, message: "rate limited" },
              },
            ],
          },
        ],
      },
    ],
  };
  const message = ExportTraceServiceRequest.fromObject(payload);
  return Buffer.from(ExportTraceServiceRequest.encode(message).finish());
}

describe("OTLP protobuf decoding and mapping", () => {
  const spans = mapOtlpToSpans(decodeOtlp(encodeSample(), "protobuf"));
  const root = spans.find((s) => s.spanId === ROOT_ID);
  const child = spans.find((s) => s.spanId === CHILD_ID);

  it("decodes ids as hex and links parent/child", () => {
    expect(spans).toHaveLength(2);
    expect(root?.traceId).toBe(TRACE_ID);
    expect(root?.parentSpanId).toBeNull();
    expect(child?.parentSpanId).toBe(ROOT_ID);
  });

  it("maps timing, kinds and trace context", () => {
    expect(root?.kind).toBe("agent");
    expect(root?.durationMs).toBe(2500);
    expect(root?.input).toBe("Where is my order?");
    expect(root?.sessionId).toBe("sess-1");
    expect(root?.environment).toBe("prod");
    expect(root?.tags).toEqual(["beta"]);
  });

  it("reads the eval context stamped by evaluate(), and leaves production spans null", () => {
    expect(root?.evalRunId).toBe("run_1");
    expect(root?.evalCaseId).toBe("case-7");
    expect(root?.evalTrial).toBe(2);
    expect(child?.evalRunId).toBeNull();
    expect(child?.evalTrial).toBeNull();
  });

  it("maps LLM model, tokens, cost, messages and errors", () => {
    expect(child?.kind).toBe("llm");
    expect(child?.model).toBe("gpt-4o-mini");
    expect(child?.inputTokens).toBe(1000);
    expect(child?.outputTokens).toBe(200);
    expect(child?.cost).toBeCloseTo(estimateCost("gpt-4o-mini", 1000, 200) ?? 0);
    expect(child?.input).toBe(JSON.stringify([{ role: "user", content: "hi" }]));
    expect(child?.status).toBe("error");
    expect(child?.statusMessage).toBe("rate limited");
    // Lifted attributes are not duplicated in the attribute bag.
    expect(child?.attributes["llm.input_messages.0.message.content"]).toBeUndefined();
  });
});

describe("OTLP JSON decoding", () => {
  it("accepts hex ids and string nanos", () => {
    const body = Buffer.from(
      JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: TRACE_ID,
                    spanId: ROOT_ID,
                    name: "tool:search",
                    startTimeUnixNano: "1700000000000000000",
                    endTimeUnixNano: "1700000000300000000",
                    attributes: [{ key: "inspectra.span.kind", value: { stringValue: "tool" } }],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    const [span] = mapOtlpToSpans(decodeOtlp(body, "json"));
    expect(span?.kind).toBe("tool");
    expect(span?.durationMs).toBe(300);
  });
});
