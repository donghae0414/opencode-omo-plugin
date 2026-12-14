// senpi omo-senpi `components/memory/skills-usage-tracker.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { readSkillsUsageLedger } from "../../src/memory/skills-usage-ledger.ts"
import { SkillsUsageTracker } from "../../src/memory/skills-usage-tracker.ts"
import { fixture } from "./skills-usage.test-support"

describe("SkillsUsageTracker", () => {
  test("#given a read of skills/foo/SKILL.md #when recordRead is called then flushed #then foo.count is 1", async () => {
    // 준비
    const { repoDir, paths } = await fixture()
    const tracker = new SkillsUsageTracker({
      paths,
      repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })

    // 실행
    tracker.recordRead(join(repoDir, "skills", "foo", "SKILL.md"))
    await tracker.flush()

    // 확인
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)
    expect(ledger.foo).toEqual({ count: 1, lastUsedAt: "2026-01-15T10:00:00.000Z" })
  })

  test("#given a non-skill read #when recordRead is called then flushed #then ledger is empty", async () => {
    // 준비
    const { repoDir, paths } = await fixture()
    const tracker = new SkillsUsageTracker({
      paths,
      repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })

    // 실행
    tracker.recordRead(join(repoDir, "notes", "facts.md"))
    await tracker.flush()

    // 확인
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)
    expect(Object.keys(ledger)).toEqual([])
  })

  test("#given multiple reads of the same skill before flush #when flushed #then count reflects all reads", async () => {
    // 준비
    const { repoDir, paths } = await fixture()
    const tracker = new SkillsUsageTracker({
      paths,
      repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })

    // 실행
    tracker.recordRead(join(repoDir, "skills", "foo", "SKILL.md"))
    tracker.recordRead(join(repoDir, "skills", "foo", "SKILL.md"))
    tracker.recordRead(join(repoDir, "skills", "foo", "SKILL.md"))
    await tracker.flush()

    // 확인
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)
    expect(ledger.foo?.count).toBe(3)
  })

  test("#given reads of multiple skills #when flushed #then all skills are present", async () => {
    // 준비
    const { repoDir, paths } = await fixture()
    const tracker = new SkillsUsageTracker({
      paths,
      repoDir,
      now: () => new Date("2026-01-15T10:00:00Z"),
    })

    // 실행
    tracker.recordRead(join(repoDir, "skills", "foo", "SKILL.md"))
    tracker.recordRead(join(repoDir, "skills", "bar", "SKILL.md"))
    tracker.recordRead(join(repoDir, "skills", "foo", "SKILL.md"))
    await tracker.flush()

    // 확인
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)
    expect(ledger.foo?.count).toBe(2)
    expect(ledger.bar?.count).toBe(1)
  })
})
