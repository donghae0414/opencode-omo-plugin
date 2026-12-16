// omo 원본 omo-senpi `components/memory/palace/generator.test.ts:1-145`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: 플러그인 import와 공통 HTML 파서를 쓴다.
import { describe, expect, test } from "bun:test"
import { readFile, stat } from "node:fs/promises"
import { dirname } from "node:path"

import { generatePalaceHtml } from "../../../src/memory/palace/generator"
import { INJECTION_PAYLOAD, commitPalaceFile, createPalaceFixture, inlineJson } from "./palace.test-support"

function section(data: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = data[key]
  if (value === null || typeof value !== "object") throw new Error(`palace data missing ${key}`)
  return value as Record<string, unknown>
}

describe("palace generator machine gate", () => {
  test("#given a fixture memory repo #when the palace is generated #then inline data pins the persona entry, HEAD sha and identity metadata", async () => {
    const fixture = await createPalaceFixture()

    const result = await generatePalaceHtml(fixture.context, { now: () => new Date("2026-08-09T12:00:00.000Z") })
    const html = await readFile(result.path, "utf8")
    const data = inlineJson(html)

    const core = section(data, "core").entries
    expect(Array.isArray(core)).toBe(true)
    expect(JSON.stringify(core)).toContain("system/persona.md")
    const metadata = section(data, "metadata")
    expect(metadata.identity).toBe(fixture.identity)
    expect(metadata.headSha).toBe(fixture.head)
    expect(metadata.recompiledAt).toBe("2026-08-09T12:00:00.000Z")
    expect(html).toContain(fixture.head)
  }, 30_000)

  test("#given the default people gate #when the palace markup is parsed #then every tab has a matching panel", async () => {
    const fixture = await createPalaceFixture()

    const result = await generatePalaceHtml(fixture.context)
    const html = await readFile(result.path, "utf8")

    const tabs = [...html.matchAll(/data-tab="([a-z]+)"/g)].map((match) => match[1])
    expect(tabs).toEqual(["core", "external", "history", "reflection", "people"])
    for (const tab of tabs) expect(html).toContain(`id="panel-${tab}"`)
  }, 30_000)

  test("#given people collection disabled #when the palace markup is parsed #then only the four always-on tabs remain", async () => {
    const fixture = await createPalaceFixture()

    const result = await generatePalaceHtml(fixture.context, {
      people: { enabled: false, limits: { maxEntries: 40, maxEntryChars: 200 } },
    })
    const html = await readFile(result.path, "utf8")

    const tabs = [...html.matchAll(/data-tab="([a-z]+)"/g)].map((match) => match[1])
    expect(tabs).toEqual(["core", "external", "history", "reflection"])
    for (const tab of tabs) expect(html).toContain(`id="panel-${tab}"`)
  }, 30_000)

  test("#given the viewers runtime directory #when the palace is written #then the file is 0600 inside a 0700 directory", async () => {
    const fixture = await createPalaceFixture()

    const result = await generatePalaceHtml(fixture.context)

    expect(result.path).toMatch(/[\\/]viewers[\\/]palace-[0-9TZ-]+\.html$/)
    if (process.platform !== "win32") {
      expect((await stat(result.path)).mode & 0o777).toBe(0o600)
      expect((await stat(dirname(result.path))).mode & 0o777).toBe(0o700)
    }
  }, 30_000)

  test("#given memory content carrying a script-breakout payload #when the palace is generated #then the raw payload never appears and the escaped form does", async () => {
    const fixture = await createPalaceFixture({ injection: true })

    const result = await generatePalaceHtml(fixture.context)
    const html = await readFile(result.path, "utf8")

    expect(html).not.toContain(INJECTION_PAYLOAD)
    expect(html).not.toContain("</script><img")
    // `<`를 이스케이프하면 JSON에서 스크립트를 닫을 수 없다.
    expect(html.indexOf("</script", html.indexOf('id="omo-palace-data"'))).toBe(html.indexOf("</script>\n<script>"))
    expect(html).toContain("\\u003c/script>\\u003cimg src=x onerror=alert(1)>")
    expect(JSON.stringify(inlineJson(html))).toContain(INJECTION_PAYLOAD)
  }, 30_000)

  test("#given line-separator characters in memory content #when the palace is generated #then U+2028 and U+2029 are escaped in the inline payload", async () => {
    const fixture = await createPalaceFixture()
    await commitPalaceFile(
      fixture,
      "system/separators.md",
      "---\ndescription: separators\n---\n\nline\u2028break\u2029paragraph\n",
      "chore: add separator fixture",
    )

    const result = await generatePalaceHtml(fixture.context)
    const html = await readFile(result.path, "utf8")

    expect(html).not.toContain("\u2028")
    expect(html).not.toContain("\u2029")
    expect(html).toContain("\\u2028")
    expect(html).toContain("\\u2029")
  }, 30_000)

  test("#given a self-contained requirement #when the palace html is inspected #then it references no external fonts or CDNs", async () => {
    const fixture = await createPalaceFixture()

    const result = await generatePalaceHtml(fixture.context)
    const html = await readFile(result.path, "utf8")

    expect(html).not.toContain("http://")
    expect(html).not.toContain("https://")
    expect(html).not.toContain("@import")
    expect(html).not.toContain("<link")
  }, 30_000)

  test("#given a committed binary asset #when the palace is generated #then the external tab lists name and size but no binary body", async () => {
    const fixture = await createPalaceFixture()

    const result = await generatePalaceHtml(fixture.context)
    const html = await readFile(result.path, "utf8")
    const external = section(inlineJson(html), "external").entries

    expect(Array.isArray(external)).toBe(true)
    const binary = (external as Array<Record<string, unknown>>).find((entry) => entry.path === "reference/logo.png")
    expect(binary?.binary).toBe(true)
    expect(binary?.byteSize).toBe(12)
    expect(binary?.body).toBeUndefined()
    expect(html).not.toContain("\\u0089PNG")
  }, 30_000)
})
