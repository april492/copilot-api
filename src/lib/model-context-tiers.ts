import type { Model, ModelsResponse } from "~/services/copilot/get-models"

const LONG_CONTEXT_SUFFIX = "-1m"

const FALLBACK_CONTEXT_TIERS: Partial<
  Record<string, { defaultPromptTokens: number; longPromptTokens: number }>
> = {
  "claude-opus-5": {
    defaultPromptTokens: 200_000,
    longPromptTokens: 936_000,
  },
}

const upstreamModelByAlias = new Map(
  Object.keys(FALLBACK_CONTEXT_TIERS).map((modelId) => [
    `${modelId}${LONG_CONTEXT_SUFFIX}`,
    modelId,
  ]),
)

export function expandContextTierModels(
  response: ModelsResponse,
): ModelsResponse {
  return {
    ...response,
    data: response.data.flatMap((model) => {
      const tier = resolveContextTier(model)
      if (!tier) {
        return [model]
      }

      const alias = `${model.id}${LONG_CONTEXT_SUFFIX}`
      upstreamModelByAlias.set(alias, model.id)

      const defaultModel = withTokenLimits(
        model,
        tier.defaultPromptTokens,
        tier.defaultPromptTokens + tier.maxOutputTokens,
      )
      const longContextModel = withTokenLimits(
        {
          ...model,
          id: alias,
          name: `${model.name} (1M)`,
        },
        tier.longPromptTokens,
        Math.max(
          model.capabilities.limits.max_context_window_tokens ?? 0,
          tier.longPromptTokens + tier.maxOutputTokens,
        ),
      )

      return [defaultModel, longContextModel]
    }),
  }
}

export function resolveUpstreamModelId(modelId: string): string {
  return upstreamModelByAlias.get(modelId) ?? modelId
}

function resolveContextTier(model: Model):
  | {
      defaultPromptTokens: number
      longPromptTokens: number
      maxOutputTokens: number
    }
  | undefined {
  const capabilities = (model as { capabilities?: Model["capabilities"] })
    .capabilities
  if (!capabilities?.limits) {
    return undefined
  }

  const prices = model.billing?.token_prices
  const defaultPromptTokens =
    prices?.default?.max_prompt_tokens
    ?? FALLBACK_CONTEXT_TIERS[model.id]?.defaultPromptTokens
  const longPromptTokens =
    prices?.long_context?.max_prompt_tokens
    ?? FALLBACK_CONTEXT_TIERS[model.id]?.longPromptTokens
  const maxOutputTokens = capabilities.limits.max_output_tokens

  if (
    typeof defaultPromptTokens !== "number"
    || typeof longPromptTokens !== "number"
    || typeof maxOutputTokens !== "number"
  ) {
    return undefined
  }

  return { defaultPromptTokens, longPromptTokens, maxOutputTokens }
}

function withTokenLimits(
  model: Model,
  maxPromptTokens: number,
  maxContextWindowTokens: number,
): Model {
  return {
    ...model,
    capabilities: {
      ...model.capabilities,
      limits: {
        ...model.capabilities.limits,
        max_context_window_tokens: maxContextWindowTokens,
        max_prompt_tokens: maxPromptTokens,
      },
    },
  }
}
