import { ValidationError } from "@inspectra/core";
import { ExportTraceServiceRequest } from "./proto";

/** One shape for both OTLP encodings: ids as lowercase hex, times as nanosecond strings. */
export interface OtlpAnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  arrayValue?: { values?: OtlpAnyValue[] };
  kvlistValue?: { values?: OtlpKeyValue[] };
  bytesValue?: string;
}
export interface OtlpKeyValue {
  key: string;
  value?: OtlpAnyValue;
}
export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind?: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes?: OtlpKeyValue[];
  events?: { name?: string; timeUnixNano?: string; attributes?: OtlpKeyValue[] }[];
  status?: { code?: number; message?: string };
}
export interface OtlpRequest {
  resourceSpans: {
    resource?: { attributes?: OtlpKeyValue[] };
    scopeSpans?: { scope?: { name?: string; version?: string }; spans?: OtlpSpan[] }[];
  }[];
}

const HEX_ID = /^[0-9a-f]+$/i;

/** OTLP/JSON may send ids as hex (spec) or base64 (some exporters). Normalize to hex. */
function toHexId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "";
  if (HEX_ID.test(value) && (value.length === 16 || value.length === 32)) {
    return value.toLowerCase();
  }
  return Buffer.from(value, "base64").toString("hex");
}

function normalizeSpanIds(req: OtlpRequest): OtlpRequest {
  for (const rs of req.resourceSpans ?? []) {
    for (const ss of rs.scopeSpans ?? []) {
      for (const span of ss.spans ?? []) {
        span.traceId = toHexId(span.traceId);
        span.spanId = toHexId(span.spanId);
        span.parentSpanId = span.parentSpanId ? toHexId(span.parentSpanId) : undefined;
        span.startTimeUnixNano = String(span.startTimeUnixNano ?? "0");
        span.endTimeUnixNano = String(span.endTimeUnixNano ?? span.startTimeUnixNano);
      }
    }
  }
  return req;
}

/** Decodes an OTLP/HTTP trace export body (protobuf or JSON). */
export function decodeOtlp(body: Buffer, contentType: "protobuf" | "json"): OtlpRequest {
  try {
    if (contentType === "json") {
      const parsed = JSON.parse(body.toString("utf8")) as OtlpRequest;
      return normalizeSpanIds({ resourceSpans: parsed.resourceSpans ?? [] });
    }
    const message = ExportTraceServiceRequest.decode(body);
    const obj = ExportTraceServiceRequest.toObject(message, {
      longs: String,
      bytes: String, // base64; converted to hex below
      enums: Number,
      defaults: false,
      arrays: true,
    }) as OtlpRequest;
    return normalizeSpanIds({ resourceSpans: obj.resourceSpans ?? [] });
  } catch (err) {
    throw new ValidationError(
      `Could not decode OTLP ${contentType} body: ${(err as Error).message}`,
    );
  }
}
