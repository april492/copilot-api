<script setup lang="ts">
import { useQuery, useQueryClient } from "@tanstack/vue-query"
import { computed, ref } from "vue"
import { useI18n } from "vue-i18n"
import { useRoute, useRouter } from "vue-router"

import { fetchAccounts } from "@/api/accounts"
import {
  fetchAdminModels,
  fetchModelConfig,
  saveModelVisibility,
} from "@/api/models"
import { fetchAdminSettings, updateAdminSettings } from "@/api/settings"
import { adminQueryKeys } from "@/query/keys"
import { useNoticeStore } from "@/stores/notices"
import { getErrorMessage } from "@/utils/errors"
import { formatNumber } from "@/utils/format"

type VisibilityFilter = "hidden" | "visible"
type ProviderKey = "claude" | "google" | "grok" | "openai" | "other"

interface ModelRow {
  contextWindowTokens: number | null
  features: Array<string>
  hidden: boolean
  id: string
  maxOutputTokens: number | null
  maxPromptTokens: number | null
  supportedEfforts: Array<string>
}

const MODELS_COLLAPSED_STORAGE_KEY = "copilot-admin-models-collapsed"

const { locale, t } = useI18n()
const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const noticeStore = useNoticeStore()

const modelsQuery = useQuery({
  queryKey: adminQueryKeys.models,
  queryFn: fetchAdminModels,
})
const configQuery = useQuery({
  queryKey: adminQueryKeys.modelConfig,
  queryFn: fetchModelConfig,
})
const settingsQuery = useQuery({
  queryKey: adminQueryKeys.settings,
  queryFn: fetchAdminSettings,
})
const accountsQuery = useQuery({
  queryKey: adminQueryKeys.accounts,
  queryFn: fetchAccounts,
})

const busyKey = ref("")
const modelManageMode = ref(false)
const collapsedProviders = ref(loadCollapsedProviders())

const visibilityFilter = computed<VisibilityFilter>({
  get() {
    return route.query.visibility === "hidden" ? "hidden" : "visible"
  },
  set(value) {
    void router.replace({
      query: {
        ...route.query,
        visibility: value === "hidden" ? "hidden" : undefined,
      },
    })
  },
})

const modelRows = computed<Array<ModelRow>>(() => {
  const models = modelsQuery.data.value?.data ?? []
  const config = configQuery.data.value

  return models.map((model) => {
    const metadata = config?.modelCardMetadata[model.id]

    return {
      contextWindowTokens: metadata?.contextWindowTokens ?? null,
      features: metadata?.features ?? [],
      hidden: config?.hiddenModels.includes(model.id) ?? false,
      id: model.id,
      maxOutputTokens: metadata?.maxOutputTokens ?? null,
      maxPromptTokens: metadata?.maxPromptTokens ?? null,
      supportedEfforts:
        config?.modelSupportedReasoningEfforts[model.id] ?? [],
    }
  })
})

const filteredModels = computed(() =>
  modelRows.value.filter((model) =>
    visibilityFilter.value === "hidden" ? model.hidden : !model.hidden,
  ),
)

const providerGroups = computed(() => {
  const grouped = new Map<ProviderKey, Array<ModelRow>>([
    ["claude", []],
    ["google", []],
    ["openai", []],
    ["grok", []],
    ["other", []],
  ])

  for (const row of filteredModels.value) {
    grouped.get(getProviderKey(row.id))?.push(row)
  }

  const providerOrder: Array<ProviderKey> = [
    "claude",
    "google",
    "openai",
    "grok",
    "other",
  ]

  return providerOrder
    .map((providerKey) => {
      const rows = grouped.get(providerKey) ?? []
      if (rows.length === 0) {
        return null
      }

      const sortedRows = [...rows].sort(compareModelRows)
      return {
        collapsed: collapsedProviders.value.has(providerKey),
        countLabel: formatProviderCountLabel(sortedRows.length),
        models: sortedRows,
        providerKey,
        title: getProviderLabel(providerKey),
      }
    })
    .filter((group): group is NonNullable<typeof group> => group !== null)
})

const hasConfiguredAccounts = computed(
  () => (accountsQuery.data.value?.accounts.length ?? 0) > 0,
)

function getModelText(
  key:
    | "copyNameFailed"
    | "copyNameHint"
    | "copyNameSuccess"
    | "collapse"
    | "expand"
    | "featureEmbeddings"
    | "featureNone"
    | "featureTools"
    | "featureVision"
    | "failedSaveVisibility"
    | "hide"
    | "hidden"
    | "na"
    | "reasoningClientControlled"
    | "reasoningLevels"
    | "status"
    | "show",
): string {
  const messages =
    locale.value === "zh" ?
      {
        copyNameFailed: "复制模型名失败",
        copyNameHint: "点击复制完整模型名",
        copyNameSuccess: "已复制完整模型名",
        collapse: "收起",
        expand: "展开",
        featureEmbeddings: "向量嵌入",
        featureNone: "无",
        featureTools: "工具",
        featureVision: "视觉",
        failedSaveVisibility: "更新模型显隐失败",
        hide: "隐藏",
        hidden: "已隐藏",
        na: "无",
        reasoningClientControlled: "平台不会覆盖客户端设置，Claude Code 选择的推理档位以请求参数为准。",
        reasoningLevels: "支持的推理档位",
        status: "状态",
        show: "显示",
      }
    : {
        copyNameFailed: "Failed to copy model name.",
        copyNameHint: "Click to copy the full model name",
        copyNameSuccess: "Copied full model name",
        collapse: "Collapse",
        expand: "Expand",
        featureEmbeddings: "embeddings",
        featureNone: "None",
        featureTools: "tools",
        featureVision: "vision",
        failedSaveVisibility: "Failed to update model visibility.",
        hide: "Hide",
        hidden: "Hidden",
        na: "N/A",
        reasoningClientControlled: "The portal does not override the client. Claude Code reasoning settings are read from each request.",
        reasoningLevels: "Supported reasoning levels",
        status: "Status",
        show: "Show",
      }

  return messages[key]
}

async function refreshAll(): Promise<void> {
  await queryClient.invalidateQueries({
    queryKey: ["admin"],
  })
}

async function toggleHiddenModel(modelId: string, currentlyHidden: boolean): Promise<void> {
  busyKey.value = `visibility:${modelId}`

  try {
    await saveModelVisibility(modelId, !currentlyHidden)
    noticeStore.success(t("models.saveSuccess"))
    await refreshAll()
  } catch (error) {
    noticeStore.error(
      getErrorMessage(error, getModelText("failedSaveVisibility")),
    )
  } finally {
    busyKey.value = ""
  }
}

async function updateDisableHiddenModels(enabled: boolean): Promise<void> {
  busyKey.value = "disable-hidden"

  try {
    await updateAdminSettings({
      disableHiddenModels: enabled,
    })
    noticeStore.success(t("models.saveSuccess"))
    await refreshAll()
  } catch (error) {
    noticeStore.error(getErrorMessage(error, t("models.saveFailed")))
  } finally {
    busyKey.value = ""
  }
}

function toggleVisibilityFilter(): void {
  visibilityFilter.value =
    visibilityFilter.value === "hidden" ? "visible" : "hidden"
}

function toggleProviderCollapse(providerKey: ProviderKey): void {
  const next = new Set(collapsedProviders.value)

  if (next.has(providerKey)) {
    next.delete(providerKey)
  } else {
    next.add(providerKey)
  }

  collapsedProviders.value = next
  persistCollapsedProviders(next)
}

async function copyModelName(modelId: string): Promise<void> {
  try {
    await copyTextToClipboard(modelId)
    noticeStore.success(getModelText("copyNameSuccess"))
  } catch (error) {
    noticeStore.error(getErrorMessage(error, getModelText("copyNameFailed")))
  }
}

function loadCollapsedProviders(): Set<ProviderKey> {
  if (typeof window === "undefined") {
    return new Set()
  }

  try {
    const rawValue = window.localStorage.getItem(MODELS_COLLAPSED_STORAGE_KEY)
    if (!rawValue) {
      return new Set()
    }

    const parsed = JSON.parse(rawValue)
    if (!Array.isArray(parsed)) {
      return new Set()
    }

    return new Set(
      parsed.filter(
        (value): value is ProviderKey =>
          value === "claude"
          || value === "google"
          || value === "grok"
          || value === "openai"
          || value === "other",
      ),
    )
  } catch {
    return new Set()
  }
}

function persistCollapsedProviders(value: Set<ProviderKey>): void {
  if (typeof window === "undefined") {
    return
  }

  window.localStorage.setItem(
    MODELS_COLLAPSED_STORAGE_KEY,
    JSON.stringify(Array.from(value)),
  )
}

function getProviderKey(modelId: string): ProviderKey {
  const normalized = modelId.trim().toLowerCase()

  if (
    normalized.startsWith("gpt-")
    || normalized.startsWith("o1")
    || normalized.startsWith("o3")
    || normalized.startsWith("o4")
    || normalized.startsWith("text-embedding-")
  ) {
    return "openai"
  }

  if (normalized.startsWith("claude-")) {
    return "claude"
  }

  if (normalized.startsWith("gemini-")) {
    return "google"
  }

  if (normalized.startsWith("grok-")) {
    return "grok"
  }

  return "other"
}

function getProviderLabel(providerKey: ProviderKey): string {
  if (providerKey === "openai") {
    return "OpenAI"
  }

  if (providerKey === "claude") {
    return "Claude"
  }

  if (providerKey === "google") {
    return "Google"
  }

  if (providerKey === "grok") {
    return "Grok"
  }

  return locale.value === "zh" ? "其他" : "Other"
}

function formatProviderCountLabel(count: number): string {
  if (locale.value === "zh") {
    return `共 ${formatNumber(count)}`
  }

  return `${formatNumber(count)} models`
}

function formatContextWindow(value: number | null): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return getModelText("na")
  }

  if (value >= 1_000_000) {
    const scaled = value / 1_000_000
    const formatted = scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)
    return `${formatted.endsWith(".0") ? formatted.slice(0, -2) : formatted}M`
  }

  if (value >= 1_000) {
    const scaled = value / 1_000
    const formatted = scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)
    return `${formatted.endsWith(".0") ? formatted.slice(0, -2) : formatted}K`
  }

  return formatNumber(value)
}

function formatModelTokenLimits(row: ModelRow): string {
  const limits = [
    [t("models.inputLimit"), row.maxPromptTokens],
    [t("models.outputLimit"), row.maxOutputTokens],
    [t("models.totalContext"), row.contextWindowTokens],
  ]
    .filter((entry): entry is [string, number] =>
      typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0,
    )
    .map(([label, value]) => `${label} ${formatContextWindow(value)}`)

  return limits.length > 0 ? limits.join(" · ") : getModelText("na")
}

function toFeatureKey(feature: string): "embeddings" | "tools" | "vision" | null {
  const normalized = feature.trim().toLowerCase()

  if (normalized === "tool calls" || normalized === "parallel tool calls") {
    return "tools"
  }

  if (normalized === "vision") {
    return "vision"
  }

  if (normalized === "embeddings") {
    return "embeddings"
  }

  return null
}

function formatModelFeatures(features: Array<string>): string {
  const resolved = new Set(
    features
      .map((feature) => toFeatureKey(feature))
      .filter((feature): feature is NonNullable<typeof feature> => feature !== null),
  )

  const simplified = [
    ...(resolved.has("tools") ? [getModelText("featureTools")] : []),
    ...(resolved.has("vision") ? [getModelText("featureVision")] : []),
    ...(resolved.has("embeddings") ?
        [getModelText("featureEmbeddings")]
      : []),
  ]

  if (simplified.length === 0) {
    return getModelText("featureNone")
  }

  return simplified.join(locale.value === "zh" ? "、" : ", ")
}

function compareModelRows(left: ModelRow, right: ModelRow): number {
  return right.id.localeCompare(left.id, undefined, {
    numeric: true,
    sensitivity: "base",
  })
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Fall back to execCommand when clipboard access is blocked.
    }
  }

  const textarea = document.createElement("textarea")
  const previousActiveElement =
    document.activeElement instanceof HTMLElement ?
      document.activeElement
    : null

  textarea.value = text
  textarea.setAttribute("readonly", "")
  textarea.setAttribute("aria-hidden", "true")
  textarea.style.position = "fixed"
  textarea.style.top = "-1000px"
  textarea.style.left = "-1000px"

  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  textarea.setSelectionRange(0, textarea.value.length)

  let copied = false

  try {
    copied = document.execCommand("copy")
  } finally {
    document.body.removeChild(textarea)
    previousActiveElement?.focus()
  }

  if (!copied) {
    throw new Error("copy failed")
  }
}
</script>

<template>
  <div id="tab-models" class="tab-content active">
    <div class="card">
      <div class="card-header models-card-header">
        <span class="card-title">{{ t("models.availableModels") }}</span>
        <div class="models-header-actions">
          <label
            class="models-header-policy-toggle"
            :hidden="visibilityFilter !== 'hidden'"
          >
            <span class="models-header-policy-copy">
              <span class="models-header-policy-title">
                {{ t("models.disableHiddenModels") }}
              </span>
            </span>
            <span class="settings-switch">
              <input
                type="checkbox"
                :checked="settingsQuery.data.value?.disableHiddenModels ?? false"
                :disabled="busyKey === 'disable-hidden'"
                @change="updateDisableHiddenModels(($event.target as HTMLInputElement).checked)"
              >
              <span class="settings-switch-slider" />
            </span>
          </label>

          <button
            type="button"
            class="btn btn-sm models-action-btn model-visibility-toggle"
            @click="toggleVisibilityFilter"
          >
            <span class="models-action-icon">
              <svg
                v-if="visibilityFilter === 'hidden'"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="currentColor"
              >
                <path d="M8 3c1.2 0 2.3.25 3.28.7l-1.09 1.1A6.4 6.4 0 0 0 8 4.3c-2.9 0-4.78 1.74-5.9 3.7a.8.8 0 0 0 0 .78c.45.8 1.05 1.57 1.84 2.22l1.07-1.07a2.94 2.94 0 0 1-.2-1.05A3.2 3.2 0 0 1 5.2 7.3L1.57 3.66A.75.75 0 1 1 2.63 2.6l11.8 11.8a.75.75 0 1 1-1.06 1.06l-1.48-1.48A7.3 7.3 0 0 1 8 13C4.5 13 2.3 10.8 1.2 8.8a1.6 1.6 0 0 1 0-1.6C2.3 5.2 4.5 3 8 3Zm0 2.8a2.2 2.2 0 0 0-1.52 3.79l3.11-3.11A2.2 2.2 0 0 0 8 5.8Zm2.4 2.4-3.1 3.1c.22.06.46.1.7.1a2.2 2.2 0 0 0 2.2-2.2c0-.24-.03-.47-.1-.7Z" />
              </svg>
              <svg
                v-else
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="currentColor"
              >
                <path d="M8 3C4.5 3 2.3 5.2 1.2 7.2a1.6 1.6 0 0 0 0 1.6C2.3 10.8 4.5 13 8 13s5.7-2.2 6.8-4.2a1.6 1.6 0 0 0 0-1.6C13.7 5.2 11.5 3 8 3Zm0 8.7A3.7 3.7 0 1 1 8 4.3a3.7 3.7 0 0 1 0 7.4Zm0-5.9a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z" />
              </svg>
            </span>
            <span>
              {{ visibilityFilter === "hidden" ? t("models.filterHidden") : t("models.filterVisible") }}
            </span>
          </button>

          <button
            type="button"
            class="btn btn-sm models-action-btn"
            :class="{ 'btn-primary': modelManageMode }"
            @click="modelManageMode = !modelManageMode"
          >
            <span class="models-action-icon">
              <svg
                v-if="modelManageMode"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="currentColor"
              >
                <path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-6.5 6.5a.75.75 0 0 1-1.06 0l-3-3a.75.75 0 1 1 1.06-1.06L6.75 10.19l5.97-5.97a.75.75 0 0 1 1.06 0Z" />
              </svg>
              <svg
                v-else
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="currentColor"
              >
                <path d="M3 2.75A.75.75 0 0 1 3.75 2h8.5a.75.75 0 0 1 0 1.5h-8.5A.75.75 0 0 1 3 2.75Zm-2 5A.75.75 0 0 1 1.75 7h12.5a.75.75 0 0 1 0 1.5H1.75A.75.75 0 0 1 1 7.75Zm2 5A.75.75 0 0 1 3.75 12h8.5a.75.75 0 0 1 0 1.5h-8.5A.75.75 0 0 1 3 12.75Z" />
              </svg>
            </span>
            <span>{{ modelManageMode ? t("models.manageDone") : t("models.manage") }}</span>
          </button>

          <button
            type="button"
            class="btn btn-sm models-action-btn refresh-btn"
            @click="refreshAll"
          >
            <span class="models-action-icon">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                <path d="M1.705 8.005a.75.75 0 0 1 .834.656 5.5 5.5 0 0 0 9.592 2.97l-1.204-1.204a.25.25 0 0 1 .177-.427h3.646a.25.25 0 0 1 .25.25v3.646a.25.25 0 0 1-.427.177l-1.38-1.38A7.002 7.002 0 0 1 1.05 8.84a.75.75 0 0 1 .656-.834ZM8 2.5a5.487 5.5 0 0 0-4.131 1.869l1.204 1.204A.25.25 0 0 1 4.896 6H1.25A.25.25 0 0 1 1 5.75V2.104a.25.25 0 0 1 .427-.177l1.38 1.38A7.002 7.002 0 0 1 14.95 7.16a.75.75 0 0 1-1.49.178A5.5 5.5 0 0 0 8 2.5Z" />
              </svg>
            </span>
            <span>{{ t("common.refresh") }}</span>
          </button>
        </div>
      </div>

      <div
        v-if="
          accountsQuery.isLoading.value ||
            (hasConfiguredAccounts &&
              (modelsQuery.isLoading.value || configQuery.isLoading.value))
        "
        class="empty-state"
      >
        {{ t("models.loadingModels") }}
      </div>
      <div v-else-if="!hasConfiguredAccounts" class="empty-state">
        {{ t("models.noModels") }}
      </div>
      <div v-else-if="modelsQuery.isError.value || configQuery.isError.value" class="empty-state">
        {{ t("models.saveFailed") }}
      </div>
      <div v-else-if="providerGroups.length === 0" class="empty-state">
        {{ visibilityFilter === "hidden" ? t("models.noHiddenModels") : t("models.noVisibleModels") }}
      </div>
      <div v-else class="model-groups">
        <section
          v-for="group in providerGroups"
          :key="group.providerKey"
          class="provider-group"
          :class="`provider-${group.providerKey}`"
        >
          <div class="provider-group-header">
            <div class="provider-group-title-wrap">
              <span class="provider-group-title">{{ group.title }}</span>
              <span class="provider-group-count">{{ group.countLabel }}</span>
            </div>
            <div class="provider-group-stats">
              <button
                type="button"
                class="provider-toggle-btn"
                @click="toggleProviderCollapse(group.providerKey)"
              >
                {{ group.collapsed ? getModelText("expand") : getModelText("collapse") }}
              </button>
            </div>
          </div>

          <div class="models-table-wrap" :class="{ 'provider-models-collapsed': group.collapsed }">
            <table class="models-table">
              <thead>
                <tr>
                  <th>{{ t("models.model") }}</th>
                  <th>{{ t("models.features") }}</th>
                  <th>{{ t("models.tokenLimits") }}</th>
                  <th :title="getModelText('reasoningClientControlled')">
                    {{ getModelText("reasoningLevels") }}
                  </th>
                  <th>{{ getModelText("status") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in group.models"
                  :key="row.id"
                  :class="{ 'hidden-model': row.hidden }"
                >
                  <td>
                    <button
                      type="button"
                      class="model-name"
                      :title="`${row.id} - ${getModelText('copyNameHint')}`"
                      @click="copyModelName(row.id)"
                    >
                      {{ row.id }}
                    </button>
                  </td>
                  <td>{{ formatModelFeatures(row.features) }}</td>
                  <td>{{ formatModelTokenLimits(row) }}</td>
                  <td>
                    <div
                      v-if="row.supportedEfforts.length > 0"
                      class="reasoning-levels"
                      :title="getModelText('reasoningClientControlled')"
                    >
                      <span
                        v-for="effort in row.supportedEfforts"
                        :key="effort"
                        class="reasoning-level"
                      >
                        {{ effort }}
                      </span>
                    </div>
                    <span v-else class="text-muted">{{ getModelText("na") }}</span>
                  </td>
                  <td>
                    <span v-if="!modelManageMode" class="model-status" :class="{ hidden: row.hidden }">
                      {{ row.hidden ? getModelText("hidden") : getModelText("show") }}
                    </span>
                    <button
                      v-else
                      type="button"
                      class="btn btn-sm"
                      :disabled="busyKey === `visibility:${row.id}`"
                      @click="toggleHiddenModel(row.id, row.hidden)"
                    >
                      {{ row.hidden ? getModelText("show") : getModelText("hide") }}
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
