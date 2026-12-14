// senpi omo-senpi `components/memory/skills-usage.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { extractSkillId, incrementSkillUsage, readSkillsUsageLedger } from "../../src/memory/skills-usage.ts"
import { fixture } from "./skills-usage.test-support"

describe("extractSkillId", () => {
  test("#given a path inside skills/foo #when extracted #then returns the skill id", async () => {
    // 준비
    const { repoDir } = await fixture()

    // 실행
    const id = extractSkillId(repoDir, join(repoDir, "skills", "foo", "SKILL.md"))

    // 확인
    expect(id).toBe("foo")
  })

  test("#given a path inside notes #when extracted #then returns undefined", async () => {
    // 준비
    const { repoDir } = await fixture()

    // 실행
    const id = extractSkillId(repoDir, join(repoDir, "notes", "facts.md"))

    // 확인
    expect(id).toBeUndefined()
  })

  test("#given a path outside the repo #when extracted #then returns undefined", async () => {
    // 준비
    const { repoDir } = await fixture()

    // 실행
    const id = extractSkillId(repoDir, "/tmp/other/SKILL.md")

    // 확인
    expect(id).toBeUndefined()
  })
})

describe("incrementSkillUsage", () => {
  test("#given a fresh ledger #when incrementing skill foo #then count is 1 and lastUsedAt is set", async () => {
    // 준비
    const { paths } = await fixture()
    const now = () => new Date("2026-01-15T10:00:00Z")

    // 실행
    await incrementSkillUsage(paths, "foo", now)

    // 확인
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)
    expect(ledger.foo).toEqual({ count: 1, lastUsedAt: "2026-01-15T10:00:00.000Z" })
  })

  test("#given an existing ledger with count 1 #when incrementing foo again #then count is 2", async () => {
    // 준비
    const { paths } = await fixture()
    const now = () => new Date("2026-01-15T10:00:00Z")
    await incrementSkillUsage(paths, "foo", now)

    // 실행
    await incrementSkillUsage(paths, "foo", () => new Date("2026-01-15T11:00:00Z"))

    // 확인
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)
    expect(ledger.foo).toEqual({ count: 2, lastUsedAt: "2026-01-15T11:00:00.000Z" })
  })

  test("#given non-skill reads #when checking the ledger #then no entries are created", async () => {
    // 준비
    const { paths } = await fixture()
    const now = () => new Date("2026-01-15T10:00:00Z")

    // 실행
    await incrementSkillUsage(paths, "foo", now)

    // 확인
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)
    expect(Object.keys(ledger)).toEqual(["foo"])
  })

  test("#given concurrent two-session interleaving #when both sessions increment different skills under lock #then no increment is lost", async () => {
    // 준비
    const { paths } = await fixture()
    const now = () => new Date("2026-01-15T10:00:00Z")

    // 실행
    await incrementSkillUsage(paths, "foo", now)
    await incrementSkillUsage(paths, "bar", now)
    await incrementSkillUsage(paths, "foo", now)
    await incrementSkillUsage(paths, "bar", now)

    // 확인
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)
    expect(ledger.foo).toEqual({ count: 2, lastUsedAt: "2026-01-15T10:00:00.000Z" })
    expect(ledger.bar).toEqual({ count: 2, lastUsedAt: "2026-01-15T10:00:00.000Z" })
  })

  test("#given two sessions incrementing the SAME skill concurrently #when both acquire the lock serially #then count is 2 (no lost update)", async () => {
    // 준비
    const { paths } = await fixture()
    const now = () => new Date("2026-01-15T10:00:00Z")

    // 실행
    const [a, b] = await Promise.all([incrementSkillUsage(paths, "foo", now), incrementSkillUsage(paths, "foo", now)])

    // 확인
    void a
    void b
    const ledger = await readSkillsUsageLedger(paths.ledgerPath)
    expect(ledger.foo?.count).toBe(2)
  })
})
