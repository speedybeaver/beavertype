import type { SkillTrackEntry, TrainingStateV2 } from "@monkeytype/analysis";
import type { TrainingStatePayload } from "@monkeytype/contracts/analysis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAnalysisStorage,
  MemoryAnalysisDriver,
} from "../../src/ts/analysis/storage";
import {
  createCloudSyncManager,
  type CloudSyncManager,
} from "../../src/ts/analysis/sync";
import {
  applySyncedTrainingState,
  getTrainingState,
  getTrainingStateSyncPayload,
  reloadTrainingStateForTesting,
  subscribeTrainingStateChanged,
  TRAINING_STATE_STORAGE_KEY,
  updateTrainingState,
} from "../../src/ts/analysis/trainingState";

const skill: SkillTrackEntry = {
  id: "junc:ld",
  feature: "ld",
  carrierWords: ["world"],
  cause: "mechanical",
  recipe: "roll_experiment",
  arm: "treated",
  stage: "queued",
  baseline: {
    effectiveCostMs: 120,
    errorRate: 0.03,
    cleanN: 40,
    capturedAt: 1000,
  },
  coldChecks: [],
  netWpmDelta: 0,
  updatedAt: 1000,
};

const addSkill = (): TrainingStateV2 =>
  updateTrainingState((s) => ({ ...s, byGoal: { g1: { skills: [skill] } } }));

const remote = (updatedAt: number): TrainingStatePayload => ({
  updatedAt,
  state: { version: "ts2.0", fingerOverrides: { KeyE: "L4" }, byGoal: {} },
});

beforeEach(() => {
  window.localStorage.clear();
  reloadTrainingStateForTesting();
});

describe("training state cache", () => {
  it("writes synchronously, survives a reload and notifies on edits only", () => {
    const listener = vi.fn();
    subscribeTrainingStateChanged(listener);
    updateTrainingState((s) => s);
    expect(listener).not.toHaveBeenCalled();
    addSkill();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getTrainingState().byGoal["g1"]?.skills).toEqual([skill]);

    reloadTrainingStateForTesting();
    expect(getTrainingState().byGoal["g1"]?.skills).toEqual([skill]);
  });

  it("starts empty on missing or corrupt storage", () => {
    const empty = { version: "ts2.0", fingerOverrides: {}, byGoal: {} };
    expect(getTrainingState()).toEqual(empty);
    for (const junk of ["{", '{"uid":null,"updatedAt":1,"state":{}}']) {
      window.localStorage.setItem(TRAINING_STATE_STORAGE_KEY, junk);
      reloadTrainingStateForTesting();
      expect(getTrainingState()).toEqual(empty);
    }
  });

  it("never hands one account's state to another", () => {
    expect(getTrainingStateSyncPayload("a")).toBeNull(); // untouched
    addSkill();
    expect(
      getTrainingStateSyncPayload("a")?.state.byGoal["g1"]?.skills,
    ).toHaveLength(1);
    expect(getTrainingStateSyncPayload("b")).toBeNull();
    expect(getTrainingState().byGoal).toEqual({});
  });
});

describe("training state cloud sync", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(initial: TrainingStatePayload | null = null): {
    server: {
      data: TrainingStatePayload | null;
      puts: number;
      requests: number;
    };
    sync: CloudSyncManager;
    signOut: () => void;
  } {
    const server = { data: initial, puts: 0, requests: 0 };
    let uid: string | null = "u1";
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      server.requests += 1;
      const json = (data: unknown): Response =>
        new Response(JSON.stringify({ message: "ok", data }));
      if (!url.endsWith("/api/analysis/training-state")) {
        return json(url.includes("/batches") ? { batches: [] } : null);
      }
      if (init?.method === "PUT") {
        server.puts += 1;
        server.data = JSON.parse(init.body as string) as TrainingStatePayload;
      }
      return json(server.data);
    }) as typeof fetch;
    const sync = createCloudSyncManager({
      storage: createAnalysisStorage(new MemoryAnalysisDriver()),
      getUid: () => uid,
      getIdToken: async () => "tok",
      backendUrl: "/api",
      clientVersion: "test",
      fetchImpl,
      goalsPushDebounceMs: 1_000,
      goals: {
        getLocal: () => ({ updatedAt: 0, activeGoalId: null, goals: [] }),
        applyRemote: () => undefined,
      },
    });
    subscribeTrainingStateChanged(() => sync.notifyTrainingStateChanged());
    return { server, sync, signOut: () => void (uid = null) };
  }

  it("debounces a burst of edits into one background push", async () => {
    vi.useFakeTimers();
    const { server, sync } = setup();
    addSkill();
    updateTrainingState((s) => ({ ...s, fingerOverrides: { KeyE: "L3" } }));
    expect(server.requests).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(server.puts).toBe(1);
    expect(server.data?.state).toEqual(getTrainingState());
    sync.dispose();
  });

  it("stays offline while signed out", async () => {
    vi.useFakeTimers();
    const { server, sync, signOut } = setup();
    signOut();
    addSkill();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.requests).toBe(0);
    sync.dispose();
  });

  it("pulls newer cloud state without echoing it back, and pushes newer local state", async () => {
    addSkill();
    const { server, sync } = setup(remote(Date.now() + 60_000));
    await sync.syncDown();
    expect(getTrainingState().fingerOverrides).toEqual({ KeyE: "L4" });
    expect(server.puts).toBe(0);

    applySyncedTrainingState("u1", remote(1));
    addSkill();
    server.data = remote(2);
    await sync.syncDown();
    expect(server.data.state.byGoal["g1"]?.skills).toEqual([skill]);
    sync.dispose();
  });

  it("does not upload an untouched state", async () => {
    const { server, sync } = setup();
    await sync.syncDown();
    expect(server.puts).toBe(0);
    sync.dispose();
  });
});
