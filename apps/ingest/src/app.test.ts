import { gzipSync } from "node:zlib";
import { projectScope } from "@inspectra/core";
import type { JobQueues } from "@inspectra/queue";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { createIngestApp } from "./app";

const SCOPE = projectScope("ws_1", "prj_1");
const VALID_KEY = "insp_valid";

function setup(maxBodyBytes = 1024) {
  const added: { name: string; payload: Record<string, unknown> }[] = [];
  const queues = {
    add: async (name: string, payload: Record<string, unknown>) => {
      added.push({ name, payload });
    },
  } as unknown as JobQueues;
  const app = createIngestApp({
    queues,
    resolveKey: async (key) => (key === VALID_KEY ? SCOPE : null),
    maxBodyBytes,
    logger: pino({ level: "silent" }),
  });
  return { app, added };
}

const post = (app: ReturnType<typeof setup>["app"], init: RequestInit) =>
  app.request("/v1/traces", { method: "POST", ...init });

describe("POST /v1/traces", () => {
  it("rejects requests without an API key", async () => {
    const { app, added } = setup();
    const res = await post(app, { body: "{}", headers: { "content-type": "application/json" } });
    expect(res.status).toBe(401);
    expect(added).toHaveLength(0);
  });

  it("rejects unknown keys", async () => {
    const { app } = setup();
    const res = await post(app, {
      body: "{}",
      headers: { "content-type": "application/json", authorization: "Bearer insp_wrong" },
    });
    expect(res.status).toBe(401);
  });

  it("rejects unsupported content types", async () => {
    const { app } = setup();
    const res = await post(app, {
      body: "hello",
      headers: { "content-type": "text/plain", authorization: `Bearer ${VALID_KEY}` },
    });
    expect(res.status).toBe(400);
  });

  it("rejects bodies over the size limit", async () => {
    const { app, added } = setup(10);
    const res = await post(app, {
      body: JSON.stringify({ resourceSpans: [] }),
      headers: { "content-type": "application/json", "x-api-key": VALID_KEY },
    });
    expect(res.status).toBe(413);
    expect(added).toHaveLength(0);
  });

  it("enqueues a valid batch with the key's project scope", async () => {
    const { app, added } = setup();
    const body = JSON.stringify({ resourceSpans: [] });
    const res = await post(app, {
      body,
      headers: { "content-type": "application/json", authorization: `Bearer ${VALID_KEY}` },
    });
    expect(res.status).toBe(200);
    expect(added).toHaveLength(1);
    expect(added[0]?.name).toBe("ingest-batch");
    expect(added[0]?.payload.scope).toEqual(SCOPE);
    expect(added[0]?.payload.contentType).toBe("json");
    expect(Buffer.from(String(added[0]?.payload.body), "base64").toString()).toBe(body);
  });

  it("decompresses gzip bodies before enqueueing", async () => {
    const { app, added } = setup();
    const body = JSON.stringify({ resourceSpans: [] });
    const res = await post(app, {
      body: gzipSync(body),
      headers: {
        "content-type": "application/x-protobuf",
        "content-encoding": "gzip",
        authorization: `Bearer ${VALID_KEY}`,
      },
    });
    expect(res.status).toBe(200);
    expect(added[0]?.payload.contentType).toBe("protobuf");
    expect(Buffer.from(String(added[0]?.payload.body), "base64").toString()).toBe(body);
  });
});
