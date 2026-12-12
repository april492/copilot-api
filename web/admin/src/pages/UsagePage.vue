<script setup lang="ts">
import type {
  CreditAccount,
  CreditLimitSource,
  CreditPool,
  UsageLogEntry,
} from "@copilot-api/admin-contracts"

import { useQuery, useQueryClient } from "@tanstack/vue-query"
import { computed, nextTick, ref, watch } from "vue"
import { useI18n } from "vue-i18n"
import { useRoute, useRouter } from "vue-router"

import { fetchAdminSettings, updateAdminSettings } from "@/api/settings"
import EnterpriseUsagePanel from "@/components/EnterpriseUsagePanel.vue"
import { fetchCreditOverview, fetchUsageLogs } from "@/api/usage"
import { adminQueryKeys } from "@/query/keys"
import { useNoticeStore } from "@/stores/notices"
import { getErrorMessage } from "@/utils/errors"
import { formatCreditAmount, formatNumber } from "@/utils/format"

const USAGE_PAGE_SIZE_OPTIONS = [13, 20, 50, 100] as const
const DAY_MS = 86_400_000

type UsagePageSize = (typeof USAGE_PAGE_SIZE_OPTIONS)[number]

const USAGE_MESSAGES = {
  en: {
    creditsTitle: "AI Credits this month",
    creditsAvailable: "Available",
    creditsUncapped: "Uncapped",
    creditsUnknown: "Unknown",
    creditsUsedByMe: "Account usage snapshot",
    creditsIncludedLeft: "Included (free) left",
    creditsResets: "Resets {date} · {days} days left",
    creditsLoading: "Loading AI Credits from GitHub billing…",
    creditsFailed: "Failed to load AI Credits.",
    creditsPartial: "Some accounts could not be read; totals exclude them.",
    limitAccount:
      "Limited by an account budget — the account runs out before the enterprise does.",
    limitEnterprise:
      "Limited by the enterprise: accounts have no personal budget, so the shared included credits plus the enterprise paid-usage budget apply.",
    limitNone:
      "No blocking budget. After included credits are used, extra usage is billed at ${price} per credit.",
    limitUnknown:
      "Enterprise billing is not readable. Configure GITHUB_ENTERPRISE_BILLING_TOKENS with a manage_billing:enterprise token.",
    limitUnavailable:
      "GitHub enterprise billing is temporarily unavailable (timeout or server error). It is retried automatically; refresh in a moment.",
    poolStale: "GitHub is failing right now; showing the last successful billing data.",
    legendIncludedUsed: "Included used",
    legendIncludedLeft: "Included left",
    legendPaidUsed: "Paid used",
    legendPaidLeft: "Budget left",
    accountsTitle: "Accounts",
    colAccount: "Account",
    colPlan: "Plan",
    colUsed: "Used this month",
    colAccountBudget: "Account budget",
    colEnterprise: "Enterprise pool",
    colAvailable: "Available",
    colLimitedBy: "Limited by",
    active: "Active",
    noBudget: "Not set",
    noOverage: "Paid usage off",
    readFailed: "Read failed",
    enterpriseNone: "None",
    enterpriseDenied: "No billing access",
    enterpriseUnavailable: "Temporarily unavailable",
    sourceAccount: "Account budget",
    sourceEnterprise: "Enterprise",
    sourceNone: "Uncapped",
    sourceUnknown: "Unknown",
    poolIncluded: "Included credits consumed",
    poolIncludedNote: "GitHub billing reports included credits consumed. The current total allowance is not exposed by this API.",
    poolPaid: "Paid usage budget",
    poolBudgetBlocks: "Blocks usage when reached",
    poolBudgetAlerts: "Alert only, usage continues",
    poolBudgetMissing: "No enterprise budget — paid usage is uncapped",
    poolBudgetUnreadable: "Budget not readable",
    poolShared: "Shared by every seat in the enterprise. Org, cost center and user budgets are not included.",
    poolBilling: "Open GitHub billing",
    logsTitle: "Gateway request logs",
    countMode: "Count mode",
    countModeConversation: "Per conversation",
    countModeRequest: "Per request",
    failedSaveCountMode: "Failed to save count mode.",
    failedSaveTestInterval: "Failed to save test interval.",
    logAccount: "Account",
    logEmpty: "No usage logs yet. Send a request through this proxy to see it here.",
    logEndpoint: "Endpoint",
    logEndpointAll: "All endpoints",
    logLastSeen: "Last seen",
    logModel: "Model",
    logReasoning: "Sent upstream effort",
    logPageNext: "Next",
    logPagePrev: "Prev",
    logPageSize: "Rows",
    logCredits: "Account usage snapshot",
    logCreditDelta: "Request credits",
    logRequestedEffort: "Client effort",
    logTokens: "Uncached input / output",
    logCache: "Cache read / write",
    logCacheRate: "Cache hit rate",
    logsNote: "Only attempts through this gateway. Credits come from upstream billing metadata; missing values and old records are unknown. Enterprise records may overlap, so do not add the two lists. Sent effort records the request parameter; GitHub does not echo the model’s internal effort.",
    logRequestCount: "Requests",
    logResponseType: "Response",
    logResponseTypeNonStreaming: "Non-streaming",
    logResponseTypeStreaming: "Streaming",
    logTime: "Time",
    reasoningNotSpecified: "Upstream default (not specified)",
    clientEffortNotSpecified: "Not specified",
    reasoningTokenBudget: "{tokens} token budget",
    testDisabled: "Off",
    testInterval: "Health probe (min)",
    testIntervalHint:
      "How often the public /usage endpoint pings a model to check availability. Double-click to edit.",
    unknown: "Unknown",
    validationTestInterval:
      "The interval must be a positive integer, or left empty.",
  },
  zh: {
    creditsTitle: "本月 AI Credits",
    creditsAvailable: "当前可用",
    creditsUncapped: "不封顶",
    creditsUnknown: "未知",
    creditsUsedByMe: "账号用量快照",
    creditsIncludedLeft: "免费额度剩余",
    creditsResets: "{date} 重置 · 还剩 {days} 天",
    creditsLoading: "正在从 GitHub 账单读取 AI Credits…",
    creditsFailed: "AI Credits 读取失败。",
    creditsPartial: "部分账号读取失败，合计中未包含这些账号。",
    limitAccount: "受账号预算约束：账号预算会先于企业额度用完。",
    limitEnterprise:
      "受企业额度约束：账号没有单独预算，按企业共享的包含额度 + 企业超额预算计算。",
    limitNone:
      "没有会阻止使用的预算。包含额度用完后，超出部分按 ${price}/credit 计费。",
    limitUnknown:
      "无法读取企业账单。请配置 GITHUB_ENTERPRISE_BILLING_TOKENS（需要 manage_billing:enterprise 权限的令牌）。",
    limitUnavailable:
      "GitHub 企业账单接口暂时不可用（超时或服务端错误），系统会自动重试，请稍后刷新。",
    poolStale: "GitHub 接口暂时失败，当前显示的是上一次成功读取的账单数据。",
    legendIncludedUsed: "包含额度已用",
    legendIncludedLeft: "包含额度剩余",
    legendPaidUsed: "超额已用",
    legendPaidLeft: "超额预算剩余",
    accountsTitle: "账号",
    colAccount: "账号",
    colPlan: "计划",
    colUsed: "本月已用",
    colAccountBudget: "账号预算",
    colEnterprise: "企业额度池",
    colAvailable: "可用",
    colLimitedBy: "约束来源",
    active: "当前",
    noBudget: "未设置",
    noOverage: "禁止超额",
    readFailed: "读取失败",
    enterpriseNone: "无",
    enterpriseDenied: "无账单权限",
    enterpriseUnavailable: "暂时无法读取",
    sourceAccount: "账号预算",
    sourceEnterprise: "企业额度",
    sourceNone: "不封顶",
    sourceUnknown: "未知",
    poolIncluded: "包含额度已用",
    poolIncludedNote: "GitHub 账单返回包含额度已用量；此接口未提供当前总额度，不按席位估算。",
    poolPaid: "超额预算",
    poolBudgetBlocks: "达到后阻止使用",
    poolBudgetAlerts: "仅提醒，不阻止",
    poolBudgetMissing: "企业未设置预算，超额使用不封顶",
    poolBudgetUnreadable: "无法读取预算",
    poolShared: "由企业内所有席位共享。未计入组织、成本中心和单用户预算。",
    poolBilling: "打开 GitHub 账单",
    logsTitle: "本网关请求日志",
    countMode: "统计模式",
    countModeConversation: "按对话",
    countModeRequest: "按请求",
    failedSaveCountMode: "保存统计模式失败",
    failedSaveTestInterval: "保存探测间隔失败",
    logAccount: "账号",
    logEmpty: "暂无使用日志。通过本代理发送请求后会显示在这里。",
    logEndpoint: "端点",
    logEndpointAll: "全部端点",
    logLastSeen: "最后请求时间",
    logModel: "模型",
    logReasoning: "发送上游的 effort",
    logPageNext: "下一页",
    logPagePrev: "上一页",
    logPageSize: "每页",
    logCredits: "账号用量快照",
    logCreditDelta: "本次 Credits",
    logRequestedEffort: "客户端 effort",
    logTokens: "未缓存输入 / 输出",
    logCache: "缓存读取 / 写入",
    logCacheRate: "缓存命中率",
    logsNote: "仅记录经过本网关的调用尝试。Credits 取自上游计费字段，缺失及旧记录显示未知。企业记录可能包含同一次请求，两表不能相加。effort 展示实际发送参数，GitHub 未回传模型内部生效档位。",
    logRequestCount: "请求次数",
    logResponseType: "响应类型",
    logResponseTypeNonStreaming: "非流",
    logResponseTypeStreaming: "流式",
    logTime: "时间",
    reasoningNotSpecified: "上游默认（未指定）",
    clientEffortNotSpecified: "未指定",
    reasoningTokenBudget: "预算 {tokens} Token",
    testDisabled: "关闭",
    testInterval: "健康探测间隔（分钟）",
    testIntervalHint:
      "公开 /usage 接口定期调用模型检测可用性的间隔，双击修改。",
    unknown: "未知",
    validationTestInterval: "探测间隔必须是大于 0 的整数，或留空。",
  },
} as const

type UsageTextKey = keyof typeof USAGE_MESSAGES.en

const { locale, t } = useI18n()
const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const noticeStore = useNoticeStore()

const endpoint = ref(
  typeof route.query.endpoint === "string" ? route.query.endpoint : "",
)
const limit = ref<UsagePageSize>(resolveUsagePageSize(route.query.limit))
const currentCursor = ref<string | null>(null)
const nextCursor = ref<string | null>(null)
const pageIndex = ref(1)
const cursorStack = ref<Array<string | null>>([])
const editingTestInterval = ref(false)
const savingUsageKey = ref("")
const skipTestIntervalSave = ref(false)
const testIntervalDraft = ref("")
const testIntervalInputRef = ref<HTMLInputElement | null>(null)
const usageLogCountMode = ref<"conversation" | "request">("request")

watch([endpoint, limit], () => {
  resetPagination()

  void router.replace({
    query: {
      ...route.query,
      endpoint: endpoint.value || undefined,
      limit: String(limit.value),
      source: undefined,
    },
  })
})

const creditsQuery = useQuery({
  queryKey: adminQueryKeys.credits,
  queryFn: fetchCreditOverview,
  staleTime: 30_000,
})
const settingsQuery = useQuery({
  queryKey: adminQueryKeys.settings,
  queryFn: fetchAdminSettings,
})
const logsQuery = useQuery({
  queryKey: computed(() =>
    adminQueryKeys.usageLogs({
      cursor: currentCursor.value,
      endpoint: endpoint.value,
      limit: limit.value,
      source: "all",
    }),
  ),
  queryFn: () =>
    fetchUsageLogs({
      cursor: currentCursor.value,
      endpoint: endpoint.value,
      limit: limit.value,
      source: "all",
    }),
})

watch(
  () => logsQuery.data.value,
  (payload) => {
    nextCursor.value = payload?.pagination.nextCursor ?? null
  },
)

watch(
  () => settingsQuery.data.value?.usageLogCountMode,
  (value) => {
    usageLogCountMode.value =
      value === "conversation" ? "conversation" : "request"
  },
  {
    immediate: true,
  },
)

watch(
  () => settingsQuery.data.value?.usageTestIntervalMinutes,
  (value) => {
    if (editingTestInterval.value) {
      return
    }

    testIntervalDraft.value =
      typeof value === "number" && Number.isFinite(value) ? String(value) : ""
  },
  {
    immediate: true,
  },
)

const overview = computed(() => creditsQuery.data.value ?? null)
const creditAccounts = computed<Array<CreditAccount>>(
  () => overview.value?.accounts ?? [],
)
const creditPools = computed<Array<CreditPool>>(() => overview.value?.pools ?? [])
const accountLoginById = computed(
  () => new Map(creditAccounts.value.map((account) => [account.id, account.login])),
)
const showAccountColumn = computed(() => creditAccounts.value.length > 1)
const poolNameBySlug = computed(
  () => new Map(creditPools.value.map((pool) => [pool.slug, pool.name])),
)

interface CreditSegment {
  key: string
  className: string
  label: string
  value: number
}

/**
 * One bar for everything that can still be spent: included credits first,
 * then the paid-usage budget. Accounts outside any pool contribute their own
 * account budget.
 */
const heroSegments = computed<Array<CreditSegment>>(() => {
  let includedUsed = 0
  let includedLeft = 0
  let paidUsed = 0
  let paidLeft = 0

  for (const pool of creditPools.value) {
    includedUsed += pool.includedUsed
    includedLeft += pool.includedRemaining ?? 0
    paidUsed += pool.additionalUsed
    paidLeft += pool.additionalRemaining ?? 0
  }
  for (const account of creditAccounts.value) {
    if (account.poolSlugs.length > 0 || !account.accountLimit) continue
    includedLeft += account.accountLimit.remaining
    includedUsed += Math.max(
      0,
      account.accountLimit.entitlement - account.accountLimit.remaining,
    )
  }

  return [
    {
      key: "included-used",
      className: "included-used",
      label: getUsageText("legendIncludedUsed"),
      value: includedUsed,
    },
    {
      key: "included-left",
      className: "included-left",
      label: getUsageText("legendIncludedLeft"),
      value: includedLeft,
    },
    {
      key: "paid-used",
      className: "paid-used",
      label: getUsageText("legendPaidUsed"),
      value: paidUsed,
    },
    {
      key: "paid-left",
      className: "paid-left",
      label: getUsageText("legendPaidLeft"),
      value: paidLeft,
    },
  ].filter((segment) => segment.value > 0)
})

const enterpriseUnavailable = computed(() =>
  creditAccounts.value.some((account) => account.enterpriseStatus === "unavailable"),
)
const myLogins = computed(() => creditAccounts.value.map((account) => account.login))

const heroLimitText = computed(() => {
  const total = overview.value?.total
  if (!total) return ""
  const keyBySource: Record<CreditLimitSource, UsageTextKey> = {
    account: "limitAccount",
    enterprise: "limitEnterprise",
    none: "limitNone",
    unknown: enterpriseUnavailable.value ? "limitUnavailable" : creditPools.value.length ? "poolIncludedNote" : "limitUnknown",
  }
  return getUsageText(keyBySource[total.limitedBy], { price: "0.01" })
})

const showConversationColumns = computed(
  () => usageLogCountMode.value === "conversation",
)
const logs = computed<Array<UsageLogEntry>>(() => logsQuery.data.value?.logs ?? [])
const endpointOptions = computed(
  () => logsQuery.data.value?.pagination.endpoints ?? [],
)
const testIntervalDisplayValue = computed(() => {
  if (editingTestInterval.value) {
    return testIntervalDraft.value
  }

  if (settingsQuery.isLoading.value && !settingsQuery.data.value) {
    return "--"
  }

  return testIntervalDraft.value || getUsageText("testDisabled")
})

function getUsageText(
  key: UsageTextKey,
  params?: Record<string, string | number>,
): string {
  let text: string =
    locale.value === "zh" ? USAGE_MESSAGES.zh[key] : USAGE_MESSAGES.en[key]
  for (const [paramKey, value] of Object.entries(params ?? {})) {
    text = text.replace(`{${paramKey}}`, String(value))
  }
  return text
}

function formatCredits(value: number | null, uncapped = getUsageText("creditsUncapped")): string {
  return value === null ? uncapped : formatNumber(Math.round(value))
}

function formatHeroAvailable(): string {
  const total = overview.value?.total
  if (!total) return "--"
  if (total.limitedBy === "unknown") return getUsageText("creditsUnknown")
  return formatCredits(total.available)
}

function formatResetText(resetDate: string | null): string {
  if (!resetDate) return ""
  const timestamp = Date.parse(`${resetDate}T00:00:00Z`)
  if (Number.isNaN(timestamp)) return resetDate
  const days = Math.max(0, Math.ceil((timestamp - Date.now()) / DAY_MS))
  return getUsageText("creditsResets", { date: resetDate, days })
}

function segmentWidth(segment: CreditSegment, segments: Array<CreditSegment>): string {
  const total = segments.reduce((sum, item) => sum + item.value, 0)
  return total > 0 ? `${(segment.value / total) * 100}%` : "0%"
}

function poolSegments(pool: CreditPool): Array<CreditSegment> {
  return [
    {
      key: "included-used",
      className: "included-used",
      label: getUsageText("legendIncludedUsed"),
      value: pool.includedUsed,
    },
    {
      key: "included-left",
      className: "included-left",
      label: getUsageText("legendIncludedLeft"),
      value: pool.includedRemaining ?? 0,
    },
  ]
}

function poolPercent(pool: CreditPool): number {
  return pool.includedEntitlement !== null && pool.includedEntitlement > 0 ?
      Math.min(100, (pool.includedUsed / pool.includedEntitlement) * 100)
    : 0
}

function budgetPercent(pool: CreditPool): number {
  const budget = pool.budget
  return budget && budget.credits > 0 ?
      Math.min(100, (budget.consumedCredits / budget.credits) * 100)
    : 0
}

function formatUsd(credits: number, pool: CreditPool): string {
  const budget = pool.budget
  const price = budget && budget.credits > 0 ? budget.amountUsd / budget.credits : 0.01
  return `$${(credits * price).toFixed(2)}`
}

function usageTone(percent: number): string {
  if (percent >= 90) return "critical"
  if (percent >= 75) return "warning"
  return "healthy"
}

function formatAccountBudget(account: CreditAccount): string {
  if (account.status === "error") return "--"
  if (!account.accountLimit) return getUsageText("noBudget")
  return `${formatNumber(Math.round(account.accountLimit.remaining))} / ${formatNumber(account.accountLimit.entitlement)}`
}

function formatAccountEnterprise(account: CreditAccount): string {
  if (account.enterpriseStatus === "permission_required") {
    return getUsageText("enterpriseDenied")
  }
  if (account.enterpriseStatus === "unavailable") {
    return getUsageText("enterpriseUnavailable")
  }
  if (account.enterpriseStatus !== "ok") {
    return account.enterpriseStatus === "none" ? getUsageText("enterpriseNone") : "--"
  }
  return account.poolSlugs
    .map((slug) => poolNameBySlug.value.get(slug) ?? slug)
    .join(", ")
}

function formatAccountAvailable(account: CreditAccount): string {
  if (account.status === "error") return getUsageText("readFailed")
  if (account.limitedBy === "unknown") return getUsageText("creditsUnknown")
  return formatCredits(account.available)
}

function formatLimitSource(source: CreditLimitSource): string {
  const keyBySource: Record<CreditLimitSource, UsageTextKey> = {
    account: "sourceAccount",
    enterprise: "sourceEnterprise",
    none: "sourceNone",
    unknown: "sourceUnknown",
  }
  return getUsageText(keyBySource[source])
}

function formatPlan(account: CreditAccount): string {
  const plan = account.plan ?? account.accountType
  return plan.charAt(0).toUpperCase() + plan.slice(1)
}

function formatLogAccount(log: UsageLogEntry): string {
  if (!log.accountId) return "--"
  return accountLoginById.value.get(log.accountId) ?? log.accountId.slice(0, 8)
}

function formatLogCreditUsed(log: UsageLogEntry): string {
  const used = formatUsageLogCell(log.creditUsed)
  return log.creditEntitlement > 0 ?
      `${used} / ${formatUsageLogCell(log.creditEntitlement)}`
    : used
}

function formatUsagePageIndicator(page: number): string {
  return locale.value === "zh" ? `第 ${page} 页` : `Page ${page}`
}

function resetPagination(): void {
  currentCursor.value = null
  nextCursor.value = null
  pageIndex.value = 1
  cursorStack.value = []
}

function previousPage(): void {
  if (pageIndex.value === 1) {
    return
  }

  currentCursor.value = cursorStack.value.pop() ?? null
  pageIndex.value -= 1
}

function followingPage(): void {
  if (!nextCursor.value) {
    return
  }

  cursorStack.value.push(currentCursor.value)
  currentCursor.value = nextCursor.value
  pageIndex.value += 1
}

async function refreshAll(): Promise<void> {
  await queryClient.invalidateQueries({
    queryKey: ["admin"],
  })
}

async function startUsageTestIntervalEdit(): Promise<void> {
  if (savingUsageKey.value || settingsQuery.isLoading.value) {
    return
  }

  editingTestInterval.value = true
  testIntervalDraft.value =
    typeof settingsQuery.data.value?.usageTestIntervalMinutes === "number" ?
      String(settingsQuery.data.value.usageTestIntervalMinutes)
    : ""

  await nextTick()
  testIntervalInputRef.value?.focus()
  testIntervalInputRef.value?.select()
}

async function finishUsageTestIntervalEdit(shouldSave: boolean): Promise<void> {
  if (!editingTestInterval.value) {
    return
  }

  if (skipTestIntervalSave.value) {
    skipTestIntervalSave.value = false
    editingTestInterval.value = false
    testIntervalDraft.value =
      typeof settingsQuery.data.value?.usageTestIntervalMinutes === "number" ?
        String(settingsQuery.data.value.usageTestIntervalMinutes)
      : ""
    return
  }

  if (!shouldSave) {
    editingTestInterval.value = false
    testIntervalDraft.value =
      typeof settingsQuery.data.value?.usageTestIntervalMinutes === "number" ?
        String(settingsQuery.data.value.usageTestIntervalMinutes)
      : ""
    return
  }

  const rawValue = testIntervalDraft.value.trim()
  const nextValue =
    rawValue === "" ? null : Number(rawValue)

  if (
    nextValue !== null
    && (!Number.isFinite(nextValue) || nextValue <= 0 || !Number.isInteger(nextValue))
  ) {
    noticeStore.error(getUsageText("validationTestInterval"))
    return
  }

  const previousValue = settingsQuery.data.value?.usageTestIntervalMinutes ?? null
  if (nextValue === previousValue) {
    editingTestInterval.value = false
    return
  }

  savingUsageKey.value = "usage-test-interval"

  try {
    await updateAdminSettings({
      usageTestIntervalMinutes: nextValue,
    })
    editingTestInterval.value = false
    await queryClient.invalidateQueries({
      queryKey: adminQueryKeys.settings,
    })
  } catch (error) {
    noticeStore.error(
      getErrorMessage(error, getUsageText("failedSaveTestInterval")),
    )
  } finally {
    savingUsageKey.value = ""
  }
}

function cancelUsageTestIntervalEdit(): void {
  skipTestIntervalSave.value = true
  testIntervalInputRef.value?.blur()
}

async function handleUsageLogCountModeChange(value: string): Promise<void> {
  const nextValue =
    value === "conversation" ? "conversation" : "request"
  const previousValue = settingsQuery.data.value?.usageLogCountMode ?? "request"

  usageLogCountMode.value = nextValue
  if (nextValue === previousValue) {
    return
  }

  savingUsageKey.value = "usage-count-mode"

  try {
    await updateAdminSettings({
      usageLogCountMode: nextValue,
    })
    resetPagination()
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: adminQueryKeys.settings,
      }),
      queryClient.invalidateQueries({
        queryKey: ["admin", "usage-logs"],
      }),
    ])
  } catch (error) {
    usageLogCountMode.value = previousValue
    noticeStore.error(
      getErrorMessage(error, getUsageText("failedSaveCountMode")),
    )
  } finally {
    savingUsageKey.value = ""
  }
}

function resolveUsagePageSize(value: unknown): UsagePageSize {
  if (typeof value !== "string") {
    return 13
  }

  const parsed = Number(value)
  if (USAGE_PAGE_SIZE_OPTIONS.includes(parsed as UsagePageSize)) {
    return parsed as UsagePageSize
  }

  return 13
}

function formatUsageDateTime(value: string | null | undefined): string {
  if (!value) {
    return getUsageText("unknown")
  }

  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) {
    return value
  }

  return new Intl.DateTimeFormat(locale.value, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(timestamp)
}

function formatUsageResponseType(log: UsageLogEntry): {
  className: string
  text: string
} {
  if (log.responseType === "streaming") {
    return {
      className: "streaming",
      text: getUsageText("logResponseTypeStreaming"),
    }
  }

  if (log.responseType === "non_streaming") {
    return {
      className: "non-streaming",
      text: getUsageText("logResponseTypeNonStreaming"),
    }
  }

  return {
    className: "",
    text: getUsageText("unknown"),
  }
}

function formatUsageLogCell(value: number | null | undefined, fallback = "--"): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback
  }

  return formatNumber(value)
}

function formatRequestReasoning(log: UsageLogEntry): string {
  if (!log.hasUpstreamMetadata) return getUsageText("unknown")
  const budget =
    log.thinkingBudget ?
      getUsageText("reasoningTokenBudget", {
        tokens: formatCompactTokenCount(log.thinkingBudget),
      })
    : ""

  return [log.reasoningEffort, log.thinkingType, budget].filter(Boolean).join(" · ")
    || getUsageText("reasoningNotSpecified")
}

function formatCacheHitRate(log: UsageLogEntry): string {
  if (log.inputTokens === null || log.cacheReadTokens === null || log.cacheWriteTokens === null) return getUsageText("unknown")
  const total = log.inputTokens + log.cacheReadTokens + log.cacheWriteTokens
  return total > 0 ? `${((log.cacheReadTokens / total) * 100).toFixed(2)}%` : "--"
}

function formatCompactTokenCount(value: number): string {
  return value >= 1000 && value % 1000 === 0 ? `${value / 1000}K` : formatNumber(value)
}
</script>

<template>
  <div id="tab-usage" class="tab-content active usage-page">
    <section class="card credit-hero">
      <div class="card-header">
        <span class="card-title">{{ getUsageText("creditsTitle") }}</span>
        <button type="button" class="btn btn-sm refresh-btn" @click="refreshAll">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path d="M1.705 8.005a.75.75 0 0 1 .834.656 5.5 5.5 0 0 0 9.592 2.97l-1.204-1.204a.25.25 0 0 1 .177-.427h3.646a.25.25 0 0 1 .25.25v3.646a.25.25 0 0 1-.427.177l-1.38-1.38A7.002 7.002 0 0 1 1.05 8.84a.75.75 0 0 1 .656-.834ZM8 2.5a5.487 5.487 0 0 0-4.131 1.869l1.204 1.204A.25.25 0 0 1 4.896 6H1.25A.25.25 0 0 1 1 5.75V2.104a.25.25 0 0 1 .427-.177l1.38 1.38A7.002 7.002 0 0 1 14.95 7.16a.75.75 0 0 1-1.49.178A5.5 5.5 0 0 0 8 2.5Z" />
          </svg>
          <span>{{ t("common.refresh") }}</span>
        </button>
      </div>

      <div v-if="creditsQuery.isLoading.value" class="empty-state">
        {{ getUsageText("creditsLoading") }}
      </div>
      <div v-else-if="creditsQuery.isError.value" class="empty-state">
        {{ getUsageText("creditsFailed") }}
      </div>
      <div v-else-if="creditAccounts.length === 0" class="empty-state">
        {{ t("usage.noAccounts") }}
      </div>
      <template v-else-if="overview">
        <div class="credit-hero-body">
          <div class="credit-hero-main">
            <span class="credit-hero-label">{{ getUsageText("creditsAvailable") }}</span>
            <span class="credit-hero-value">{{ formatHeroAvailable() }}</span>
            <span class="credit-hero-reset">{{ formatResetText(overview.resetDate) }}</span>
          </div>
          <dl class="credit-hero-stats">
            <div>
              <dt>{{ getUsageText("creditsUsedByMe") }}</dt>
              <dd>{{ formatCreditAmount(overview.total.used) }}</dd>
            </div>
            <div>
              <dt>{{ getUsageText("creditsIncludedLeft") }}</dt>
              <dd>
                {{
                  overview.total.limitedBy === "unknown" ?
                    getUsageText("creditsUnknown")
                  : formatCredits(overview.total.includedAvailable)
                }}
              </dd>
            </div>
          </dl>
        </div>

        <div v-if="heroSegments.length > 0" class="credit-stack">
          <div class="credit-stack-bar">
            <span
              v-for="segment in heroSegments"
              :key="segment.key"
              class="credit-stack-segment"
              :class="segment.className"
              :style="{ width: segmentWidth(segment, heroSegments) }"
              :title="`${segment.label}: ${formatCreditAmount(segment.value)}`"
            />
          </div>
          <ul class="credit-stack-legend">
            <li v-for="segment in heroSegments" :key="segment.key">
              <span class="credit-stack-dot" :class="segment.className" />
              {{ segment.label }}
              <strong>{{ formatCreditAmount(segment.value) }}</strong>
            </li>
          </ul>
        </div>

        <p class="credit-hero-note" :class="`is-${overview.total.limitedBy}`">
          {{ heroLimitText }}
        </p>
        <p v-if="overview.total.hasErrors" class="credit-hero-note is-unknown">
          {{ getUsageText("creditsPartial") }}
        </p>
      </template>
    </section>

    <div v-if="overview && creditAccounts.length > 0" class="credit-detail-grid">
      <section v-for="pool in creditPools" :key="pool.slug" class="card credit-pool">
        <div class="card-header">
          <span class="card-title">{{ pool.name }}</span>
          <a
            class="btn btn-sm"
            :href="`https://github.com/enterprises/${pool.slug}/billing/ai_usage`"
            target="_blank"
            rel="noopener noreferrer"
          >
            {{ getUsageText("poolBilling") }}
          </a>
        </div>

        <div class="credit-pool-body">
          <div class="credit-pool-section">
            <div class="credit-pool-row">
              <span class="credit-pool-label">{{ getUsageText("poolIncluded") }}</span>
              <span class="credit-pool-value">
                {{ formatCreditAmount(pool.includedUsed) }}
              </span>
            </div>
            <div v-if="pool.includedEntitlement !== null" class="credit-stack-bar">
              <span
                v-for="segment in poolSegments(pool)"
                :key="segment.key"
                class="credit-stack-segment"
                :class="[segment.className, segment.key === 'included-used' ? usageTone(poolPercent(pool)) : '']"
                :style="{ width: segmentWidth(segment, poolSegments(pool)) }"
              />
            </div>
            <div class="credit-pool-row is-meta">
              <span>{{ getUsageText("poolIncludedNote", { seats: pool.seatCount }) }}</span>
              <span v-if="pool.includedEntitlement !== null">{{ poolPercent(pool).toFixed(1) }}%</span>
            </div>
          </div>

          <div class="credit-pool-section">
            <div class="credit-pool-row">
              <span class="credit-pool-label">{{ getUsageText("poolPaid") }}</span>
              <span v-if="pool.budget" class="credit-pool-value">
                {{ formatUsd(pool.budget.consumedCredits, pool) }} / ${{ formatNumber(pool.budget.amountUsd) }}
              </span>
              <span v-else class="credit-pool-value">
                {{ formatCreditAmount(pool.additionalUsed) }}
              </span>
            </div>
            <template v-if="pool.budget">
              <div class="credit-stack-bar">
                <span
                  class="credit-stack-segment paid-used"
                  :class="usageTone(budgetPercent(pool))"
                  :style="{ width: `${budgetPercent(pool)}%` }"
                />
                <span
                  class="credit-stack-segment paid-left"
                  :style="{ width: `${100 - budgetPercent(pool)}%` }"
                />
              </div>
              <div class="credit-pool-row is-meta">
                <span>
                  {{
                    pool.budget.preventFurtherUsage ?
                      getUsageText("poolBudgetBlocks")
                    : getUsageText("poolBudgetAlerts")
                  }}
                </span>
                <span>
                  {{ formatCreditAmount(pool.budget.consumedCredits) }} / {{ formatCreditAmount(pool.budget.credits) }} credits
                </span>
              </div>
            </template>
            <p v-else class="credit-pool-row is-meta">
              {{
                pool.budget === null ?
                  getUsageText("poolBudgetMissing")
                : getUsageText("poolBudgetUnreadable")
              }}
            </p>
          </div>
        </div>

        <p v-if="pool.stale" class="credit-hero-note is-unknown">{{ getUsageText("poolStale") }}</p>
        <p class="credit-pool-footnote">{{ getUsageText("poolShared") }}</p>
      </section>

      <section class="card credit-accounts">
        <div class="card-header">
          <span class="card-title">{{ getUsageText("accountsTitle") }}</span>
        </div>
        <div class="usage-log-table-wrap">
          <table class="usage-log-table credit-account-table">
            <thead>
              <tr>
                <th>{{ getUsageText("colAccount") }}</th>
                <th>{{ getUsageText("colPlan") }}</th>
                <th class="is-numeric">{{ getUsageText("colUsed") }}</th>
                <th>{{ getUsageText("colAccountBudget") }}</th>
                <th>{{ getUsageText("colEnterprise") }}</th>
                <th class="is-numeric">{{ getUsageText("colAvailable") }}</th>
                <th>{{ getUsageText("colLimitedBy") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="account in creditAccounts" :key="account.id">
                <td>
                  <span class="credit-account-login">{{ account.login }}</span>
                  <span v-if="account.isActive" class="credit-tag is-active">
                    {{ getUsageText("active") }}
                  </span>
                </td>
                <td>{{ formatPlan(account) }}</td>
                <td class="is-numeric">
                  {{ account.status === "ok" ? formatCreditAmount(account.used) : "--" }}
                </td>
                <td>
                  {{ formatAccountBudget(account) }}
                  <span
                    v-if="account.status === 'ok' && !account.overagePermitted"
                    class="credit-tag"
                  >
                    {{ getUsageText("noOverage") }}
                  </span>
                </td>
                <td>{{ formatAccountEnterprise(account) }}</td>
                <td class="is-numeric">
                  <strong>{{ formatAccountAvailable(account) }}</strong>
                </td>
                <td>
                  <span class="credit-tag" :class="`is-${account.limitedBy}`">
                    {{ formatLimitSource(account.limitedBy) }}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <EnterpriseUsagePanel
      v-if="creditAccounts.some((account) => account.accountType !== 'individual')"
      :my-logins="myLogins"
    />

    <section class="card usage-log-card">
      <div class="card-header usage-log-header">
        <span class="card-title">{{ getUsageText("logsTitle") }}</span>
        <div class="usage-log-controls">
          <label class="usage-log-control" :title="getUsageText('testIntervalHint')">
            <span>{{ getUsageText("testInterval") }}</span>
            <input
              ref="testIntervalInputRef"
              class="usage-summary-input"
              :class="{ editing: editingTestInterval }"
              type="text"
              :value="testIntervalDisplayValue"
              :readonly="!editingTestInterval"
              autocomplete="off"
              spellcheck="false"
              :disabled="savingUsageKey === 'usage-test-interval'"
              @dblclick="startUsageTestIntervalEdit"
              @input="testIntervalDraft = ($event.target as HTMLInputElement).value"
              @keydown.enter.prevent="finishUsageTestIntervalEdit(true)"
              @keydown.escape.prevent="cancelUsageTestIntervalEdit"
              @blur="finishUsageTestIntervalEdit(true)"
            >
          </label>
          <label class="usage-log-control">
            <span>{{ getUsageText("countMode") }}</span>
            <select
              class="usage-summary-input"
              :value="usageLogCountMode"
              :disabled="savingUsageKey === 'usage-count-mode'"
              @change="handleUsageLogCountModeChange(($event.target as HTMLSelectElement).value)"
            >
              <option value="request">{{ getUsageText("countModeRequest") }}</option>
              <option value="conversation">{{ getUsageText("countModeConversation") }}</option>
            </select>
          </label>
        </div>
      </div>

      <div v-if="logsQuery.isLoading.value && logs.length === 0" class="empty-state">
        {{ t("common.loading") }}
      </div>
      <div v-else-if="logsQuery.isError.value" class="empty-state">
        {{ t("usage.failedLogs") }}
      </div>
      <div v-else-if="logs.length === 0 && !endpoint" class="empty-state">
        {{ getUsageText("logEmpty") }}
      </div>
      <p class="credit-hero-note">{{ getUsageText("logsNote") }}</p>
      <template v-if="!logsQuery.isLoading.value && !logsQuery.isError.value && (logs.length > 0 || endpoint)">
        <div class="usage-log-table-wrap">
          <table class="usage-log-table">
            <thead>
              <tr>
                <th>{{ showConversationColumns ? getUsageText("logLastSeen") : getUsageText("logTime") }}</th>
                <th v-if="showAccountColumn">{{ getUsageText("logAccount") }}</th>
                <th>{{ getUsageText("logResponseType") }}</th>
                <th class="usage-log-source-head">
                  <span class="usage-log-source-text">{{ getUsageText("logEndpoint") }}</span>
                  <select v-model="endpoint" class="usage-log-source-filter">
                    <option value="">{{ getUsageText("logEndpointAll") }}</option>
                    <option v-for="item in endpointOptions" :key="item" :value="item">
                      {{ item }}
                    </option>
                  </select>
                </th>
                <th>{{ getUsageText("logModel") }}</th>
                <th>{{ getUsageText("logRequestedEffort") }}</th>
                <th>{{ getUsageText("logReasoning") }}</th>
                <th>{{ getUsageText("logTokens") }}</th>
                <th>{{ getUsageText("logCache") }}</th>
                <th>{{ getUsageText("logCacheRate") }}</th>
                <th v-if="showConversationColumns">{{ getUsageText("logRequestCount") }}</th>
                <th class="is-numeric">{{ getUsageText("logCreditDelta") }}</th>
                <th class="is-numeric">{{ getUsageText("logCredits") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="logs.length === 0">
                <td :colspan="11 + (showAccountColumn ? 1 : 0) + (showConversationColumns ? 1 : 0)" class="empty-state">{{ t("usage.empty") }}</td>
              </tr>
              <tr v-for="log in logs" :key="log.id">
                <td>
                  {{ formatUsageDateTime(showConversationColumns ? log.lastSeenAt : log.createdAt) }}
                </td>
                <td v-if="showAccountColumn">{{ formatLogAccount(log) }}</td>
                <td>
                  <span
                    class="usage-response-badge"
                    :class="formatUsageResponseType(log).className"
                  >
                    {{ formatUsageResponseType(log).text }} · {{ log.statusCode }}
                  </span>
                </td>
                <td>{{ log.endpoint || "--" }}</td>
                <td>{{ log.model || "--" }}</td>
                <td>{{ log.hasUpstreamMetadata ? log.requestedEffort || getUsageText("clientEffortNotSpecified") : getUsageText("unknown") }}</td>
                <td>{{ formatRequestReasoning(log) }}</td>
                <td class="is-numeric">{{ formatUsageLogCell(log.inputTokens) }} / {{ formatUsageLogCell(log.outputTokens) }}</td>
                <td class="is-numeric">{{ formatUsageLogCell(log.cacheReadTokens) }} / {{ formatUsageLogCell(log.cacheWriteTokens) }}</td>
                <td class="is-numeric">{{ formatCacheHitRate(log) }}</td>
                <td v-if="showConversationColumns">
                  {{ formatUsageLogCell(log.requestCount, "1") }}
                </td>
                <td class="is-numeric">{{ log.creditDelta === null ? getUsageText("unknown") : formatCreditAmount(log.creditDelta) }}</td>
                <td class="is-numeric">{{ formatLogCreditUsed(log) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="usage-log-pagination">
          <label class="usage-log-page-size-wrap">
            <span class="usage-log-page-size-label">{{ getUsageText("logPageSize") }}</span>
            <select v-model="limit" class="usage-log-source-filter">
              <option v-for="size in USAGE_PAGE_SIZE_OPTIONS" :key="size" :value="size">
                {{ size }}
              </option>
            </select>
          </label>
          <button
            type="button"
            class="btn btn-sm usage-log-page-btn"
            :disabled="pageIndex === 1"
            @click="previousPage"
          >
            {{ getUsageText("logPagePrev") }}
          </button>
          <span class="usage-log-page-info">
            {{ formatUsagePageIndicator(pageIndex) }}
          </span>
          <button
            type="button"
            class="btn btn-sm usage-log-page-btn"
            :disabled="!nextCursor"
            @click="followingPage"
          >
            {{ getUsageText("logPageNext") }}
          </button>
        </div>
      </template>
    </section>
  </div>
</template>
