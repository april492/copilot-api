<script setup lang="ts">
import type { AccountListItem, AccountType } from "@copilot-api/admin-contracts"

import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query"
import { computed, onBeforeUnmount, reactive, ref } from "vue"
import { useI18n } from "vue-i18n"

import {
  activateAccount,
  deleteAccount,
  fetchAccounts,
  reorderAccounts,
} from "@/api/accounts"
import { pollDeviceCode, startDeviceCodeFlow } from "@/api/auth"
import { adminQueryKeys } from "@/query/keys"
import { useNoticeStore } from "@/stores/notices"
import { getErrorMessage } from "@/utils/errors"

const { t } = useI18n()
const queryClient = useQueryClient()
const noticeStore = useNoticeStore()

const accountsQuery = useQuery({
  queryKey: adminQueryKeys.accounts,
  queryFn: fetchAccounts,
})

const authFlow = reactive({
  accountType: "individual",
  deviceCode: "",
  interval: 5,
  open: false,
  userCode: "",
  verificationUri: "",
})
const authBusy = ref(false)
const authError = ref("")
const authModalOpen = ref(false)
const reauthorizingLogin = ref("")
const actionBusyId = ref("")
const draggedAccountId = ref("")
const dragTargetAccountId = ref("")
const dragTargetPosition = ref<"after" | "before" | "">("")

let pollTimer: number | null = null

const accounts = computed(() => accountsQuery.data.value?.accounts ?? [])
const canReorder = computed(() => accounts.value.length > 1)

function clearPollTimer(): void {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer)
    pollTimer = null
  }
}

function resetAuthFlow(): void {
  clearPollTimer()
  authModalOpen.value = false
  authFlow.open = false
  authFlow.deviceCode = ""
  authFlow.userCode = ""
  authFlow.verificationUri = ""
  authFlow.interval = 5
  authError.value = ""
  authBusy.value = false
  reauthorizingLogin.value = ""
}

function openAuthModal(account?: AccountListItem): void {
  authFlow.accountType = account?.accountType ?? "individual"
  reauthorizingLogin.value = account?.login ?? ""
  authModalOpen.value = true
  authError.value = ""
}

async function refreshAll(): Promise<void> {
  await queryClient.invalidateQueries({
    queryKey: ["admin"],
  })
}

async function schedulePoll(): Promise<void> {
  clearPollTimer()
  pollTimer = window.setTimeout(() => {
    void pollForCompletion()
  }, authFlow.interval * 1000)
}

async function pollForCompletion(): Promise<void> {
  try {
    const result = await pollDeviceCode(
      authFlow.deviceCode,
      authFlow.accountType,
    )

    if ("success" in result && result.success) {
      noticeStore.success(t("accounts.authSuccess"))
      resetAuthFlow()
      await refreshAll()
      return
    }

    if ("slowDown" in result && result.slowDown && result.interval) {
      authFlow.interval = result.interval
      noticeStore.success(t("accounts.rateLimited"))
    }

    await schedulePoll()
  } catch (error) {
    authError.value = getErrorMessage(error, t("accounts.pollFailed"))
    authBusy.value = false
    clearPollTimer()
  }
}

async function startFlow(): Promise<void> {
  authBusy.value = true
  authError.value = ""

  try {
    const result = await startDeviceCodeFlow(authFlow.accountType)
    authFlow.deviceCode = result.deviceCode
    authFlow.userCode = result.userCode
    authFlow.verificationUri = result.verificationUri
    authFlow.interval = result.interval
    authFlow.open = true
    await schedulePoll()
  } catch (error) {
    authError.value = getErrorMessage(error, t("accounts.deviceFlowFailed"))
  } finally {
    authBusy.value = false
  }
}

const activateMutation = useMutation({
  mutationFn: async (accountId: string) => {
    actionBusyId.value = `activate:${accountId}`
    return activateAccount(accountId)
  },
  onSuccess: async () => {
    noticeStore.success(t("accounts.switchSuccess"))
    await refreshAll()
  },
  onError: (error) => {
    noticeStore.error(getErrorMessage(error, t("accounts.switchFailed")))
  },
  onSettled: () => {
    actionBusyId.value = ""
  },
})

const deleteMutation = useMutation({
  mutationFn: async (accountId: string) => {
    actionBusyId.value = `delete:${accountId}`
    return deleteAccount(accountId)
  },
  onSuccess: async () => {
    noticeStore.success(t("accounts.deleteSuccess"))
    await refreshAll()
  },
  onError: (error) => {
    noticeStore.error(getErrorMessage(error, t("accounts.deleteFailed")))
  },
  onSettled: () => {
    actionBusyId.value = ""
  },
})

function resolveCreditPercent(status: AccountListItem["usage"]): number {
  if (status.status === "error") {
    return 0
  }

  return Math.min(100, Math.max(0, status.creditPercent))
}

function formatCredit(value: number): string {
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 2,
  }).format(value)
}

function getUsageTone(percent: number): "critical" | "healthy" | "warning" {
  if (percent >= 100) return "critical"
  if (percent >= 80) return "warning"
  return "healthy"
}

function getBudgetStatus(status: AccountListItem["usage"]): string {
  if (status.status === "error") return t("accounts.fetchFailed")
  if (status.creditPercent >= 100) return t("accounts.budgetExhausted")
  if (status.creditPercent >= 80) return t("accounts.budgetNearLimit")
  return t("accounts.budgetHealthy")
}

function formatResetDate(value: string): string {
  const timestamp = Date.parse(`${value}T00:00:00Z`)
  if (Number.isNaN(timestamp)) return value
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(timestamp)
}

function formatAccountType(accountType: AccountType): string {
  if (accountType === "business") {
    return t("accounts.accountTypeBusiness")
  }

  if (accountType === "enterprise") {
    return t("accounts.accountTypeEnterprise")
  }

  return t("accounts.accountTypeIndividual")
}

function hideBrokenAvatar(event: Event): void {
  ;(event.target as HTMLImageElement).style.display = "none"
}

function clearDragState(): void {
  draggedAccountId.value = ""
  dragTargetAccountId.value = ""
  dragTargetPosition.value = ""
}

function handleDragStart(event: DragEvent, account: AccountListItem): void {
  if (!canReorder.value) {
    event.preventDefault()
    return
  }

  draggedAccountId.value = account.id
  event.dataTransfer?.setData("text/plain", account.id)
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move"
  }
}

function handleDragOver(event: DragEvent, account: AccountListItem): void {
  if (!draggedAccountId.value || draggedAccountId.value === account.id) {
    return
  }

  event.preventDefault()

  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  dragTargetAccountId.value = account.id
  dragTargetPosition.value =
    event.clientY < rect.top + rect.height / 2 ? "before" : "after"
}

function hasOrderChanged(nextOrder: Array<string>): boolean {
  return nextOrder.some((accountId, index) => accountId !== accounts.value[index]?.id)
}

async function handleDrop(event: DragEvent, targetAccount: AccountListItem): Promise<void> {
  event.preventDefault()

  const sourceAccountId =
    draggedAccountId.value || event.dataTransfer?.getData("text/plain") || ""
  const position = dragTargetPosition.value || "after"

  if (!sourceAccountId || sourceAccountId === targetAccount.id) {
    clearDragState()
    return
  }

  const nextOrder = accounts.value
    .map((account) => account.id)
    .filter((accountId) => accountId !== sourceAccountId)
  const targetIndex = nextOrder.indexOf(targetAccount.id)

  if (targetIndex < 0) {
    clearDragState()
    return
  }

  nextOrder.splice(position === "before" ? targetIndex : targetIndex + 1, 0, sourceAccountId)

  if (!hasOrderChanged(nextOrder)) {
    clearDragState()
    return
  }

  actionBusyId.value = `reorder:${sourceAccountId}`

  try {
    await reorderAccounts(nextOrder)
    noticeStore.success(t("accounts.reorderSuccess"))
    await refreshAll()
  } catch (error) {
    noticeStore.error(getErrorMessage(error, t("accounts.reorderFailed")))
  } finally {
    actionBusyId.value = ""
    clearDragState()
  }
}

onBeforeUnmount(() => {
  clearPollTimer()
})
</script>

<template>
  <div id="tab-accounts" class="tab-content active">
    <div class="card">
      <div class="card-header">
        <span class="card-title">{{ t("accounts.githubAccounts") }}</span>
        <button type="button" class="btn btn-primary" @click="openAuthModal()">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M7.75 2a.75.75 0 0 1 .75.75V7h4.25a.75.75 0 0 1 0 1.5H8.5v4.25a.75.75 0 0 1-1.5 0V8.5H2.75a.75.75 0 0 1 0-1.5H7V2.75A.75.75 0 0 1 7.75 2Z" />
          </svg>
          <span>{{ t("accounts.addAccount") }}</span>
        </button>
      </div>

      <ul v-if="accountsQuery.isLoading.value" class="account-list">
        <li class="empty-state">{{ t("accounts.loadingAccounts") }}</li>
      </ul>
      <ul v-else-if="accounts.length === 0" class="account-list">
        <li class="empty-state">{{ t("accounts.noAccounts") }}</li>
      </ul>
      <ul v-else class="account-list">
        <li
          v-for="account in accounts"
          :key="account.id"
          class="account-item"
          :class="{
            active: account.isActive,
            'drag-source': draggedAccountId === account.id,
            'drag-target-before': dragTargetAccountId === account.id && dragTargetPosition === 'before',
            'drag-target-after': dragTargetAccountId === account.id && dragTargetPosition === 'after',
          }"
          :data-account-id="account.id"
          @dragover="handleDragOver($event, account)"
          @drop="handleDrop($event, account)"
          @dragend="clearDragState"
        >
          <div class="account-identity">
            <div
              class="account-drag-handle"
              :class="{
                disabled: !canReorder,
                dragging: draggedAccountId === account.id,
              }"
              :draggable="canReorder"
              :title="canReorder ? t('accounts.dragToSort') : undefined"
              :aria-label="canReorder ? t('accounts.dragToSort') : undefined"
              @dragstart="handleDragStart($event, account)"
            >
              <img
                class="account-avatar"
                :src="account.avatarUrl"
                alt=""
                draggable="false"
                @error="hideBrokenAvatar"
              >
            </div>
            <div class="account-info">
              <div class="account-name-row">
                <span class="account-name">{{ account.login }}</span>
                <span v-if="account.isActive" class="account-current-badge">
                  {{ t("accounts.active") }}
                </span>
              </div>
              <div class="account-type">{{ formatAccountType(account.accountType) }}</div>
            </div>
          </div>

          <div class="account-usage">
            <div v-if="account.usage.status === 'error'" class="account-usage-error">
              {{ t("accounts.fetchFailed") }}
            </div>
            <div v-else class="account-credit-sections">
              <section class="account-credit-section">
                <div class="account-credit-heading">
                  <div>
                    <div class="account-credit-title">{{ t("accounts.personalBudget") }}</div>
                    <div class="account-credit-subtitle">
                      {{ t("accounts.personalBudgetDescription") }}
                    </div>
                  </div>
                  <div class="account-credit-badges">
                    <span class="account-credit-badge" :class="getUsageTone(account.usage.creditPercent)">
                      {{ getBudgetStatus(account.usage) }}
                    </span>
                    <span v-if="account.usage.overagePermitted" class="account-credit-badge neutral">
                      {{ t("accounts.overageAllowed") }}
                    </span>
                  </div>
                </div>

                <div
                  class="account-usage-track"
                  role="progressbar"
                  :aria-label="t('accounts.personalBudgetProgress')"
                  :aria-valuenow="resolveCreditPercent(account.usage)"
                  aria-valuemin="0"
                  aria-valuemax="100"
                >
                  <span
                    class="account-usage-fill"
                    :class="getUsageTone(account.usage.creditPercent)"
                    :style="{ '--usage': resolveCreditPercent(account.usage) }"
                  />
                </div>

                <dl class="account-credit-metrics">
                  <div><dt>{{ t("accounts.budgetUsed") }}</dt><dd>{{ formatCredit(account.usage.creditUsed) }}</dd></div>
                  <div><dt>{{ t("accounts.budgetRemaining") }}</dt><dd>{{ formatCredit(account.usage.creditRemaining) }}</dd></div>
                  <div><dt>{{ t("accounts.budgetLimit") }}</dt><dd>{{ formatCredit(account.usage.creditEntitlement) }}</dd></div>
                  <div><dt>{{ t("accounts.budgetUsedPercent") }}</dt><dd>{{ account.usage.creditPercent.toFixed(1) }}%</dd></div>
                </dl>

                <p class="account-credit-context">
                  {{ t("accounts.reportedTotalUsed") }}
                  <strong>{{ formatCredit(account.usage.reportedCreditUsed) }}</strong>
                  <span>{{ t("accounts.reportedTotalHelp") }}</span>
                </p>
                <p class="account-credit-reset">
                  {{ t("accounts.resetsOn", { date: formatResetDate(account.usage.quotaResetDate) }) }}
                </p>
              </section>

              <section
                v-if="account.usage.enterpriseCredits.status === 'permission_required'"
                class="account-enterprise-permission"
              >
                <div>
                  <div class="account-credit-title">{{ t("accounts.enterpriseIncluded") }}</div>
                  <p>{{ t("accounts.enterprisePermissionRequired") }}</p>
                </div>
                <button type="button" class="btn btn-sm" @click="openAuthModal(account)">
                  {{ t("accounts.reauthorize") }}
                </button>
              </section>

              <section
                v-for="pool in account.usage.enterpriseCredits.status === 'ok'
                  ? account.usage.enterpriseCredits.pools
                  : []"
                :key="pool.slug"
                class="account-credit-section enterprise"
              >
                <div class="account-credit-heading">
                  <div>
                    <div class="account-credit-title">
                      {{ t("accounts.enterpriseIncluded") }} · {{ pool.name }}
                    </div>
                    <div class="account-credit-subtitle">
                      {{ t("accounts.enterpriseIncludedDescription") }}
                    </div>
                  </div>
                  <a
                    class="account-credit-link"
                    :href="`https://github.com/enterprises/${encodeURIComponent(pool.slug)}/billing/ai_usage`"
                    target="_blank"
                    rel="noreferrer"
                  >
                    {{ t("accounts.openGitHubBilling") }}
                  </a>
                </div>

                <div
                  class="account-usage-track"
                  role="progressbar"
                  :aria-label="t('accounts.enterpriseProgress')"
                  :aria-valuenow="Math.min(100, pool.percentUsed)"
                  aria-valuemin="0"
                  aria-valuemax="100"
                >
                  <span
                    class="account-usage-fill"
                    :class="getUsageTone(pool.percentUsed)"
                    :style="{ '--usage': Math.min(100, pool.percentUsed) }"
                  />
                </div>

                <dl class="account-credit-metrics">
                  <div><dt>{{ t("accounts.includedUsed") }}</dt><dd>{{ formatCredit(pool.used) }}</dd></div>
                  <div><dt>{{ t("accounts.includedRemaining") }}</dt><dd>{{ formatCredit(pool.remaining) }}</dd></div>
                  <div><dt>{{ t("accounts.includedTotal") }}</dt><dd>{{ formatCredit(pool.entitlement) }}</dd></div>
                  <div><dt>{{ t("accounts.additionalUsed") }}</dt><dd>{{ formatCredit(pool.additionalUsed) }}</dd></div>
                </dl>
                <p class="account-credit-reset">
                  {{ t("accounts.resetsOn", { date: formatResetDate(pool.resetDate) }) }}
                </p>
              </section>

              <p
                v-if="account.usage.enterpriseCredits.status === 'ok'
                  && account.usage.enterpriseCredits.pools.length === 0"
                class="account-credit-empty"
              >
                {{ t("accounts.noEnterprisePool") }}
              </p>
            </div>
          </div>

          <div class="account-actions">
            <button
              v-if="!account.isActive"
              type="button"
              class="btn btn-sm"
              :disabled="actionBusyId === `activate:${account.id}`"
              @click="activateMutation.mutate(account.id)"
            >
              {{ t("accounts.switch") }}
            </button>
            <button
              type="button"
              class="btn btn-danger btn-sm"
              :disabled="actionBusyId === `delete:${account.id}`"
              @click="deleteMutation.mutate(account.id)"
            >
              {{ t("accounts.delete") }}
            </button>
          </div>
        </li>
      </ul>
    </div>

    <div class="modal-overlay" :class="{ active: authModalOpen }">
      <div class="modal">
        <h2 class="modal-title">
          {{ reauthorizingLogin ? t("accounts.reauthorizeTitle") : t("auth.addAccount") }}
        </h2>
        <div v-if="!authFlow.open">
          <label class="label">
            {{ t("accounts.accountType") }}
            <select v-model="authFlow.accountType" class="select" :disabled="Boolean(reauthorizingLogin)">
              <option value="individual">{{ t("accounts.accountTypeIndividual") }}</option>
              <option value="business">{{ t("accounts.accountTypeBusiness") }}</option>
              <option value="enterprise">{{ t("accounts.accountTypeEnterprise") }}</option>
            </select>
          </label>
          <p class="modal-text">
            {{ reauthorizingLogin
              ? t("accounts.reauthorizeCopy", { login: reauthorizingLogin })
              : t("accounts.addCopy") }}
          </p>
          <p v-if="authError" class="notice error">{{ authError }}</p>
          <div class="modal-actions">
            <button type="button" class="btn" @click="resetAuthFlow">{{ t("common.cancel") }}</button>
            <button type="button" class="btn btn-primary" :disabled="authBusy" @click="startFlow">
              {{ authBusy ? t("common.loading") : t("accounts.startAuth") }}
            </button>
          </div>
        </div>
        <div v-else>
          <p class="modal-text">{{ t("accounts.userCode") }}</p>
          <div class="device-code">{{ authFlow.userCode }}</div>
          <p class="modal-text">
            <a :href="authFlow.verificationUri" target="_blank" rel="noreferrer">
              {{ t("accounts.verificationLink") }}
            </a>
          </p>
          <p class="modal-text"><span class="spinner" /> <span>{{ t("accounts.devicePending") }}</span></p>
          <p v-if="authError" class="notice error">{{ authError }}</p>
          <div class="modal-actions">
            <button type="button" class="btn" @click="resetAuthFlow">{{ t("common.cancel") }}</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
