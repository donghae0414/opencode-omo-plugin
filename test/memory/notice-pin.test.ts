import { afterEach, expect, it } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"
import { GitMemoryRepo } from "../../src/memory/core/git/repo"
import { createMemoryNotice, MEMORY_NOTICE_MARK, renderMemoryNotice } from "../../src/memory/notice.ts"
import { createMemoryProjection } from "../../src/memory/projection.ts"
import { createMemorySessions } from "../../src/memory/sessions.ts"
import { readSettings } from "../../src/options.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"

const sessionID = "s1" as SessionPrompt["sessionID"]
const pinKey = `memory-pin:${sessionID}`
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "memory-notice-pin-"))
  roots.push(root)
  const host = createFakeServerContext({ directory: root })
  const { storage, session } = host.context
  const settings = readSettings({}, () => {}).memory
  const clock = { now: 1_000 }
  const now = () => clock.now
  const log = () => {}
  const warn = (error: unknown): never => { throw error }
  const sessions = createMemorySessions({ storage, settings, directory: root, memoryRoot: join(root, "memory"), now, log, oneShot: async () => false })
  const bound = await sessions.get(sessionID)
  if (bound === undefined) throw new Error("memory session did not bind")
  const repo = new GitMemoryRepo({ dir: bound.paths.repo, agentId: bound.identity })
  const initial = await repo.init()
  const commit = async (name: string, body: string, frontmatter = "") => {
    const path = `system/${name}.md`
    mkdirSync(join(repo.dir, "system"), { recursive: true })
    writeFileSync(join(repo.dir, path), `---\ndescription: ${name}\n${frontmatter}---\n${body}\n`)
    return (await repo.commitWrite([path], "write from elsewhere\n\nOmo-Session: s2", {
      agentId: bound.identity, authorName: bound.identity,
    })).sha
  }
  const projectionDeps = { sessions, session, storage, settings, now, warn }
  const projection = createMemoryProjection(projectionDeps)
  const noticeDeps = { sessions, settings, projection, log, warn, notify: async () => {}, nudge: { nudgeTurns: async () => undefined } }
  const compact = () => {
    host.setMessages(sessionID, [{
      id: "msg_compacted", type: "compaction", status: "completed", reason: "auto", summary: "s", time: { created: now() },
    }] as never)
  }
  const stored = () => storage.get(pinKey)
  return { clock, repo, initial, commit, compact, stored, projection, projectionDeps, noticeDeps }
}

async function prompt(notice: ReturnType<typeof createMemoryNotice>) {
  const event: Pick<SessionPrompt, "sessionID" | "metadata"> = { sessionID }
  await notice.prompt(event)
  return event.metadata?.[MEMORY_NOTICE_MARK]
}

it("re-pins after compaction without announcing the absorbed change on the re-pin turn", async () => {
  // given: 고정 뒤 다른 세션이 기록했다
  const f = await fixture()
  const notice = createMemoryNotice(f.noticeDeps)
  await prompt(notice)
  const head = await f.commit("absorbed", "before compaction")
  f.compact()

  // when: 압축 뒤 첫 사용자 메시지를 받는다
  const announced = await prompt(notice)

  // then: 최신 내용을 고정했지만 변경 줄을 넣지 않는다
  expect(announced).toBeUndefined()
  expect(await f.stored()).toMatchObject({ revision: head, noticedThrough: head, compactionId: "msg_compacted" })
})

it("applies /recompile refresh to an older pin re-read from storage", async () => {
  // given: 새 projection이 이전 인스턴스의 고정을 저장소에서 읽는다
  const f = await fixture()
  await f.projection.advance(sessionID)
  const head = await f.commit("recompile", "after the original pin")
  const resumed = createMemoryProjection(f.projectionDeps)
  f.clock.now = 2_000
  resumed.refresh()

  // when: 저장된 세션을 다시 연다
  const turn = await resumed.advance(sessionID)

  // then: 예전 고정 시각이 갱신 요청보다 이르면 HEAD를 고정한다
  expect(turn).toEqual({ revision: head, expired: [] })
  expect(await f.stored()).toMatchObject({ revision: head, noticedThrough: head, pinnedAtMs: 2_000 })
})

it("re-pins a resumed session when the pinned commit is gone", async () => {
  // given: 고정했던 커밋은 이력을 고친 뒤 제거됐다
  const f = await fixture()
  const old = await f.commit("old", "old history")
  await f.projection.advance(sessionID)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: f.repo.dir, encoding: "utf8" }).trim()
  git("reset", "--hard", f.initial)
  const head = await f.commit("new", "rewritten history")
  git("reflog", "expire", "--expire=now", "--all")
  git("prune", "--expire=now")
  expect(await f.repo.lsTree(old).then(() => true, () => false)).toBe(false)

  // when: 새 인스턴스에서 저장된 세션을 연다
  const turn = await createMemoryProjection(f.projectionDeps).advance(sessionID)

  // then: 없는 커밋과 비교하지 않고 현재 HEAD를 고정한다
  expect(turn).toEqual({ revision: head, expired: [] })
  expect(await f.stored()).toMatchObject({ revision: head, noticedThrough: head })
})

it("uses the pinned revision as the change cursor for legacy #17/#19 records", async () => {
  // given: #17·#19의 기록에는 noticedThrough가 없다
  const f = await fixture()
  const pinned = await f.commit("already-pinned", "present when pinned")
  await f.projectionDeps.storage.set(pinKey, { version: 1, sessionId: sessionID, revision: pinned, compactionId: null, pinnedAtMs: 1_000 })
  const head = await f.commit("added-later", "new to this session")

  // when: 옛 기록으로 다음 사용자 메시지를 받는다
  const turn = await f.projection.advance(sessionID)

  // then: 고정 뒤의 변경만 찾고 알린 지점을 저장한다
  expect(turn?.changes?.added).toEqual(["system/added-later.md"])
  expect(await f.stored()).toMatchObject({ revision: pinned, noticedThrough: head })
})

it("re-pins on a synthetic context without consuming changes for the next prompt", async () => {
  // given: 합성 요청이 압축 뒤 가장 먼저 실행된다
  const f = await fixture()
  const notice = createMemoryNotice(f.noticeDeps)
  await prompt(notice)
  const pinned = await f.commit("compacted", "content at compaction")
  f.compact()
  const event: Pick<SessionContext, "sessionID" | "system" | "tools" | "messages"> = {
    sessionID, system: [], tools: {}, messages: [{ role: "user", content: [{ type: "text", text: "synthetic" }] }],
  }

  // when: 합성 요청으로 고정한 뒤 추가 변경이 생기고, 합성 요청이 한 번 더 실행된다
  await f.projection.context(event)
  notice.context(event)
  const storedAtCompaction = await f.stored()
  await f.commit("after-context", "content after compaction")
  await f.projection.context(event)
  notice.context(event)
  const announced = await prompt(notice)

  // then: 합성 요청에는 notice가 없고 다음 사용자 메시지에만 새 경로가 있다
  expect(storedAtCompaction).toMatchObject({ revision: pinned, noticedThrough: pinned })
  expect(event.messages).toHaveLength(1)
  expect(announced).toContain("system/after-context.md")
  expect(announced).not.toContain("system/compacted.md")
})

it("keeps change notices when the nudge input fails", async () => {
  // given: nudge 입력만 실패하고 다른 세션의 변경이 있다
  const f = await fixture()
  await f.projection.advance(sessionID)
  await f.commit("still-visible", "a change to report")
  const error = new Error("nudge read failed")
  const warnings: unknown[] = []
  const notice = createMemoryNotice({
    ...f.noticeDeps,
    warn: (warning) => void warnings.push(warning),
    nudge: { nudgeTurns: async () => { throw error } },
  })

  // when: 사용자 메시지의 notice를 구성한다
  const announced = await prompt(notice)

  // then: 실패를 경고하고 나머지 입력으로 notice를 만든다
  expect(announced).toContain("system/still-visible.md")
  expect(warnings).toEqual([error])
})

it("announces an expired path once, while the pinned block keeps its bytes", async () => {
  // given: 만료 전에 해당 파일을 고정한다
  const f = await fixture()
  await f.commit("outage", "provider is down", "expires: 1970-01-01T00:00:05Z\n")
  const notice = createMemoryNotice(f.noticeDeps)
  const context = async () => {
    const event: Pick<SessionContext, "sessionID" | "system" | "tools"> = { sessionID, system: [], tools: {} }
    await f.projection.context(event)
    return event.system
  }
  const before = await context()

  // when: 만료 뒤에 사용자 메시지를 두 번 받는다
  f.clock.now = 6_000
  const expired = await prompt(notice)
  const repeated = await prompt(notice)

  // then: 모델에 파일 만료를 한 번만 알리고 고정한 내용은 바꾸지 않는다
  expect(before).toContainEqual(expect.objectContaining({ text: expect.stringContaining("provider is down") }))
  expect(expired).toContain("system/outage.md")
  expect(repeated).toBeUndefined()
  expect(await context()).toEqual(before)
})

it("limits change and expiry lines to 20 paths each", () => {
  // given: 변경 두 그룹과 만료에 각각 표시 한도보다 많은 파일이 있다
  const paths = (group: string, count: number) => Array.from({ length: count }, (_, index) => `system/${group}-${index}.md`)
  const added = paths("added", 19)
  const updated = paths("updated", 4)
  const expired = paths("expired", 22)

  // when: 하나의 notice에 변경과 만료를 렌더링한다
  const notice = renderMemoryNotice({ nudgeTurns: undefined, soulNotice: undefined, flaggedAgreements: [], turn: {
    revision: null, changes: { added, updated, removed: [] }, expired: expired.map((path) => ({ path, expiresAtMs: 2_000 })),
  } })

  // then: 변경 그룹은 한도를 공유하고 만료는 별도 한도와 생략 개수를 쓴다
  const changeLine = notice?.split("\n").find((line) => line.includes("system/added-0.md"))
  const expiryLine = notice?.split("\n").find((line) => line.includes("system/expired-0.md"))
  expect([...(changeLine?.match(/system\/[\w-]+\.md/g) ?? [])]).toEqual([...added, ...updated.slice(0, 1)])
  expect(changeLine).toContain("3 more")
  expect([...(expiryLine?.match(/system\/[\w-]+\.md/g) ?? [])]).toEqual(expired.slice(0, 20))
  expect(expiryLine).toContain("2 more")
})

it("serializes an overlapping prompt and context so a stale notice write cannot undo a newer pin", async () => {
  // given: 사용자 메시지가 외부 변경을 읽고 옛 고정 기록을 쓰기 직전에 멈춘다
  const f = await fixture()
  await f.projection.advance(sessionID)
  await f.commit("overlap", "change from another writer")
  const writing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let holdNextPinWrite = true
  let compacted = false
  let promptQueued = false
  const { storage, sessions } = f.projectionDeps
  const projection = createMemoryProjection({
    ...f.projectionDeps,
    storage: { ...storage, async set(key, value) {
      if (key === pinKey && holdNextPinWrite) {
        holdNextPinWrite = false
        writing.resolve()
        await release.promise
      }
      return storage.set(key, value)
    } },
    sessions: { ...sessions, pinSerial(id, run) {
      const queued = sessions.pinSerial(id, run)
      // 두 훅이 같은 큐에 있을 때만 첫 쓰기를 먼저 재개한다.
      if (!compacted) promptQueued = true
      else if (promptQueued) release.resolve()
      return queued
    } },
  })
  const notice = createMemoryNotice({ ...f.noticeDeps, projection })
  const pendingPrompt = prompt(notice)
  await writing.promise
  const head = await f.commit("new-pin", "content at the newer pin")
  f.compact()
  compacted = true

  // when: 사용자 훅이 아직 실행 중일 때 압축 뒤 context 훅을 시작한다
  const context = projection.context({ sessionID, system: [], tools: {} })
  const [announced] = await Promise.all([pendingPrompt, context.finally(release.resolve)])

  // then: 변경을 한 번만 알리고 새 고정 기록을 남긴다
  expect(announced).toContain("system/overlap.md")
  expect(await f.stored()).toMatchObject({ revision: head, noticedThrough: head, compactionId: "msg_compacted" })
  expect(await prompt(notice)).toBeUndefined()
})

it("does not hold a user message's pin advance behind an in-flight memory tool call", async () => {
  // given: 같은 세션의 memory 도구 호출이 도구 queue에서 실행 중이다(src/memory/tool.ts와 같은 `serial`)
  const f = await fixture()
  const order: string[] = []
  const release = Promise.withResolvers<void>()
  const { sessions } = f.projectionDeps
  const toolCall = sessions.serial(sessionID, async () => {
    await release.promise
    order.push("tool call")
  })
  const projection = createMemoryProjection({
    ...f.projectionDeps,
    // 회귀하면 pin 진행이 도구 queue에 줄을 선다. 그때 도구 호출을 끝내서 교착 대신 순서로 실패하게 한다.
    sessions: { ...sessions, serial(id, run) {
      release.resolve()
      return sessions.serial(id, run)
    } },
  })

  // when: 사용자 메시지의 `prompt` 훅이 pin을 진행한 뒤에 도구 호출을 끝낸다
  await projection.advance(sessionID).then(() => { order.push("prompt advance") })
  release.resolve()
  await toolCall

  // then: pin 진행은 도구 호출을 기다리지 않고 먼저 끝난다
  expect(order).toEqual(["prompt advance", "tool call"])
  expect(await f.stored()).toMatchObject({ revision: f.initial })
})
