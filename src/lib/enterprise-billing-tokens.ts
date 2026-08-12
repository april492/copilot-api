const ENV_NAME = "GITHUB_ENTERPRISE_BILLING_TOKENS"

export function parseEnterpriseBillingTokens(
  value: string | undefined,
): Record<string, string> {
  if (!value?.trim()) return {}

  try {
    const parsed = JSON.parse(value) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {}
    }

    return Object.fromEntries(
      Object.entries(parsed)
        .filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === "string" && Boolean(entry[1].trim()),
        )
        .map(([login, token]) => [login.trim().toLowerCase(), token.trim()]),
    )
  } catch {
    return {}
  }
}

export function getEnterpriseBillingToken(login: string): string | undefined {
  return parseEnterpriseBillingTokens(process.env[ENV_NAME])[
    login.trim().toLowerCase()
  ]
}
