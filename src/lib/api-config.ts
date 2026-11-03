import { randomUUID } from "node:crypto"

import { requestContext } from "./request-context"
import { state } from "./state"

export const standardHeaders = () => ({
  "content-type": "application/json",
  accept: "application/json",
})

const COPILOT_VERSION = "0.35.0"
const EDITOR_PLUGIN_VERSION = `copilot-chat/${COPILOT_VERSION}`
const USER_AGENT = `GitHubCopilotChat/${COPILOT_VERSION}`

const COPILOT_API_VERSION = "2026-07-01"

export const copilotBaseUrl = (context: {
  accountType: "individual" | "business" | "enterprise"
}) =>
  context.accountType === "individual" ?
    "https://api.githubcopilot.com"
  : `https://api.${context.accountType}.githubcopilot.com`

// The Copilot token response advertises the API host actually provisioned for
// the user's seat, which can differ from the account type chosen in the UI.
export const normalizeCopilotApiEndpoint = (
  endpoint: unknown,
): string | undefined => {
  if (typeof endpoint !== "string" || endpoint.length === 0) {
    return undefined
  }

  try {
    const url = new URL(endpoint)
    if (url.protocol !== "https:") {
      return undefined
    }

    return `${url.origin}${url.pathname}`.replace(/\/+$/, "")
  } catch {
    return undefined
  }
}

export const copilotHeaders = (
  copilotToken: string,
  vision: boolean = false,
) => {
  const requestId = requestContext.getStore()?.traceId ?? randomUUID()

  const headers: Record<string, string> = {
    Authorization: `Bearer ${copilotToken}`,
    "content-type": standardHeaders()["content-type"],
    "copilot-integration-id": "vscode-chat",
    "editor-version": `vscode/${state.vsCodeVersion}`,
    "editor-plugin-version": EDITOR_PLUGIN_VERSION,
    "user-agent": USER_AGENT,
    "openai-intent": "conversation-agent",
    "x-github-api-version": COPILOT_API_VERSION,
    "x-request-id": requestId,
    "x-agent-task-id": requestId,
    "x-vscode-user-agent-library-version": "electron-fetch",
  }

  if (vision) headers["copilot-vision-request"] = "true"

  return headers
}

export const prepareSubagentHeaders = (
  sessionId: string | undefined,
  isSubagent: boolean,
  headers: Record<string, string>,
): void => {
  if (isSubagent) {
    headers["x-initiator"] = "agent"
    headers["x-interaction-type"] = "conversation-subagent"
  }

  if (sessionId) {
    headers["x-interaction-id"] = sessionId
  }
}

export const GITHUB_API_BASE_URL = "https://api.github.com"
// Matches the official Copilot Chat client, which sends no
// x-github-api-version to copilot_internal endpoints.
export const githubCopilotInternalHeaders = (githubToken: string) => ({
  ...standardHeaders(),
  authorization: `token ${githubToken}`,
  "editor-version": `vscode/${state.vsCodeVersion}`,
  "editor-plugin-version": EDITOR_PLUGIN_VERSION,
  "user-agent": USER_AGENT,
  "x-vscode-user-agent-library-version": "electron-fetch",
})

export const githubRestHeaders = (githubToken: string) => ({
  ...standardHeaders(),
  authorization: `token ${githubToken}`,
  "user-agent": USER_AGENT,
  "x-vscode-user-agent-library-version": "electron-fetch",
})

export const GITHUB_BASE_URL = "https://github.com"
export const GITHUB_CLIENT_ID = "Iv1.b507a08c87ecfe98"
export const GITHUB_APP_SCOPES = [
  "read:user",
  "read:org",
  "read:enterprise",
  "manage_billing:copilot",
].join(" ")
