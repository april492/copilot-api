import { expandContextTierModels } from "~/lib/model-context-tiers"
import { copilotRequest } from "~/services/copilot-provider/create-provider"

export const getModels = async () => {
  const response = await copilotRequest({
    path: "/models",
    method: "GET",
  })

  return expandContextTierModels((await response.json()) as ModelsResponse)
}

export interface ModelsResponse {
  data: Array<Model>
  object: string
}

export interface ModelLimits {
  max_context_window_tokens?: number
  max_output_tokens?: number
  max_prompt_tokens?: number
  max_inputs?: number
}

interface ModelTokenPrice {
  max_prompt_tokens?: number
}

interface ModelBilling {
  token_prices?: {
    default?: ModelTokenPrice
    long_context?: ModelTokenPrice
  }
}

export interface ModelTokenLimits {
  contextWindowTokens?: number
  maxOutputTokens?: number
  maxPromptTokens?: number
}

export function resolveModelTokenLimits(model: {
  capabilities?: { limits?: ModelLimits }
}): ModelTokenLimits {
  const limits = model.capabilities?.limits

  return {
    ...(typeof limits?.max_context_window_tokens === "number" && {
      contextWindowTokens: limits.max_context_window_tokens,
    }),
    ...(typeof limits?.max_output_tokens === "number" && {
      maxOutputTokens: limits.max_output_tokens,
    }),
    ...(typeof limits?.max_prompt_tokens === "number" && {
      maxPromptTokens: limits.max_prompt_tokens,
    }),
  }
}

interface ModelSupports {
  max_thinking_budget?: number
  min_thinking_budget?: number
  tool_calls?: boolean
  parallel_tool_calls?: boolean
  dimensions?: boolean
  streaming?: boolean
  structured_outputs?: boolean
  vision?: boolean
  reasoning_effort?: Array<string>
}

interface ModelCapabilities {
  family: string
  limits: ModelLimits
  object: string
  supports: ModelSupports
  tokenizer: string
  type: string
}

export interface Model {
  billing?: ModelBilling
  capabilities: ModelCapabilities
  id: string
  model_picker_enabled: boolean
  name: string
  object: string
  preview: boolean
  vendor: string
  version: string
  policy?: {
    state: string
    terms: string
  }
  supported_endpoints?: Array<string>
}
