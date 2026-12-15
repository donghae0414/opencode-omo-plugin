// senpi omo-senpi `components/memory/skills-usage-ledger.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { describe, expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import { readSkillsUsageLedger } from "../../src/memory/skills-usage-ledger.ts"
import { fixture } from "./skills-usage.test-support"

describe("readSkillsUsageLedger", () => {
  test("#given a missing ledger file #when read #then returns empty object", async () => {
    // 준비
    const { paths } = await fixture()

    // 실행
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)

    // 확인
    expect(ledger).toEqual({})
  })

  test("#given a ledger with valid entries #when read #then returns parsed entries", async () => {
    // 준비
    const { paths } = await fixture()
    await writeFile(paths.ledgerPath, JSON.stringify({ foo: { count: 3, lastUsedAt: "2026-01-15T10:00:00Z" } }), "utf8")

    // 실행
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)

    // 확인
    expect(ledger).toEqual({ foo: { count: 3, lastUsedAt: "2026-01-15T10:00:00Z" } })
  })

  test("#given a corrupted ledger file #when read #then returns empty object (write never blocks or fails the tool)", async () => {
    // 준비
    const { paths } = await fixture()
    await writeFile(paths.ledgerPath, "not json {{{", "utf8")

    // 실행
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)

    // 확인
    expect(ledger).toEqual({})
  })
})
