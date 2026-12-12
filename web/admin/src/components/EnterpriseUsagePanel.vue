<script setup lang="ts">
import type {
  EnterpriseMember,
  EnterpriseSectionStatus,
  EnterpriseUsageDetail,
} from "@copilot-api/admin-contracts"

import { useQuery, useQueryClient } from "@tanstack/vue-query"
import { computed, ref } from "vue"
import { useI18n } from "vue-i18n"

import { fetchEnterpriseUsage } from "@/api/usage"
import { adminQueryKeys } from "@/query/keys"
import { formatCreditAmount, formatNumber } from "@/utils/format"

const props = defineProps<{ myLogins: Array<string> }>()

const MESSAGES = {
  en: {
    title: "Enterprise members",
    loading: "Loading enterprise usage from GitHub…",
    failed: "Failed to load enterprise usage.",
    notConfigured: "No enterprise account is configured.",
    permission:
      "The billing token cannot read enterprise Copilot data. It needs manage_billing:copilot / read:enterprise.",
    unavailable: "GitHub is temporarily unavailable. It will be retried automatically.",
    stale: "GitHub is failing right now; showing the last successful data.",
    updated: "Updated {time}",
    refresh: "Fetch from GitHub",
    seats: "Seats",
    activeMonth: "Active this month",
    usedMonth: "AI Credits used this month",
    billed: "Billed (paid) credits",
    modelsTitle: "Credits by model this month",
    colMember: "Member",
    colPlan: "Plan",
    colCredits: "Credits this month",
    colShare: "Share",
    colModels: "Top models",
    col28d: "28-day activity",
    me: "You",
    neverActive: "Never used",
    pendingCancel: "Seat ends {date}",
    unreadable: "Unreadable",
    interactions: "{count} prompts",
    acceptances: "{count} accepted",
    metricsTitle: "Daily active users (28 days)",
    metricsNotReady:
      "GitHub has not generated the Copilot usage metrics report yet (usually 1–2 days after the policy is enabled). 28-day activity will appear here automatically.",
    metricsPermission:
      "The token cannot read usage metrics reports (needs manage_billing:copilot or read:enterprise).",
    metricsUnavailable: "Usage metrics report temporarily unavailable.",
    metricsWindow: "{start} – {end}",
    recentTitle: "Latest requests across the enterprise",
    recentNote:
      "Latest 25 response records within 48 h from GitHub (preview, all clients, including this gateway). May overlap gateway logs; do not add the two lists. Only billing metadata is shown.",
    recentSum: "{count} requests · {credits} credits",
    recentNotReady: "Usage records are not available for this enterprise.",
    recentPermission:
      "Usage records need an EMU enterprise owner token with read:enterprise.",
    recentUnavailable: "Usage records temporarily unavailable.",
    recentEmpty: "No requests in the last 48 hours.",
    showAll: "Show all {count}",
    showLess: "Show less",
    colTime: "Time",
    colEndpoint: "Endpoint",
    colModel: "Model",
    colTokens: "Input / output / cache read / write",
    colRequestCredits: "Credits",
    colStatus: "Status / last active",
    seatsVia: "Assigned via team {team}",
    seatsViaTip:
      "Seats are granted through the GitHub team \"{team}\": anyone added to this team automatically gets a Copilot seat.",
    idleSeats: "{count} seats unused this month",
    allSeatsActive: "Every seat used this month",
    topConsumer: "Top: {login} {percent}%",
    noOverage: "No overage charges",
    hasOverage: "Overage is being billed",
    statusToday: "Active in 24 h",
    statusMonth: "Active this month",
    statusIdle: "Unused this month",
    statusNever: "Never used",
    statusEnding: "Seat ending",
    heavyTip: "Over half of the enterprise usage this month",
  },
  zh: {
    title: "企业成员用量",
    loading: "正在从 GitHub 读取企业用量…",
    failed: "企业用量读取失败。",
    notConfigured: "没有配置企业账号。",
    permission:
      "账单令牌无法读取企业 Copilot 数据，需要 manage_billing:copilot / read:enterprise 权限。",
    unavailable: "GitHub 接口暂时不可用，稍后会自动重试。",
    stale: "GitHub 接口暂时失败，当前显示的是上一次成功读取的数据。",
    updated: "更新于 {time}",
    refresh: "从 GitHub 重新拉取",
    seats: "席位",
    activeMonth: "本月活跃",
    usedMonth: "本月企业已用 AI Credits",
    billed: "已计费（超额）",
    modelsTitle: "本月各模型消耗",
    colMember: "成员",
    colPlan: "计划",
    colCredits: "本月 Credits",
    colShare: "占比",
    colModels: "常用模型",
    col28d: "近 28 天活跃度",
    me: "我",
    neverActive: "从未使用",
    pendingCancel: "席位 {date} 到期",
    unreadable: "读取失败",
    interactions: "{count} 次提问",
    acceptances: "{count} 次采纳",
    metricsTitle: "每日活跃人数（28 天）",
    metricsNotReady:
      "GitHub 还没有为该企业生成 Copilot 使用指标报告（通常在开启策略后 1–2 天内生成），生成后这里会自动显示每人近 28 天的活跃度。",
    metricsPermission:
      "令牌无权读取使用指标报告（需要 manage_billing:copilot 或 read:enterprise）。",
    metricsUnavailable: "使用指标报告暂时无法读取。",
    metricsWindow: "{start} – {end}",
    recentTitle: "企业最近请求",
    recentNote:
      "来自 GitHub Usage Records（预览版），最近 48 小时内的最新 25 条响应，覆盖所有客户端（含本网关）。可能与本网关日志重叠，两表不能相加。仅展示计费元数据。",
    recentSum: "{count} 次请求 · 合计 {credits} credits",
    recentNotReady: "该企业暂不支持 Usage Records。",
    recentPermission: "Usage Records 需要 EMU 企业所有者的 read:enterprise 令牌。",
    recentUnavailable: "Usage Records 暂时无法读取。",
    recentEmpty: "最近 48 小时没有请求。",
    showAll: "展开全部 {count} 条",
    showLess: "收起",
    colTime: "时间",
    colEndpoint: "端点",
    colModel: "模型",
    colTokens: "输入 / 输出 / 缓存读 / 写",
    colRequestCredits: "Credits",
    colStatus: "状态 / 最近活跃",
    seatsVia: "经团队 {team} 分配",
    seatsViaTip:
      "席位通过 GitHub 团队「{team}」分配：被加入这个团队的成员会自动获得 Copilot 席位。",
    idleSeats: "{count} 个席位本月未使用",
    allSeatsActive: "所有席位本月都在使用",
    topConsumer: "最高：{login} 占 {percent}%",
    noOverage: "未产生超额费用",
    hasOverage: "正在产生超额费用",
    statusToday: "24 小时内活跃",
    statusMonth: "本月活跃",
    statusIdle: "本月未使用",
    statusNever: "从未使用",
    statusEnding: "席位即将到期",
    heavyTip: "占本月企业用量一半以上",
  },
} as const

type MessageKey = keyof typeof MESSAGES.en
type SortKey = "credits" | "lastActive" | "login"

const RECENT_COLLAPSED = 8

const { locale } = useI18n()
const queryClient = useQueryClient()
const refreshing = ref(false)
const sortKey = ref<SortKey>("credits")
const showAllRecent = ref(false)

const usageQuery = useQuery({
  queryKey: adminQueryKeys.enterpriseUsage,
  queryFn: () => fetchEnterpriseUsage(),
  staleTime: 60_000,
})

const usage = computed(() => usageQuery.data.value ?? null)
const enterprises = computed<Array<EnterpriseUsageDetail>>(() =>
  usage.value?.status === "ok" ? usage.value.enterprises : [],
)
const myLoginSet = computed(
  () => new Set(props.myLogins.map((login) => login.toLowerCase())),
)

function text(key: MessageKey, params?: Record<string, string | number>): string {
  let value: string = locale.value === "zh" ? MESSAGES.zh[key] : MESSAGES.en[key]
  for (const [name, param] of Object.entries(params ?? {})) {
    value = value.replace(`{${name}}`, String(param))
  }
  return value
}

const statusMessage = computed(() => {
  const status = usage.value?.status
  if (status === "not_configured") return text("notConfigured")
  if (status === "permission_required") return text("permission")
  if (status === "unavailable") return text("unavailable")
  return ""
})

async function refreshFromGitHub(): Promise<void> {
  refreshing.value = true
  try {
    queryClient.setQueryData(
      adminQueryKeys.enterpriseUsage,
      await fetchEnterpriseUsage(true),
    )
  } finally {
    refreshing.value = false
  }
}

function sortedMembers(enterprise: EnterpriseUsageDetail): Array<EnterpriseMember> {
  const members = [...enterprise.members]
  if (sortKey.value === "login") {
    return members.sort((a, b) => a.login.localeCompare(b.login))
  }
  if (sortKey.value === "lastActive") {
    return members.sort((a, b) =>
      (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""),
    )
  }
  return members
}

function formatCredits(value: number | null): string {
  if (value === null) return text("unreadable")
  return formatCreditAmount(value)
}

function sharePercent(member: EnterpriseMember, enterprise: EnterpriseUsageDetail): number {
  if (!member.creditsUsed || enterprise.creditsUsed <= 0) return 0
  return Math.min(100, (member.creditsUsed / enterprise.creditsUsed) * 100)
}

function modelPercent(credits: number, enterprise: EnterpriseUsageDetail): number {
  const top = enterprise.models[0]?.credits ?? 0
  return top > 0 ? (credits / top) * 100 : 0
}

function formatRelative(value: string | null): string {
  if (!value) return text("neverActive")
  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) return value
  const minutes = Math.round((timestamp - Date.now()) / 60_000)
  const formatter = new Intl.RelativeTimeFormat(locale.value, { numeric: "auto" })
  if (Math.abs(minutes) < 60) return formatter.format(minutes, "minute")
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 48) return formatter.format(hours, "hour")
  return formatter.format(Math.round(hours / 24), "day")
}

function formatDateTime(value: string): string {
  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) return value
  return new Intl.DateTimeFormat(locale.value, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(timestamp)
}

const EDITOR_NAMES: Record<string, string> = {
  vscode: "VS Code",
  jetbrains: "JetBrains",
  visualstudio: "Visual Studio",
  copilot_cli: "Copilot CLI",
  github_cli: "GitHub CLI",
  xcode: "Xcode",
  eclipse: "Eclipse",
  neovim: "Neovim",
  vim: "Vim",
}

function formatEditor(editor: string | null): string {
  if (!editor) return ""
  const [name = "", version = ""] = editor.split("/")
  const label = EDITOR_NAMES[name.toLowerCase()] ?? name
  return version ? `${label} ${version}` : label
}

function formatTokens(value: number | null): string {
  if (value === null) return "--"
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K`
  return String(value)
}

function sectionMessage(
  status: EnterpriseSectionStatus,
  prefix: "metrics" | "recent",
): string {
  const suffix = {
    not_ready: "NotReady",
    permission_required: "Permission",
    unavailable: "Unavailable",
    ok: "",
  }[status]
  return suffix ? text(`${prefix}${suffix}` as MessageKey) : ""
}

function recentRows(enterprise: EnterpriseUsageDetail) {
  const items = enterprise.recentRequests.items
  return showAllRecent.value ? items : items.slice(0, RECENT_COLLAPSED)
}

function recentCredits(enterprise: EnterpriseUsageDetail): string {
  if (enterprise.recentRequests.items.some((item) => item.credits === null)) return "--"
  const total = enterprise.recentRequests.items.reduce(
    (sum, item) => sum + (item.credits ?? 0),
    0,
  )
  return formatCreditAmount(total)
}

type MemberStatus = "ending" | "idle" | "month" | "never" | "today"
type ModelVendor = "anthropic" | "google" | "openai" | "other" | "xai"

const STATUS_LABELS: Record<MemberStatus, MessageKey> = {
  today: "statusToday",
  month: "statusMonth",
  idle: "statusIdle",
  never: "statusNever",
  ending: "statusEnding",
}

function memberStatus(member: EnterpriseMember): MemberStatus {
  if (member.pendingCancellationDate) return "ending"
  if (!member.lastActivityAt) return "never"
  const timestamp = Date.parse(member.lastActivityAt)
  if (Date.now() - timestamp < 86_400_000) return "today"
  const now = new Date()
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
  return timestamp >= monthStart ? "month" : "idle"
}

function modelVendor(model: string | null): ModelVendor {
  const name = (model ?? "").toLowerCase()
  if (/claude|opus|sonnet|haiku/.test(name)) return "anthropic"
  if (/gemini/.test(name)) return "google"
  if (/grok/.test(name)) return "xai"
  if (/gpt|codex|\bo\d/.test(name)) return "openai"
  return "other"
}

function commonTeam(enterprise: EnterpriseUsageDetail): string | null {
  const teams = new Set(enterprise.members.map((member) => member.team))
  const [team] = teams
  return teams.size === 1 && team ? team : null
}

function idleSeats(enterprise: EnterpriseUsageDetail): number {
  return Math.max(0, enterprise.seatCount - enterprise.activeThisMonth)
}

function activePercent(enterprise: EnterpriseUsageDetail): number {
  return enterprise.seatCount > 0 ?
      (enterprise.activeThisMonth / enterprise.seatCount) * 100
    : 0
}

function topConsumer(enterprise: EnterpriseUsageDetail): string {
  const top = enterprise.members.find((member) => (member.creditsUsed ?? 0) > 0)
  if (!top) return ""
  return text("topConsumer", {
    login: top.login.replace(/_[^_]+$/, ""),
    percent: sharePercent(top, enterprise).toFixed(0),
  })
}

function isHeavy(member: EnterpriseMember, enterprise: EnterpriseUsageDetail): boolean {
  return sharePercent(member, enterprise) >= 50
}

function isMine(login: string): boolean {
  return myLoginSet.value.has(login.toLowerCase())
}

function dailyPeak(enterprise: EnterpriseUsageDetail): number {
  return Math.max(1, ...enterprise.metrics.daily.map((day) => day.activeUsers))
}
</script>

<template>
  <section class="card enterprise-usage">
    <div class="card-header">
      <span class="card-title">{{ text("title") }}</span>
      <div class="enterprise-usage-actions">
        <span v-if="usage?.status === 'ok'" class="enterprise-usage-updated">
          {{ text("updated", { time: formatDateTime(usage.generatedAt) }) }}
        </span>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="refreshing || usageQuery.isFetching.value"
          @click="refreshFromGitHub"
        >
          {{ text("refresh") }}
        </button>
      </div>
    </div>

    <div v-if="usageQuery.isLoading.value" class="empty-state">{{ text("loading") }}</div>
    <div v-else-if="usageQuery.isError.value" class="empty-state">{{ text("failed") }}</div>
    <p v-else-if="statusMessage" class="credit-hero-note is-unknown">{{ statusMessage }}</p>

    <template v-else>
      <p v-if="usage?.status === 'ok' && usage.stale" class="credit-hero-note is-unknown">
        {{ text("stale") }}
      </p>

      <div
        v-for="enterprise in enterprises"
        :key="enterprise.slug"
        class="enterprise-usage-body"
      >
        <dl class="enterprise-usage-stats">
          <div>
            <dt>{{ text("seats") }}</dt>
            <dd>{{ formatNumber(enterprise.seatCount) }}</dd>
            <p
              v-if="commonTeam(enterprise)"
              class="enterprise-stat-note"
              :title="text('seatsViaTip', { team: commonTeam(enterprise) ?? '' })"
            >
              {{ text("seatsVia", { team: commonTeam(enterprise) ?? "" }) }}
            </p>
          </div>
          <div>
            <dt>{{ text("activeMonth") }}</dt>
            <dd>
              {{ formatNumber(enterprise.activeThisMonth) }}
              <small>/ {{ formatNumber(enterprise.seatCount) }}</small>
            </dd>
            <span class="enterprise-stat-bar"><span :style="{ width: `${activePercent(enterprise)}%` }" /></span>
            <p class="enterprise-stat-note" :class="idleSeats(enterprise) > 0 ? 'is-warning' : 'is-good'">
              {{ idleSeats(enterprise) > 0 ? text("idleSeats", { count: idleSeats(enterprise) }) : text("allSeatsActive") }}
            </p>
          </div>
          <div class="is-highlight">
            <dt>{{ text("usedMonth") }}</dt>
            <dd>{{ formatCreditAmount(enterprise.creditsUsed) }}</dd>
            <p class="enterprise-stat-note">{{ topConsumer(enterprise) }}</p>
          </div>
          <div :class="enterprise.billedCredits > 0 ? 'is-danger' : 'is-good'">
            <dt>{{ text("billed") }}</dt>
            <dd>{{ formatCreditAmount(enterprise.billedCredits) }}</dd>
            <p class="enterprise-stat-note">
              {{ enterprise.billedCredits > 0 ? text("hasOverage") : text("noOverage") }}
            </p>
          </div>
        </dl>

        <div class="enterprise-usage-grid">
          <div class="enterprise-usage-panel">
            <h3 class="enterprise-usage-subtitle">{{ text("modelsTitle") }}</h3>
            <ul class="enterprise-model-list">
              <li v-for="entry in enterprise.models" :key="entry.model">
                <span class="enterprise-model-name" :title="entry.model">{{ entry.model }}</span>
                <span class="enterprise-model-bar" :class="`vendor-${modelVendor(entry.model)}`">
                  <span :style="{ width: `${modelPercent(entry.credits, enterprise)}%` }" />
                </span>
                <span class="enterprise-model-value">{{ formatCredits(entry.credits) }}</span>
              </li>
            </ul>
          </div>

          <div class="enterprise-usage-panel">
            <h3 class="enterprise-usage-subtitle">
              {{ text("metricsTitle") }}
              <small v-if="enterprise.metrics.startDay && enterprise.metrics.endDay">
                {{ text("metricsWindow", { start: enterprise.metrics.startDay, end: enterprise.metrics.endDay }) }}
              </small>
            </h3>
            <div
              v-if="enterprise.metrics.status === 'ok' && enterprise.metrics.daily.length > 0"
              class="enterprise-daily-chart"
            >
              <span
                v-for="day in enterprise.metrics.daily"
                :key="day.day"
                class="enterprise-daily-bar"
                :style="{ height: `${(day.activeUsers / dailyPeak(enterprise)) * 100}%` }"
                :title="`${day.day}: ${day.activeUsers}`"
              />
            </div>
            <p v-else class="enterprise-usage-hint">
              {{ sectionMessage(enterprise.metrics.status, "metrics") }}
            </p>
          </div>
        </div>

        <div class="usage-log-table-wrap enterprise-member-wrap">
          <table class="usage-log-table enterprise-member-table">
            <thead>
              <tr>
                <th class="enterprise-member-cell">
                  <button type="button" class="enterprise-sort" :class="{ active: sortKey === 'login' }" @click="sortKey = 'login'">
                    {{ text("colMember") }}
                  </button>
                </th>
                <th>{{ text("colPlan") }}</th>
                <th class="is-numeric">
                  <button type="button" class="enterprise-sort" :class="{ active: sortKey === 'credits' }" @click="sortKey = 'credits'">
                    {{ text("colCredits") }}
                  </button>
                </th>
                <th>{{ text("colShare") }}</th>
                <th>{{ text("colModels") }}</th>
                <th>
                  <button type="button" class="enterprise-sort" :class="{ active: sortKey === 'lastActive' }" @click="sortKey = 'lastActive'">
                    {{ text("colStatus") }}
                  </button>
                </th>
                <th>{{ text("col28d") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="member in sortedMembers(enterprise)"
                :key="member.id"
                :class="{ 'is-me': isMine(member.login), 'is-idle': !member.lastActivityAt }"
              >
                <td class="enterprise-member-cell">
                  <div class="enterprise-member">
                    <img v-if="member.avatarUrl" :src="member.avatarUrl" alt="" class="enterprise-avatar" loading="lazy">
                    <div class="enterprise-member-text">
                      <div class="enterprise-member-name">
                        <span class="credit-account-login">{{ member.login }}</span>
                        <span v-if="isMine(member.login)" class="credit-tag is-active">{{ text("me") }}</span>
                      </div>
                      <span v-if="member.team && !commonTeam(enterprise)" class="enterprise-member-team">{{ member.team }}</span>
                    </div>
                  </div>
                </td>
                <td>
                  <span class="enterprise-plan">{{ member.planType }}</span>
                  <span v-if="member.pendingCancellationDate" class="credit-tag is-danger">
                    {{ text("pendingCancel", { date: member.pendingCancellationDate }) }}
                  </span>
                </td>
                <td
                  class="is-numeric enterprise-credits"
                  :class="{ 'is-heavy': isHeavy(member, enterprise), 'is-zero': !member.creditsUsed }"
                  :title="isHeavy(member, enterprise) ? text('heavyTip') : undefined"
                >
                  {{ formatCredits(member.creditsUsed) }}
                </td>
                <td>
                  <span class="enterprise-share" :class="{ 'is-heavy': isHeavy(member, enterprise) }">
                    <span class="enterprise-share-bar"><span :style="{ width: `${sharePercent(member, enterprise)}%` }" /></span>
                    <span class="enterprise-share-value">{{ sharePercent(member, enterprise).toFixed(0) }}%</span>
                  </span>
                </td>
                <td class="enterprise-member-models">
                  <span
                    v-for="entry in member.topModels"
                    :key="entry.model"
                    class="enterprise-model-chip"
                    :class="`vendor-${modelVendor(entry.model)}`"
                    :title="`${formatCredits(entry.credits)} credits`"
                  >
                    {{ entry.model }}
                  </span>
                  <span v-if="member.topModels.length === 0">--</span>
                </td>
                <td>
                  <span class="enterprise-status" :class="`is-${memberStatus(member)}`">
                    {{ text(STATUS_LABELS[memberStatus(member)]) }}
                  </span>
                  <div v-if="member.lastActivityAt" class="enterprise-member-team">
                    {{ formatRelative(member.lastActivityAt) }}
                    <template v-if="member.lastActivityEditor">· {{ formatEditor(member.lastActivityEditor) }}</template>
                  </div>
                </td>
                <td>
                  <template v-if="member.metrics">
                    <div>{{ text("interactions", { count: formatNumber(member.metrics.interactions) }) }}</div>
                    <div class="enterprise-member-team">
                      {{ text("acceptances", { count: formatNumber(member.metrics.codeAcceptances) }) }}
                      <span v-for="feature in member.metrics.features" :key="feature" class="credit-tag">{{ feature }}</span>
                    </div>
                  </template>
                  <span v-else>--</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="enterprise-recent">
          <div class="enterprise-recent-header">
            <h3 class="enterprise-usage-subtitle">{{ text("recentTitle") }}</h3>
            <span v-if="enterprise.recentRequests.items.length > 0" class="enterprise-usage-updated">
              {{ text("recentSum", { count: enterprise.recentRequests.items.length, credits: recentCredits(enterprise) }) }}
            </span>
          </div>
          <p class="enterprise-usage-hint">{{ text("recentNote") }}</p>
          <p v-if="enterprise.recentRequests.status !== 'ok'" class="enterprise-usage-hint">
            {{ sectionMessage(enterprise.recentRequests.status, "recent") }}
          </p>
          <p v-else-if="enterprise.recentRequests.items.length === 0" class="enterprise-usage-hint">
            {{ text("recentEmpty") }}
          </p>
          <template v-else>
            <div class="usage-log-table-wrap enterprise-member-wrap">
              <table class="usage-log-table enterprise-member-table">
                <thead>
                  <tr>
                    <th>{{ text("colTime") }}</th>
                    <th>{{ text("colMember") }}</th>
                    <th>{{ text("colEndpoint") }}</th>
                    <th>{{ text("colModel") }}</th>
                    <th class="is-numeric">{{ text("colTokens") }}</th>
                    <th class="is-numeric">{{ text("colRequestCredits") }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="(item, index) in recentRows(enterprise)"
                    :key="`${item.timestamp}-${index}`"
                  >
                    <td>{{ formatDateTime(item.timestamp) }}</td>
                    <td>
                      {{ item.login }}
                      <span v-if="isMine(item.login)" class="credit-tag is-active">{{ text("me") }}</span>
                    </td>
                    <td><code class="enterprise-endpoint">{{ item.endpoint }}</code></td>
                    <td>
                      <span v-if="item.model" class="enterprise-model-chip" :class="`vendor-${modelVendor(item.model)}`">{{ item.model }}</span>
                      <template v-else>--</template>
                    </td>
                    <td class="is-numeric">
                      {{ formatTokens(item.inputTokens) }} / {{ formatTokens(item.outputTokens) }} / {{ formatTokens(item.cacheReadTokens) }} / {{ formatTokens(item.cacheWriteTokens) }}
                    </td>
                    <td class="is-numeric enterprise-credits" :class="{ 'is-zero': !item.credits }">
                      {{ formatCredits(item.credits) }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <button
              v-if="enterprise.recentRequests.items.length > RECENT_COLLAPSED"
              type="button"
              class="btn btn-sm enterprise-recent-toggle"
              @click="showAllRecent = !showAllRecent"
            >
              {{ showAllRecent ? text("showLess") : text("showAll", { count: enterprise.recentRequests.items.length }) }}
            </button>
          </template>
        </div>
      </div>
    </template>
  </section>
</template>
