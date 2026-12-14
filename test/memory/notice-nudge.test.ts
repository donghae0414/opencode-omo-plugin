import { afterEach, expect, it } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SessionPrompt } from "@opencode/plugin/promise/session"
import { GitMemoryRepo } from "../../src/memory/core/git/repo"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { MEMORY_NOTICE_MARK, MEMORY_NUDGE_METADATA_TOKEN } from "../../src/memory/notice.ts"
import { createMemoryNudge } from "../../src/memory/nudge.ts"
import { registerMemory } from "../../src/memory/register.ts"
import { readSettings } from "../../src/options.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"

const sessionID = "s1" as SessionPrompt["sessionID"]
const sessionStartedAt = "2025-01-01T12:00:00Z"
const outsideMargin = "2025-01-01T10:59:59Z"
const insideMargin = "2025-01-01T11:00:01Z"
const roots: string[] = []
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), "memory-notice-nudge-"))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const dir = temp()
  const git = (args: readonly string[], date = sessionStartedAt) =>
    execFileSync("git", args, {
      cwd: dir,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      stdio: "pipe",
    })
  git(["init", "-q"])
  const commit = (message: string, date?: string) =>
    git(["-c", "user.name=memory", "-c", "user.email=memory@example.test", "commit", "--allow-empty", "-qm", message], date)
  commit("initial commit", "2025-01-01T10:00:00Z")
  const save = ({ session = sessionID, turn, writer = "memory-tool", date }: {
    readonly session?: string; readonly turn: number; readonly writer?: string; readonly date?: string
  }) => commit(`save memory\n\nOmo-Writer: ${writer}\nOmo-Session: ${session}\nOmo-Turn: ${turn}`, date)
  const repo = new GitMemoryRepo({ dir, agentId: "memory" })
  const warnings: unknown[] = []
  const nudge = (enabled = true, sessionStartedAtMs = async () => Date.parse(sessionStartedAt)) => createMemoryNudge({
    settings: () => ({ enabled, everyUserTurns: 2 }),
    userTurns: async () => 10,
    sessionStartedAtMs,
    warn: (error) => { warnings.push(error) },
  })
  return { commit, save, repo, nudge, warnings }
}

it("counts only from the latest memory-tool save of this exact session", async () => {
  // given: 이 세션의 두 저장 뒤에 비슷한 ID와 다른 작성자의 커밋이 있다
  const { save, repo, nudge } = fixture()
  save({ turn: 2 })
  save({ turn: 6 })
  save({ session: "s10", turn: 9 })
  save({ turn: 9, writer: "memory-tool-shadow" })

  // when: 새 인스턴스가 재개한 세션의 저장을 찾는다
  const turns = await nudge().nudgeTurns(repo, sessionID, "memory")

  // then: 정확히 일치하는 최신 저장 turn 6부터 센다
  expect(turns).toBe(4)
})

it("stays quiet when nudges are disabled, even past the threshold", async () => {
  // given: 저장하지 않은 세션이 이미 임계값을 넘었다
  const { nudge, repo } = fixture()
  expect(await nudge().nudgeTurns(repo, sessionID, "memory")).toBe(10)

  // when: nudge를 끈 상태로 검사한다
  const turns = await nudge(false).nudgeTurns(repo, sessionID, "memory")

  // then: 저장 권고를 내지 않는다
  expect(turns).toBeUndefined()
})

it("finds a newly appended save in the HEAD range and carries it past unrelated commits", async () => {
  // given: 첫 검사가 HEAD를 기억했다
  const { commit, save, repo, nudge } = fixture()
  commit("initial scan tip", insideMargin)
  const scanner = nudge()
  expect(await scanner.nudgeTurns(repo, sessionID, "memory")).toBe(10)

  // when: 예전 타임스탬프의 새 저장과 무관한 커밋을 차례로 검사한다
  save({ turn: 7, date: outsideMargin })
  const afterSave = await scanner.nudgeTurns(repo, sessionID, "memory")
  commit("unrelated commit")
  const afterUnrelated = await scanner.nudgeTurns(repo, sessionID, "memory")

  // then: 시각 대신 새 범위를 읽고 그 범위에 저장이 없으면 이전 값을 쓴다
  expect([afterSave, afterUnrelated]).toEqual([3, 3])
})

it("uses the session start minus one hour as the first scan cutoff", async () => {
  // given: 첫 저장은 시작 한 시간보다 먼저, 두 번째는 그 경계 바로 뒤에 있다
  const { save, repo, nudge } = fixture()
  save({ turn: 4, date: outsideMargin })

  // when: 각 HEAD에서 빈 캐시로 검사한다
  const withOldSave = await nudge().nudgeTurns(repo, sessionID, "memory")
  save({ turn: 7, date: insideMargin })
  const withRecentSave = await nudge().nudgeTurns(repo, sessionID, "memory")

  // then: 첫 저장은 제외하지만 한 시간 여유 범위 안의 저장은 찾는다
  expect([withOldSave, withRecentSave]).toEqual([10, 3])
})

it("scans without a cutoff and still nudges when the session start time cannot be read", async () => {
  // given: 세션 시작 한 시간보다 먼저 저장했고, 세션 시작 시각은 읽을 수 없다
  const { save, repo, nudge, warnings } = fixture()
  save({ turn: 4, date: outsideMargin })
  const failure = new Error("session lookup failed")

  // when: 빈 캐시로 첫 검사를 한다
  const turns = await nudge(true, async () => { throw failure }).nudgeTurns(repo, sessionID, "memory")

  // then: `since` 없이 그 저장을 찾아 nudge를 내고, 실패는 경고로 남긴다
  expect(turns).toBe(6)
  expect(warnings).toEqual([failure])
})

it("nudges at the threshold before there is a memory repository", async () => {
  // given: memory는 켜져 있지만 아직 저장소를 만든 적이 없다
  const root = temp()
  const host = createFakeServerContext({ directory: root })
  host.setSession(sessionID, { id: sessionID, time: { created: Date.parse(sessionStartedAt) } } as never)
  const { sessions } = await registerMemory(host.context, readSettings({ memory: { enabled: true, nudge: { every_user_turns: 2 } } }, () => {}).memory, {
    memoryRoot: join(root, "memory"), warn: (error) => { throw error }, log: () => {}, notify: async () => {},
  })
  const bound = await sessions.get(sessionID)
  if (bound === undefined) throw new Error("memory session did not bind")
  expect(existsSync(bound.paths.repo)).toBe(false)
  const prompt = async (messageID: string) => {
    const event = { sessionID, messageID, prompt: { text: "hi" }, delivery: "steer", metadata: undefined as Record<string, unknown> | undefined }
    await host.fire("prompt", event as never)
    return event.metadata?.[MEMORY_NOTICE_MARK]
  }

  // when: 사용자가 두 번 메시지를 보낸다
  const before = await prompt("m1")
  const threshold = await prompt("m2")

  // then: 첫 저장 없이도 임계값에 도달한 메시지에만 nudge를 넣는다
  expect(before).toBeUndefined()
  expect(threshold).toContain(`2 ${MEMORY_NUDGE_METADATA_TOKEN}`)
  expect(existsSync(bound.paths.repo)).toBe(false)
})

it("uses the identity's memory.agents nudge override for the threshold (omo wiring.ts:151-157)", async () => {
  // given: 기본 임계값은 2이고 이 identity의 덮어쓰기는 3이다
  const root = temp()
  const host = createFakeServerContext({ directory: root })
  host.setSession(sessionID, { id: sessionID, time: { created: Date.parse(sessionStartedAt) } } as never)
  const identity = resolveAutoIdentity(root, join(root, "memory")).id
  const memory = readSettings({ memory: { nudge: { every_user_turns: 2 }, agents: { [identity]: { nudge: { every_user_turns: 3 } } } } }, (problem) => { throw new Error(problem) }).memory
  await registerMemory(host.context, memory, { memoryRoot: join(root, "memory"), warn: (error) => { throw error }, log: () => {}, notify: async () => {} })
  const prompt = async (messageID: string) => {
    const event = { sessionID, messageID, prompt: { text: "hi" }, delivery: "steer", metadata: undefined as Record<string, unknown> | undefined }
    await host.fire("prompt", event as never)
    return event.metadata?.[MEMORY_NOTICE_MARK]
  }

  // when
  const notices = [await prompt("m1"), await prompt("m2"), await prompt("m3")]

  // then
  expect(notices.slice(0, 2)).toEqual([undefined, undefined])
  expect(notices[2]).toContain(`3 ${MEMORY_NUDGE_METADATA_TOKEN}`)
})
