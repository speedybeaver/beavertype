import type { TrainingStateV2 } from "@monkeytype/analysis";
import {
  TrainingStatePayloadSchema,
  type TrainingStatePayload,
} from "@monkeytype/contracts/analysis";
import { createSignal } from "solid-js";
import { z } from "zod";

export const TRAINING_STATE_STORAGE_KEY = "beavertype:trainingState:v2";

const PersistedSchema = TrainingStatePayloadSchema.extend({
  /** Account this state belongs to; null while never synced. */
  uid: z.string().nullable(),
});

type Persisted = {
  uid: string | null;
  /** 0 = never edited, so there is nothing worth syncing. */
  updatedAt: number;
  state: TrainingStateV2;
};

const EMPTY: Persisted = {
  uid: null,
  updatedAt: 0,
  state: { version: "ts2.0", fingerOverrides: {}, byGoal: {} },
};

function readPersisted(): Persisted {
  try {
    const raw = window.localStorage.getItem(TRAINING_STATE_STORAGE_KEY);
    if (raw === null) return EMPTY;
    const parsed = PersistedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : EMPTY;
  } catch {
    return EMPTY;
  }
}

const [current, setCurrent] = createSignal<Persisted | null>(null);
const changeListeners = new Set<() => void>();

/** localStorage is read once; afterwards every read is in-memory. */
function load(): Persisted {
  const loaded = current();
  if (loaded !== null) return loaded;
  const persisted = readPersisted();
  setCurrent(persisted);
  return persisted;
}

function save(next: Persisted): void {
  setCurrent(next);
  try {
    window.localStorage.setItem(
      TRAINING_STATE_STORAGE_KEY,
      JSON.stringify(next),
    );
  } catch {
    // Ignore quota/storage errors in private browsing; in-memory state still works.
  }
}

/** Synchronous, so it is safe on the Tab-restart path. */
export function getTrainingState(): TrainingStateV2 {
  return load().state;
}

/** Saves locally right away; the cloud push is debounced in sync.ts. */
export function updateTrainingState(
  update: (state: TrainingStateV2) => TrainingStateV2,
): TrainingStateV2 {
  const previous = load();
  const state = update(previous.state);
  if (state === previous.state) return state;
  save({ ...previous, updatedAt: Date.now(), state });
  for (const listener of changeListeners) listener();
  return state;
}

/**
 * Payload to sync for `uid`, or null when there is nothing to push. State left
 * behind by another account on this browser is dropped, never uploaded.
 */
export function getTrainingStateSyncPayload(
  uid: string,
): TrainingStatePayload | null {
  const persisted = load();
  if (persisted.uid !== null && persisted.uid !== uid) {
    save({ ...EMPTY, uid });
    return null;
  }
  if (persisted.updatedAt === 0) return null;
  if (persisted.uid === null) save({ ...persisted, uid });
  return { updatedAt: persisted.updatedAt, state: persisted.state };
}

/** Applies a cloud payload locally without re-triggering a cloud push. */
export function applySyncedTrainingState(
  uid: string,
  payload: TrainingStatePayload,
): void {
  save({ uid, updatedAt: payload.updatedAt, state: payload.state });
}

/** Subscribes to local edits for cloud sync. */
export function subscribeTrainingStateChanged(
  listener: () => void,
): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/** Test-only: forgets the in-memory copy, like a page reload. */
export function reloadTrainingStateForTesting(): void {
  changeListeners.clear();
  setCurrent(null);
}
