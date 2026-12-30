import { initContract } from "@ts-rest/core";
import { z } from "zod";
import {
  CommonResponses,
  meta,
  responseWithData,
  responseWithNullableData,
} from "./util/api";

/** Cap on the raw PUT body, checked before it is parsed. */
export const MAX_TRAINING_STATE_BYTES = 256 * 1024;

const FingerIdSchema = z.enum([
  "L5",
  "L4",
  "L3",
  "L2",
  "L1",
  "R1",
  "R2",
  "R3",
  "R4",
  "R5",
]);

const FeatureSchema = z.string().min(1).max(32);
const EpochMsSchema = z.number().finite().nonnegative();
const CostMsSchema = z.number().finite().nonnegative();
const ErrorRateSchema = z.number().min(0).max(1);
/** Weighted sample counts may be fractional. */
const SampleCountSchema = z.number().finite().nonnegative();

export const ColdCheckRecordSchema = z.object({
  day: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/),
  effectiveCostMs: CostMsSchema,
  errorRate: ErrorRateSchema,
  n: SampleCountSchema,
  passed: z.boolean(),
});

export const SkillTrackEntrySchema = z.object({
  id: z.string().min(1).max(64),
  feature: FeatureSchema,
  carrierWords: z.array(z.string().min(1).max(64)).max(50),
  cause: z.enum(["order_error", "mechanical", "planning", "boundary"]),
  recipe: z.enum(["clean_lock_ramp", "roll_experiment", "burst_chain"]),
  arm: z.enum(["treated", "control"]),
  pairedControlId: z.string().min(1).max(64).optional(),
  stage: z.enum([
    "queued",
    "clean_lock",
    "blend",
    "consolidating",
    "mastered",
    "slipping",
  ]),
  baseline: z.object({
    effectiveCostMs: CostMsSchema,
    errorRate: ErrorRateSchema,
    cleanN: SampleCountSchema,
    capturedAt: EpochMsSchema,
  }),
  coldChecks: z.array(ColdCheckRecordSchema).max(60),
  netWpmDelta: z.number().finite(),
  updatedAt: EpochMsSchema,
});

export const TrainingStateV2Schema = z.object({
  version: z.literal("ts2.0"),
  fingerOverrides: z.record(z.string().min(1).max(32), FingerIdSchema),
  byGoal: z.record(
    z.string().min(1).max(512),
    z.object({
      skills: z.array(SkillTrackEntrySchema).max(500),
      lastSessionEndAt: EpochMsSchema.optional(),
    }),
  ),
});

export const TrainingStatePayloadSchema = z.object({
  /** Last local edit; the newer side wins on sync. */
  updatedAt: EpochMsSchema,
  state: TrainingStateV2Schema,
});
export type TrainingStatePayload = z.infer<typeof TrainingStatePayloadSchema>;

export const GetTrainingStateResponseSchema = responseWithNullableData(
  TrainingStatePayloadSchema,
);
export type GetTrainingStateResponse = z.infer<
  typeof GetTrainingStateResponseSchema
>;

export const PutTrainingStateResponseSchema = responseWithData(
  TrainingStatePayloadSchema,
);
export type PutTrainingStateResponse = z.infer<
  typeof PutTrainingStateResponseSchema
>;

const c = initContract();

export const analysisContract = c.router(
  {
    getTrainingState: {
      summary: "get synced training state",
      description:
        "Get the synced skill training state for the authenticated user.",
      method: "GET",
      path: "/training-state",
      responses: {
        200: GetTrainingStateResponseSchema,
      },
      metadata: meta({
        rateLimit: "analysisTrainingStateGet",
      }),
    },
    putTrainingState: {
      summary: "save synced training state",
      description:
        "Save the synced skill training state for the authenticated user.",
      method: "PUT",
      path: "/training-state",
      body: TrainingStatePayloadSchema,
      responses: {
        200: PutTrainingStateResponseSchema,
      },
      metadata: meta({
        rateLimit: "analysisTrainingStatePut",
      }),
    },
  },
  {
    pathPrefix: "/analysis",
    strictStatusCodes: true,
    metadata: meta({
      openApiTags: "analysis",
    }),
    commonResponses: CommonResponses,
  },
);
