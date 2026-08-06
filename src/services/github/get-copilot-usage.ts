import {
  GITHUB_API_BASE_URL,
  githubCopilotInternalHeaders,
} from "~/lib/api-config"
import { HTTPError } from "~/lib/error"
import { runtimeContext } from "~/lib/runtime-context"
import { state } from "~/lib/state"

interface GetCopilotUsageOptions {
  githubTokenOverride?: string
}

export const getCopilotUsage = async (
  options?: GetCopilotUsageOptions,
): Promise<CopilotUsageResponse> => {
  const githubToken =
    options?.githubTokenOverride
    ?? runtimeContext.getStore()?.githubToken
    ?? state.githubToken
  if (!githubToken) {
    throw new Error("No GitHub token available for Copilot usage request")
  }

  const response = await fetch(`${GITHUB_API_BASE_URL}/copilot_internal/user`, {
    headers: githubCopilotInternalHeaders(githubToken),
  })

  if (!response.ok) {
    throw new HTTPError("Failed to get Copilot usage", response)
  }

  return (await response.json()) as CopilotUsageResponse
}

export interface QuotaDetail {
  credits_used?: number
  entitlement: number
  has_quota?: boolean
  overage_count: number
  overage_permitted: boolean
  percent_remaining: number
  quota_id: string
  quota_remaining: number
  remaining: number
  token_based_billing?: boolean
  unlimited: boolean
}

interface QuotaSnapshots {
  chat: QuotaDetail
  completions: QuotaDetail
  premium_interactions: QuotaDetail
}

export interface CopilotUsageResponse {
  access_type_sku: string
  analytics_tracking_id: string
  assigned_date: string
  can_signup_for_limited: boolean
  chat_enabled: boolean
  copilot_plan: string
  organization_login_list: Array<unknown>
  organization_list: Array<unknown>
  quota_reset_date: string
  quota_snapshots: QuotaSnapshots
  token_based_billing?: boolean
}
