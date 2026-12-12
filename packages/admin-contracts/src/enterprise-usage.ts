import { z } from "zod"

export const enterpriseSectionStatusSchema = z.enum([
  "ok",
  "not_ready",
  "permission_required",
  "unavailable",
])

export const modelCreditsSchema = z.object({
  model: z.string(),
  credits: z.number(),
})

export const enterpriseMemberMetricsSchema = z.object({
  aiCreditsUsed: z.number(),
  interactions: z.number(),
  codeGenerations: z.number(),
  codeAcceptances: z.number(),
  locAdded: z.number(),
  locDeleted: z.number(),
  features: z.array(z.string()),
})

export const enterpriseMemberSchema = z.object({
  id: z.number(),
  login: z.string(),
  avatarUrl: z.string().nullable(),
  planType: z.string(),
  team: z.string().nullable(),
  seatCreatedAt: z.string().nullable(),
  pendingCancellationDate: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
  lastActivityEditor: z.string().nullable(),
  creditsUsed: z.number().nullable(),
  topModels: z.array(modelCreditsSchema),
  metrics: enterpriseMemberMetricsSchema.nullable(),
})

export const enterpriseRecentRequestSchema = z.object({
  timestamp: z.string(),
  login: z.string(),
  endpoint: z.string(),
  model: z.string().nullable(),
  credits: z.number().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  cacheReadTokens: z.number().nullable(),
  cacheWriteTokens: z.number().nullable(),
})

export const enterpriseUsageDetailSchema = z.object({
  slug: z.string(),
  name: z.string(),
  period: z.object({ year: z.number(), month: z.number() }),
  seatCount: z.number(),
  activeThisMonth: z.number(),
  creditsUsed: z.number(),
  billedCredits: z.number(),
  models: z.array(modelCreditsSchema),
  members: z.array(enterpriseMemberSchema),
  metrics: z.object({
    status: enterpriseSectionStatusSchema,
    startDay: z.string().nullable(),
    endDay: z.string().nullable(),
    daily: z.array(
      z.object({
        day: z.string(),
        activeUsers: z.number(),
        interactions: z.number(),
        codeGenerations: z.number(),
        codeAcceptances: z.number(),
      }),
    ),
  }),
  recentRequests: z.object({
    status: enterpriseSectionStatusSchema,
    items: z.array(enterpriseRecentRequestSchema),
  }),
})

export const enterpriseUsageSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    generatedAt: z.string(),
    stale: z.boolean(),
    enterprises: z.array(enterpriseUsageDetailSchema),
  }),
  z.object({ status: z.literal("permission_required") }),
  z.object({ status: z.literal("unavailable") }),
  z.object({ status: z.literal("not_configured") }),
])

export type EnterpriseSectionStatus = z.infer<
  typeof enterpriseSectionStatusSchema
>
export type EnterpriseMember = z.infer<typeof enterpriseMemberSchema>
export type EnterpriseRecentRequest = z.infer<
  typeof enterpriseRecentRequestSchema
>
export type EnterpriseUsageDetail = z.infer<typeof enterpriseUsageDetailSchema>
export type EnterpriseUsageResponse = z.infer<typeof enterpriseUsageSchema>
