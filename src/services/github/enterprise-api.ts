import consola from "consola"

import { GITHUB_API_BASE_URL, githubRestHeaders } from "~/lib/api-config"

const REST_API_VERSION = "2026-03-10"
const REQUEST_TIMEOUT_MS = 20_000
const RETRY_DELAY_MS = 600

export interface EnterpriseSummary {
  name: string
  slug: string
}

export interface EnterpriseSeat {
  assignee: { avatar_url?: string; id: number; login: string }
  assigning_team?: { name?: string; slug?: string } | null
  created_at?: string
  last_activity_at?: string | null
  last_activity_editor?: string | null
  pending_cancellation_date?: string | null
  plan_type: string
}

/**
 * `status` is the HTTP status, or null when the request never got a
 * response (network error, timeout).
 */
export class EnterpriseApiError extends Error {
  readonly status: number | null

  constructor(message: string, status: number | null) {
    super(message)
    this.name = "EnterpriseApiError"
    this.status = status
  }
}

/** Only these mean the token lacks access; everything else is transient. */
export function isPermissionError(error: unknown): boolean {
  return (
    error instanceof EnterpriseApiError
    && (error.status === 401 || error.status === 403 || error.status === 404)
  )
}

const isRetryable = (error: EnterpriseApiError): boolean =>
  error.status === null || error.status === 429 || error.status >= 500

const getHeaders = (githubToken: string): Record<string, string> => ({
  ...githubRestHeaders(githubToken),
  accept: "application/vnd.github+json",
  "x-github-api-version": REST_API_VERSION,
})

const toUrl = (pathOrUrl: string): string =>
  pathOrUrl.startsWith("http") ? pathOrUrl : (
    `${GITHUB_API_BASE_URL}${pathOrUrl}`
  )

const describePath = (url: string): string => {
  try {
    return new URL(url).pathname
  } catch {
    return url
  }
}

async function fetchOnce(
  url: string,
  githubToken: string,
  init: RequestInit,
): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      headers: getHeaders(githubToken),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new EnterpriseApiError(
      `GitHub request failed for ${describePath(url)}: ${String(error)}`,
      null,
    )
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new EnterpriseApiError(
      `GitHub returned ${response.status} for ${describePath(url)}`,
      response.status,
    )
  }
  return response
}

/** Performs a request, retrying once on network errors, 429 and 5xx. */
export async function requestEnterpriseApi(
  pathOrUrl: string,
  githubToken: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = toUrl(pathOrUrl)
  try {
    return await fetchOnce(url, githubToken, init)
  } catch (error) {
    if (!(error instanceof EnterpriseApiError) || !isRetryable(error)) {
      throw error
    }
    consola.debug(`${error.message}; retrying`)
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
    return await fetchOnce(url, githubToken, init)
  }
}

// The caller names the expected GitHub payload shape.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export async function getEnterpriseJson<T>(
  pathOrUrl: string,
  githubToken: string,
): Promise<{ data: T; next: string | null }> {
  const response = await requestEnterpriseApi(pathOrUrl, githubToken)
  const next =
    response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null
  return { data: (await response.json()) as T, next }
}

export async function getEnterprises(
  githubToken: string,
): Promise<Array<EnterpriseSummary>> {
  const response = await requestEnterpriseApi("/graphql", githubToken, {
    method: "POST",
    body: JSON.stringify({
      query:
        "query { viewer { enterprises(first: 20) { nodes { name slug } } } }",
    }),
  })
  const result = (await response.json()) as {
    data?: {
      viewer?: { enterprises?: { nodes?: Array<EnterpriseSummary> } }
    }
    errors?: Array<unknown>
  }
  if (result.errors?.length) {
    throw new EnterpriseApiError("GitHub enterprise access denied", 403)
  }
  return result.data?.viewer?.enterprises?.nodes ?? []
}

export const enterprisePath = (slug: string): string =>
  `/enterprises/${encodeURIComponent(slug)}`

export async function listEnterpriseSeats(
  slug: string,
  githubToken: string,
): Promise<Array<EnterpriseSeat>> {
  const seats = new Array<EnterpriseSeat>()
  let url: string | null =
    `${enterprisePath(slug)}/copilot/billing/seats?per_page=100`
  while (url) {
    const page: {
      data: { seats: Array<EnterpriseSeat> }
      next: string | null
    } = await getEnterpriseJson(url, githubToken)
    seats.push(...page.data.seats)
    url = page.next
  }
  return seats
}
