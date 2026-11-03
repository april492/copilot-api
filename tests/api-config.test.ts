import { describe, expect, test } from "bun:test"

import {
  githubCopilotInternalHeaders,
  githubRestHeaders,
} from "../src/lib/api-config"

describe("GitHub API headers", () => {
  test("sends no API version header to REST and copilot_internal endpoints", () => {
    const restHeaders = githubRestHeaders("github-token")
    const copilotInternalHeaders = githubCopilotInternalHeaders("github-token")

    expect(restHeaders.authorization).toBe("token github-token")
    expect("x-github-api-version" in restHeaders).toBe(false)
    expect(copilotInternalHeaders.authorization).toBe("token github-token")
    expect("x-github-api-version" in copilotInternalHeaders).toBe(false)
  })
})
