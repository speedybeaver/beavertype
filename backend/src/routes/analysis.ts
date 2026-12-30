import {
  TrainingStatePayloadSchema,
  type analysisContract,
} from "@monkeytype/contracts/analysis";
import type { Handlers } from "../contract";
import { ok, requireBlobs, userLogsPrefix } from "./keystroke-logs";

// Under logs/{uid}/ beside goals.json, so revoking or deleting an account purges it too.
function trainingStateObjectKey(uid: string): string {
  return `${userLogsPrefix(uid)}training-state.json`;
}

export const analysis: Handlers<typeof analysisContract> = {
  async getTrainingState(_req, c) {
    const blobs = requireBlobs(c);
    const obj = await blobs.get(trainingStateObjectKey(c.var.token.uid));
    const raw: unknown = await obj?.json().catch(() => null);
    const parsed = TrainingStatePayloadSchema.safeParse(raw);
    return ok("Training state retrieved", parsed.success ? parsed.data : null);
  },

  async putTrainingState({ body }, c) {
    const blobs = requireBlobs(c);
    await blobs.put(
      trainingStateObjectKey(c.var.token.uid),
      JSON.stringify(body),
      { httpMetadata: { contentType: "application/json" } },
    );
    return ok("Training state saved", body);
  },
};
