import { z } from "zod"

import { accountTypeSchema } from "./common"

export const creditLimitSourceSchema = z.enum([
  "account",
  "enterprise",
  "none",
  "unknown",
])

export const creditBudgetSchema = z.object({
  amountUsd: z.number(),
  credits: z.number(),
  consumedCredits: z.number(),
  preventFurtherUsage: z.boolean(),
})

export const creditPoolSchema = z.object({
  slug: z.string(),
  name: z.string(),
  resetDate: z.string(),
  seatCount: z.number(),
  includedEntitlement: z.number().nullable(),
  includedUsed: z.number(),
  includedRemaining: z.number().nullable(),
  additionalUsed: z.number(),
  budget: creditBudgetSchema.nullable().optional(),
  additionalRemaining: z.number().nullable(),
  available: z.number().nullable(),
  accountIds: z.array(z.string()),
  stale: z.boolean(),
})

export const creditAccountSchema = z.object({
  id: z.string(),
  login: z.string(),
  accountType: accountTypeSchema,
  isActive: z.boolean(),
  status: z.enum(["ok", "error"]),
  plan: z.string().nullable(),
  resetDate: z.string().nullable(),
  used: z.number(),
  accountLimit: z
    .object({ entitlement: z.number(), remaining: z.number() })
    .nullable(),
  overagePermitted: z.boolean(),
  enterpriseStatus: z.enum([
    "ok",
    "permission_required",
    "unavailable",
    "not_applicable",
    "none",
  ]),
  poolSlugs: z.array(z.string()),
  available: z.number().nullable(),
  limitedBy: creditLimitSourceSchema,
})

export const creditOverviewSchema = z.object({
  resetDate: z.string().nullable(),
  accounts: z.array(creditAccountSchema),
  pools: z.array(creditPoolSchema),
  total: z.object({
    used: z.number(),
    available: z.number().nullable(),
    includedAvailable: z.number().nullable(),
    limitedBy: creditLimitSourceSchema,
    hasErrors: z.boolean(),
  }),
})

export type CreditLimitSource = z.infer<typeof creditLimitSourceSchema>
export type CreditPool = z.infer<typeof creditPoolSchema>
export type CreditAccount = z.infer<typeof creditAccountSchema>
export type CreditOverview = z.infer<typeof creditOverviewSchema>
