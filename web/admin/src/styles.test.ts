import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, test } from "vitest"

const styles = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8")

function getLastRule(selector: string): string {
  const escaped = selector.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
  const matches = [
    ...styles.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "g")),
  ]

  return matches.at(-1)?.[1] ?? ""
}

describe("customer portal theme", () => {
  test("keeps account Credits progress visible", () => {
    expect(getLastRule(".account-usage-fill")).toContain("display: block")
    expect(styles).toContain(".account-usage-fill.warning")
    expect(styles).toContain(".account-usage-fill.critical")
  })

  test("keeps account usage in document flow when the window narrows", () => {
    expect(styles).toContain(".account-usage {\n  position: static")
    expect(styles).toContain(".account-item {\n  display: grid")
    expect(styles).toContain("grid-template-columns: minmax(0, 1fr);")
  })

  test("uses a compact account card grid", () => {
    expect(styles).toContain(
      "grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));",
    )
    expect(styles).toContain('"identity actions"')
  })

  test.each([".settings-section", ".mapping-table", ".manual-section"])(
    "uses the light portal surface for %s",
    (selector) => {
      expect(getLastRule(selector)).toContain("background: var(--bg-surface)")
    },
  )
})
