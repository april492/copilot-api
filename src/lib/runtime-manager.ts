import consola from "consola"

import type { ModelsResponse } from "~/services/copilot/get-models"

import { getModels } from "~/services/copilot/get-models"

import type {
  RuntimeAccountContext,
  RuntimeModelsCacheEntry,
} from "./runtime-types"

import { type Account, getActiveAccount } from "./accounts"
import { getConfig } from "./config"
import { copilotTokenManager } from "./copilot-token-manager"
import { runtimeContext } from "./runtime-context"
import { state } from "./state"

const RECOVERY_RETRY_INTERVAL_MS = 15_000

class RuntimeManager {
  private activeContext: RuntimeAccountContext | null = null
  private modelsCache = new Map<string, RuntimeModelsCacheEntry>()
  private modelsInFlight = new Map<string, Promise<ModelsResponse>>()
  private revision = 0
  private recoveryPromise: Promise<RuntimeAccountContext | null> | null = null
  private lastRecoveryFailureAt = 0

  async initialize(
    account: Account | null,
  ): Promise<RuntimeAccountContext | null> {
    if (!account) {
      this.clearActiveContext()
      return null
    }

    const candidateContext = await this.prepareAccountContext(account)
    this.commitActiveContext(candidateContext)
    return candidateContext
  }

  getActiveContext(): RuntimeAccountContext | null {
    return this.activeContext
  }

  /**
   * Returns the active context, rebuilding it from the configured active
   * account when a previous startup/refresh failure left it empty. Failed
   * attempts are throttled so a broken account does not hammer GitHub.
   */
  async ensureActiveContext(): Promise<RuntimeAccountContext | null> {
    if (this.activeContext) {
      return this.activeContext
    }

    if (this.recoveryPromise) {
      return await this.recoveryPromise
    }

    if (Date.now() - this.lastRecoveryFailureAt < RECOVERY_RETRY_INTERVAL_MS) {
      return null
    }

    this.recoveryPromise = this.recoverActiveContext().finally(() => {
      this.recoveryPromise = null
    })
    return await this.recoveryPromise
  }

  getCurrentContext(): RuntimeAccountContext | null {
    return (
      runtimeContext.getStore() ?? this.activeContext ?? this.getLegacyContext()
    )
  }

  requireCurrentContext(): RuntimeAccountContext {
    const currentContext = this.getCurrentContext()
    if (!currentContext) {
      throw new Error("No active runtime account configured")
    }

    return currentContext
  }

  async prepareAccountContext(
    account: Account,
  ): Promise<RuntimeAccountContext> {
    const candidateContext = this.createAccountContext(
      account,
      this.revision + 1,
    )

    await this.prepareContextRuntime(candidateContext, {
      refreshModels: true,
      refreshToken: true,
      forceRefreshModels: true,
      updateActiveModels: true,
    })

    return candidateContext
  }

  async getOrPrepareAccountContext(
    account: Account,
    options: {
      refreshModels?: boolean
      refreshToken?: boolean
    } = {},
  ): Promise<RuntimeAccountContext> {
    const context =
      this.activeContext?.accountId === account.id ?
        this.activeContext
      : this.createAccountContext(account, this.revision)

    await this.prepareContextRuntime(context, {
      refreshModels: options.refreshModels ?? true,
      refreshToken: options.refreshToken ?? true,
      forceRefreshModels: false,
      updateActiveModels: false,
    })

    return context
  }

  commitActiveContext(context: RuntimeAccountContext): void {
    const previousContext = this.activeContext
    this.revision += 1
    this.activeContext = {
      ...context,
      revision: this.revision,
    }

    const activeModels = this.getCachedModels(this.activeContext.accountId)
    state.githubToken = this.activeContext.githubToken
    state.accountType = this.activeContext.accountType
    state.models = activeModels

    if (
      previousContext
      && previousContext.accountId !== this.activeContext.accountId
    ) {
      copilotTokenManager.clear(previousContext.accountId)
    }
  }

  clearActiveContext(): void {
    const previousContext = this.activeContext
    this.activeContext = null
    this.lastRecoveryFailureAt = 0
    state.githubToken = undefined
    state.accountType = "individual"
    state.models = undefined

    if (previousContext) {
      copilotTokenManager.clear(previousContext.accountId)
    }
  }

  getCurrentModels(): ModelsResponse | undefined {
    const currentContext = this.getCurrentContext()
    if (!currentContext) {
      return state.models
    }

    return this.getCachedModels(currentContext.accountId) ?? state.models
  }

  getActiveModels(): ModelsResponse | undefined {
    if (this.activeContext) {
      return this.getCachedModels(this.activeContext.accountId)
    }

    return state.models
  }

  async refreshModelsForCurrentContext(
    forceRefresh: boolean = false,
  ): Promise<ModelsResponse> {
    const currentContext = this.requireCurrentContext()
    return await this.refreshModelsForContext(currentContext, forceRefresh)
  }

  async refreshModelsForContext(
    context: RuntimeAccountContext,
    forceRefresh: boolean = false,
    options: {
      updateActiveModels?: boolean
    } = {},
  ): Promise<ModelsResponse> {
    if (!forceRefresh) {
      const cachedModels = this.getCachedModels(context.accountId)
      if (cachedModels) {
        return cachedModels
      }
    }

    const existingRequest = this.modelsInFlight.get(context.accountId)
    if (existingRequest) {
      return await existingRequest
    }

    const updateActiveModels = options.updateActiveModels ?? true
    const refreshPromise = runtimeContext.run(context, async () => {
      const models = await getModels()
      this.modelsCache.set(context.accountId, {
        fetchedAt: Date.now(),
        models,
      })

      if (
        updateActiveModels
        && this.activeContext?.accountId === context.accountId
      ) {
        state.models = models
      }

      return models
    })

    this.modelsInFlight.set(context.accountId, refreshPromise)

    try {
      return await refreshPromise
    } finally {
      this.modelsInFlight.delete(context.accountId)
    }
  }

  clearAccount(accountId: string): void {
    this.modelsCache.delete(accountId)
    this.modelsInFlight.delete(accountId)
    copilotTokenManager.clear(accountId)

    if (this.activeContext?.accountId === accountId) {
      this.clearActiveContext()
    }
  }

  private async recoverActiveContext(): Promise<RuntimeAccountContext | null> {
    const account = await getActiveAccount()
    if (!account) {
      return null
    }

    try {
      const context = await this.prepareAccountContext(account)
      // An admin action may have activated an account while we were preparing.
      if (!this.activeContext) {
        this.commitActiveContext(context)
        consola.info(`Recovered runtime for active account ${account.login}`)
      }
      return this.activeContext
    } catch (error) {
      this.lastRecoveryFailureAt = Date.now()
      consola.warn(
        `Failed to recover runtime for active account ${account.login}; retrying in ${RECOVERY_RETRY_INTERVAL_MS / 1000}s`,
        error,
      )
      return null
    }
  }

  private getCachedModels(accountId: string): ModelsResponse | undefined {
    return this.modelsCache.get(accountId)?.models
  }

  private createAccountContext(
    account: Account,
    revision: number,
  ): RuntimeAccountContext {
    return {
      accountId: account.id,
      accountType: account.accountType,
      githubToken: account.token,
      login: account.login,
      revision,
    }
  }

  private async prepareContextRuntime(
    context: RuntimeAccountContext,
    options: {
      forceRefreshModels: boolean
      refreshModels: boolean
      refreshToken: boolean
      updateActiveModels: boolean
    },
  ): Promise<void> {
    await runtimeContext.run(context, async () => {
      if (options.refreshToken) {
        await copilotTokenManager.getToken(context)
      }

      if (options.refreshModels) {
        await this.refreshModelsForContext(
          context,
          options.forceRefreshModels,
          {
            updateActiveModels: options.updateActiveModels,
          },
        )
      }
    })
  }

  private getLegacyContext(): RuntimeAccountContext | null {
    if (!state.githubToken) {
      return null
    }

    return {
      accountId: getConfig().activeAccountId ?? "__legacy__",
      accountType:
        state.accountType === "business" || state.accountType === "enterprise" ?
          state.accountType
        : "individual",
      githubToken: state.githubToken,
      login: "legacy",
      revision: 0,
    }
  }
}

export const runtimeManager = new RuntimeManager()
