// senpi omo-senpi `components/memory/skills-usage-wiring.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: opencode execute.before의 입력과 메모리 ID 컨텍스트를 onToolCall에 넘긴다. 미바인딩 세션 검사는 이 API가 컨텍스트를 요구하므로 제외했다.
import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { readSkillsUsageLedger, skillsUsagePaths } from "../../src/memory/skills-usage-ledger.ts"
import { registerSkillsUsage } from "../../src/memory/skills-usage-wiring.ts"
import { fixture } from "./skills-usage.test-support"

describe("registerSkillsUsage", () => {
  test("#given a read tool and an identity passed separately from the payload #when dispatched then flushed #then the skill ledger records the read", async () => {
    // 준비
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerSkillsUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })

    // 실행
    onToolCall(context, { toolName: "read", input: { path: "skills/foo/SKILL.md" } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()

    // 확인
    const ledger = await readSkillsUsageLedger(skillsUsagePaths(context.identityPaths).ledgerPath)
    expect(ledger.foo).toEqual({ count: 1, lastUsedAt: "2026-01-15T10:00:00.000Z" })
  })

  test("#given a read tool targeting skills/foo/SKILL.md #when dispatched then flushed #then foo.count is 1", async () => {
    // 준비
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerSkillsUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })

    // 실행
    onToolCall(context, { toolName: "read", input: { path: join(repoDir, "skills", "foo", "SKILL.md") } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()

    // 확인
    const ledger = await readSkillsUsageLedger(skillsUsagePaths(context.identityPaths).ledgerPath)
    expect(ledger.foo).toEqual({ count: 1, lastUsedAt: "2026-01-15T10:00:00.000Z" })
  })

  test("#given a read tool targeting notes/facts.md #when dispatched then flushed #then ledger is empty", async () => {
    // 준비
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerSkillsUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })

    // 실행
    onToolCall(context, { toolName: "read", input: { path: join(repoDir, "notes", "facts.md") } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()

    // 확인
    const ledger = await readSkillsUsageLedger(skillsUsagePaths(context.identityPaths).ledgerPath)
    expect(Object.keys(ledger)).toEqual([])
  })

  test("#given a write tool targeting skills/foo/SKILL.md #when dispatched then flushed #then ledger is empty (only read tools tracked)", async () => {
    // 준비
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerSkillsUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })

    // 실행
    onToolCall(context, { toolName: "write", input: { path: join(repoDir, "skills", "foo", "SKILL.md"), content: "new" } })
    const tracker = trackers.get(context.identity)
    await tracker?.flush()

    // 확인
    const ledger = await readSkillsUsageLedger(skillsUsagePaths(context.identityPaths).ledgerPath)
    expect(Object.keys(ledger)).toEqual([])
  })

  test("#given a pending increment and an aborted drain signal #when flushed #then the ledger is never written", async () => {
    // 준비
    const { context, repoDir } = await fixture()
    const { trackers, onToolCall } = registerSkillsUsage({
      resolveCwd: () => repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })
    onToolCall(context, { toolName: "read", input: { path: join(repoDir, "skills", "foo", "SKILL.md") } })
    const tracker = trackers.get(context.identity)
    const aborted = new AbortController()
    aborted.abort()

    // 실행
    await tracker?.flush(aborted.signal)

    // 확인
    const ledger = await readSkillsUsageLedger(skillsUsagePaths(context.identityPaths).ledgerPath)
    expect(Object.keys(ledger)).toHaveLength(0)
  })
})
