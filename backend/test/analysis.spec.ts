import { env } from "cloudflare:workers";
import { MAX_TRAINING_STATE_BYTES } from "@monkeytype/contracts/analysis";
import { describe, expect, it } from "vitest";
import worker, { app } from "../src/index";
import { call, emulatorToken } from "./helpers";

const PATH = "/analysis/training-state";

const payload = {
  updatedAt: 1796400000000,
  state: {
    version: "ts2.0",
    fingerOverrides: { KeyE: "L3" },
    byGoal: {
      goal_main: {
        skills: [
          {
            id: "junc:ld",
            feature: "ld",
            carrierWords: ["world", "old"],
            cause: "mechanical",
            recipe: "roll_experiment",
            arm: "treated",
            pairedControlId: "junc:rn",
            stage: "consolidating",
            baseline: {
              effectiveCostMs: 121.5,
              errorRate: 0.04,
              cleanN: 41,
              capturedAt: 1796300000000,
            },
            coldChecks: [
              {
                day: "2026-12-04",
                effectiveCostMs: 101,
                errorRate: 0.02,
                n: 8,
                passed: true,
              },
            ],
            netWpmDelta: 0,
            updatedAt: 1796390000000,
          },
        ],
        lastSessionEndAt: 1796395000000,
      },
    },
  },
};

describe("training state", () => {
  it("round-trips through /api/analysis/training-state, stored beside goals.json", async () => {
    const uid = "ts_roundtrip";
    expect((await call("GET", PATH, { uid })).body.data).toBeNull();

    const url = `https://beavertype.com/api${PATH}`;
    const headers = {
      Authorization: `Bearer ${emulatorToken(uid)}`,
      "Content-Type": "application/json",
    };
    const ctx = {
      waitUntil: () => undefined,
      passThroughOnException: () => undefined,
    } as unknown as ExecutionContext;
    const put = await worker.fetch(
      new Request(url, {
        method: "PUT",
        headers,
        body: JSON.stringify(payload),
      }),
      env,
      ctx,
    );
    expect(put.status).toBe(200);
    const get = await worker.fetch(new Request(url, { headers }), env, ctx);
    expect((await get.json<{ data: unknown }>()).data).toEqual(payload);
    expect(
      await env.BLOBS.get(`logs/${uid}/training-state.json`),
    ).not.toBeNull();
  });

  it("requires auth and isolates users", async () => {
    expect((await call("GET", PATH)).status).toBe(401);
    expect((await call("PUT", PATH, { body: payload })).status).toBe(401);
    await call("PUT", PATH, { uid: "ts_a", body: payload });
    expect((await call("GET", PATH, { uid: "ts_b" })).body.data).toBeNull();
  });

  it("is hidden from the batch list and purged with the cloud logs", async () => {
    const uid = "ts_purge";
    await call("PUT", PATH, { uid, body: payload });
    const list = await call("GET", "/keystroke-logs/batches", { uid });
    expect(list.body.data.batches).toEqual([]);
    const purge = await call("DELETE", "/keystroke-logs", { uid });
    expect(purge.body.data.deletedCount).toBe(1);
    expect((await call("GET", PATH, { uid })).body.data).toBeNull();
  });

  it("rejects malformed state and treats corrupt objects as absent", async () => {
    const uid = "ts_invalid";
    const bad = [
      {},
      { ...payload, state: { ...payload.state, version: "ts1.0" } },
      {
        ...payload,
        state: { ...payload.state, fingerOverrides: { KeyE: "X9" } },
      },
    ];
    for (const body of bad) {
      expect((await call("PUT", PATH, { uid, body })).status).toBe(422);
    }
    await env.BLOBS.put(`logs/${uid}/training-state.json`, "not json");
    const res = await call("GET", PATH, { uid });
    expect(res.status).toBe(200);
    expect(res.body.data).toBeNull();
  });

  it("rejects bodies over 256 KB, with or without a content-length", async () => {
    const uid = "ts_large";
    const body = JSON.stringify({
      ...payload,
      padding: "x".repeat(MAX_TRAINING_STATE_BYTES),
    });
    const headers = {
      Authorization: `Bearer ${emulatorToken(uid)}`,
      "Content-Type": "application/json",
    };
    const sized = await app.request(
      PATH,
      {
        method: "PUT",
        headers: { ...headers, "Content-Length": String(body.length) },
        body,
      },
      env,
    );
    expect(sized.status).toBe(413);
    const streamed = await app.request(
      PATH,
      { method: "PUT", headers, body: new Blob([body]).stream() },
      env,
    );
    expect(streamed.status).toBe(413);
    expect((await call("GET", PATH, { uid })).body.data).toBeNull();
  });
});
