import { z } from "zod"

import { successResponseSchema } from "./common"

export const modelCardMetadataSchema = z.object({
  contextWindowTokens: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  maxPromptTokens: z.number().int().positive().optional(),
  features: z.array(z.string()).optional(),
})

export const modelConfigSnapshotSchema = z.object({
  modelCardMetadata: z.record(z.string(), modelCardMetadataSchema),
  hiddenModels: z.array(z.string()),
  modelSupportedReasoningEfforts: z.record(z.string(), z.array(z.string())),
})

export const modelVisibilityRequestSchema = z.object({
  hidden: z.boolean(),
})

export const modelVisibilityResponseSchema = successResponseSchema.extend({
  model: z.string(),
  hidden: z.boolean(),
  hiddenModels: z.array(z.string()),
})

export const adminModelListItemSchema = z.object({
  id: z.string(),
  object: z.literal("model"),
  type: z.literal("model"),
  created: z.number().int().nonnegative(),
  created_at: z.iso.datetime({ offset: true }),
  owned_by: z.string(),
  display_name: z.string(),
})

export const adminModelsResponseSchema = z.object({
  object: z.literal("list"),
  data: z.array(adminModelListItemSchema),
  has_more: z.boolean(),
})

export type ModelCardMetadata = z.infer<typeof modelCardMetadataSchema>
export type ModelConfigSnapshot = z.infer<typeof modelConfigSnapshotSchema>
export type ModelVisibilityRequest = z.infer<
  typeof modelVisibilityRequestSchema
>
export type ModelVisibilityResponse = z.infer<
  typeof modelVisibilityResponseSchema
>
export type AdminModelListItem = z.infer<typeof adminModelListItemSchema>
export type AdminModelsResponse = z.infer<typeof adminModelsResponseSchema>
