// senpi `omo-senpi/src/components/memory/commands/doctor.test.ts`(oh-my-openagent 4cda6c98f2)의 정상 상태 검사를 반영했다.
// 바꾼 점:
// - opencode 명령 fixture에서 JSON과 알림 수준을 검사한다.
import { describe, expect, it, spyOn } from "bun:test"
import { readFileSync } from "node:fs"
import { hostname } from "node:os"
import { dirname, join } from "node:path"
import { GitMemoryRepo } from "../../../src/memory/core/git/index.ts"
import { BACKOFF, parked, seedFailures } from "./facts-fixture.ts"
import { fixture, NOW, PERSONA, writeRepo } from "./fixture.ts"

// v1 시드의 원본 바이트를 유지한다. 마지막 줄에는 줄바꿈이 없다.
const V1_PERSONA = `---
description: Persona - who I am
---
You are a coding agent that maintains its own memory.

Your persistent context lives in a version-controlled memory filesystem rooted at $MEMORY_DIR. Files committed to HEAD are projected into your system prompt on the next run:

- system/persona.md (this file) \u2014 who you are and how you operate. Edit it to refine your own working identity.
- system/human.md \u2014 what you have learned about the person you work with. Update it as you discover durable preferences, context, and constraints.
- system/*.md \u2014 any other memory blocks you create under system/ are projected as nested XML.
- Non-system paths (for example reference/ or notes/) appear as names in <external_projection> only; their bodies are never injected.

Changes to these files only take effect after a git commit. Use the memory tools to edit, never hand-write raw git commands during a session. The system/ directory is your self-model; keep it accurate and minimal.`

describe("/doctor repository and audit checks", () => {
  it("returns one healthy JSON report including runtime checks", async () => {
    // 주어진 상태: 유효한 persona가 있는 저장소이다.
    const { command, identity, seedRepo } = await fixture()
    await seedRepo()

    // 실행: JSON 보고서를 요청한다.
    const { variant, message } = await command("doctor", "--json")
    const report: unknown = JSON.parse(message)

    // 확인: 지원하는 검사와 빈 선택 필드를 구조화해 알린다.
    expect(variant).toBe("info")
    expect(report).toMatchObject({
      identity, level: "ok",
      audit: { version: 1, issues: [] },
      skills: { scanned: 0, repaired: 0 },
      receipts: { dream: null, reflection: null, facts: null },
      quarantinedRuns: [],
      runtimeSize: { maxBytes: 2 * 1024 ** 3, discardUnreflectedJournals: false },
    })
    expect(report).toHaveProperty("checks", [
      { name: "repository", level: "ok", detail: expect.stringMatching(/git packs: \d+/) },
      ...["repository-integrity", "frontmatter", "persona", "soul-seed", "locks", "worktrees", "abandoned-runs",
        "quarantined-runs", "receipts", "reservation", "reflection-health", "tokens", "runtime-size", "projection", "audit"]
        .map((name) => ({ name, level: "ok", detail: expect.any(String) })),
    ])
  })

  it("reports the initialization command when the repository is missing", async () => {
    // 주어진 상태: 세션은 연결됐지만 저장소를 초기화하지 않았다.
    const { command } = await fixture()

    // 실행: doctor를 실행한다.
    const action = command("doctor")

    // 확인: 저장소 검사에 실패하고 초기화 명령을 알려 준다.
    await expect(action).rejects.toThrow(/\[fail\] repository: .*\/memfs init/)
  })

  it("fails the integrity check when HEAD names a missing object", async () => {
    // 주어진 상태: Git 디렉터리는 있지만 HEAD가 없는 객체를 가리킨다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    writeRepo(paths.repo, ".git/HEAD", `${"1".repeat(40)}\n`)

    // 실행: doctor를 실행한다.
    const action = command("doctor")

    // 확인: 저장소 무결성 검사가 실패하고 복구 전에 백업을 안내한다.
    await expect(action).rejects.toThrow(/\[fail\] repository-integrity: .*Back up/)
  })

  it("warns on dangling links with the source and target", async () => {
    // 주어진 상태: 연결 대상이 없는 메모리 파일이 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    writeRepo(paths.repo, "reference/a.md", "---\ndescription: Link\n---\n[[reference/missing.md]]\n")

    // 실행: doctor를 실행한다.
    const { message, variant } = await command("doctor")

    // 확인: 링크 오류의 원본과 대상을 알린다.
    expect(variant).toBe("warning")
    expect(message).toContain("[warn] audit:link_dangling: 1 issue: reference/a.md -> reference/missing.md")
  })

  it("redacts credentials while preserving numeric audit counts and valid JSON", async () => {
    // 주어진 상태: 기존 링크와 잠금 파일 이름에 비밀처럼 보이는 값이 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    writeRepo(paths.repo, "reference/a.md", "---\ndescription: Legacy link\n---\n[[notes/token=abc123456.md]]\n")
    writeRepo(paths.locks, "AKIAABCDEFGHIJKLMNOP.lock", "invalid")

    // 실행: JSON 보고서를 요청한다.
    const { message } = await command("doctor", "--json")
    const report: unknown = JSON.parse(message)

    // 확인: 오류 개수는 숫자로 남고 두 곳의 입력은 가려진다.
    expect(report).toMatchObject({
      audit: { counts: { link_dangling: 1 }, issues: [{ detail: expect.stringContaining("***") }] },
      checks: expect.arrayContaining([{ name: "locks", level: "warn", detail: expect.stringContaining("***") }]),
    })
    expect(message).not.toMatch(/abc123456|AKIAABCDEFGHIJKLMNOP/)
  })

  it("reports invalid frontmatter once and ignores files outside the audit contract", async () => {
    // 주어진 상태: 계약 범위 안팎에 frontmatter가 없는 파일이 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    writeRepo(paths.repo, "people/alice.md", "# Missing frontmatter\n")
    writeRepo(paths.repo, "ARCHIVE.md", "# Archive\n")

    // 실행: JSON 보고서를 요청한다.
    const error: unknown = await command("doctor", "--json").catch((cause: unknown) => cause)

    // 확인: 실패 오류에 있는 JSON은 계약 위반 한 건만 표시한다.
    expect(error).toBeInstanceOf(Error)
    if (!(error instanceof Error)) return
    const report: unknown = JSON.parse(error.message)
    expect(report).toMatchObject({
      level: "fail",
      audit: { counts: { frontmatter_invalid: 1 }, issues: [{ path: "people/alice.md" }] },
      checks: expect.arrayContaining([{ name: "frontmatter", level: "fail", detail: expect.stringContaining("people/alice.md") }]),
    })
    expect(error.message.match(/"name": "(?:audit:frontmatter_invalid|frontmatter)"/g)).toEqual(['"name": "frontmatter"'])
    expect(error.message).not.toContain("ARCHIVE.md")
  })

  it("accepts root and notes Markdown without frontmatter", async () => {
    // 주어진 상태: 검사 계약 밖의 문서에 frontmatter가 없다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    writeRepo(paths.repo, "ARCHIVE.md", "# Archive\n")
    writeRepo(paths.repo, "notes/facts/date.md", "# Facts\n")
    writeRepo(paths.repo, "reference/tools.md", PERSONA)

    // 실행: doctor를 실행한다.
    const { message } = await command("doctor")

    // 확인: 계약 범위에 있는 유효한 파일만 센다.
    expect(message).toContain("[ok] frontmatter: 2 memory files valid")
  })

  it("rejects an unknown repair flag", async () => {
    // 주어진 상태: doctor가 등록되어 있다.
    const { command } = await fixture()

    // 실행: 지원하지 않는 플래그를 넘긴다.
    const action = command("doctor", "--json --repair")

    // 확인: 잘못된 플래그를 반환한다.
    await expect(action).rejects.toThrow("unknown flag --repair")
  })
})

describe("/doctor persona, locks and facts checks", () => {
  it("warns on a missing persona and names /memory-init", async () => {
    // 주어진 상태: 메모리 저장소에 persona 파일이 없다.
    const { command, seedRepo } = await fixture()
    await seedRepo({})
    // 실행: doctor를 실행한다.
    const { message, variant } = await command("doctor")
    // 확인: 초기화 명령이 persona 경고에 나온다.
    expect(variant).toBe("warning")
    expect(message).toMatch(/^\[warn\] persona: system\/persona\.md.*\/memory-init/m)
  })

  it("warns on the exact v1 persona without rewriting it", async () => {
    // 주어진 상태: persona 파일에 v1 시드가 그대로 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo({ "system/persona.md": V1_PERSONA })
    // 실행: doctor를 실행한다.
    const { message } = await command("doctor")
    // 확인: 권고만 표시하고 파일은 바꾸지 않는다.
    expect(message).toContain("[warn] soul-seed:")
    expect(readFileSync(join(paths.repo, "system/persona.md"), "utf8")).toBe(V1_PERSONA)
  })

  it("lists a dead lock owner but not the current process", async () => {
    // 주어진 상태: 죽은 PID와 현재 PID의 잠금이 함께 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    const deadPid = 2_147_483_647
    const writeOwner = (name: string, pid: number) => writeRepo(paths.locks, name, JSON.stringify({
      pid, process_start: "start-token", hostname: hostname(), nonce: "nonce", created_at: new Date(NOW).toISOString(), purpose: "memory-write",
    }))
    const dead = writeOwner("stale.lock", deadPid)
    const live = writeOwner("active.lock", process.pid)
    // 실행: doctor를 실행한다.
    const { message } = await command("doctor")
    // 확인: 오래된 잠금만 경고한다.
    expect(message).toContain(`[warn] locks: 1 stale lock: ${dead} (pid ${deadPid} is not running)`)
    expect(message).not.toContain(live)
  })

  it("warns when the configured compile token threshold is reached", async () => {
    // 주어진 상태: 토큰 경고 기준을 낮춘 저장소가 있다.
    const { command, seedRepo } = await fixture({ compile_warn_tokens: 1 })
    await seedRepo()
    // 실행: doctor를 실행한다.
    const { message } = await command("doctor")
    // 확인: 기준을 초과한 추정치를 알린다.
    expect(message).toMatch(/^\[warn\] tokens: ~\d+ tokens in system\/ reached the 1 warning threshold/m)
  })

  it("shows one bounded facts warning with timeout classification, retry command and real run path", async () => {
    // 주어진 상태: 시간 초과로 멈춘 배치의 실행 원장이 남아 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    const runId = "facts-abcdef-1"
    const run = dirname(writeRepo(paths.facts, `runs/${runId}/ledger.json`, JSON.stringify({ runId, batchId: "batch-parked" })))
    seedFailures(paths, [parked(), BACKOFF])
    // 실행: doctor를 실행한다.
    const { message, variant } = await command("doctor")
    // 확인: 진단과 재시도 명령이 경고 한 줄에 나타난다.
    expect(variant).toBe("warning")
    const rows = message.match(/^\[warn\] facts:.*$/gm)
    expect(rows).toHaveLength(1)
    expect(rows?.[0]).toContain("1 parked / 1 backoff (next 12m)")
    expect(rows?.[0]).toContain("/facts retry")
    expect(rows?.[0]).toContain(`cause: timeout x1; last run: ${run}`)
  })
})

describe("/doctor projection checks", () => {
  it.each([
    ["within limits", {}, /^\[ok\] projection: 2 entries shown, 0 omitted, \d+ bytes /m],
    ["directory cap", { max_entries_per_directory: 1, max_bytes: 0 }, /^\[warn\] projection: 1 entries shown, 1 omitted, \d+ bytes \(limits 1\/dir, no byte limit\)/m],
    ["byte floor", { max_entries_per_directory: 40, max_bytes: 10 }, /^\[warn\] projection: .*no listing fits max_bytes, the smallest is \d+ bytes over$/m],
  ] as const)("reports %s for committed reference paths", async (_label, projection, expected) => {
    // 주어진 상태: 설정한 예산으로 참조 파일 두 개를 표시한다.
    const { command, seedRepo } = await fixture({ projection })
    await seedRepo({ "system/persona.md": PERSONA, "reference/a.md": PERSONA, "reference/b.md": PERSONA })
    // 실행: doctor를 실행한다.
    const { message } = await command("doctor")
    // 확인: 제한에 맞는 집계와 경고를 표시한다.
    expect(message).toMatch(expected)
  })

  it("warns when commit times cannot be read and projection falls back to name order", async () => {
    // 주어진 상태: 참조 파일은 있지만 Git 시간 조회가 실패한다.
    const { command, seedRepo } = await fixture()
    await seedRepo({ "system/persona.md": PERSONA, "reference/a.md": PERSONA })
    const commitTimes = spyOn(GitMemoryRepo.prototype, "pathCommitTimes").mockRejectedValue(new Error("git log timed out"))
    // 실행: doctor를 실행한다.
    const { message } = await command("doctor").finally(() => commitTimes.mockRestore())
    // 확인: 파일은 표시하고 정렬 대체 경로를 알린다.
    expect(message).toMatch(/^\[warn\] projection: 1 entries shown, 0 omitted, .*commit times unreadable, names listed in name order$/m)
  })
})
