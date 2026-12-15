// senpi omo-senpi `components/memory/prompt-recall-interference.test.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 바꾼 점: senpi `before_agent_start` 처리기(`createMemoryPromptHandler`) 대신 이 플러그인의 같은 일인 projection `context` 훅
// (`projection.ts`, 시스템 블록을 고정 revision으로 합침)을 쓴다. 세션과 저장소는 가짜 서버 context이다. nudge와 notice 입력은
// `prompt` 훅(`notice.ts`)의 일이라 이 요청 경로에 없다.
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SessionContext } from "@opencode/plugin/promise/session"

import { GitMemoryRepo } from "../../src/memory/core/git/repo"
import type { RecallDocument } from "../../src/memory/core/recall/provider"
import { selectRecallCandidates } from "../../src/memory/core/recall/select"
import { createMemoryProjection } from "../../src/memory/projection.ts"
import { createMemorySessions } from "../../src/memory/sessions.ts"
import { readSettings } from "../../src/options.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"

const sessionID = "session-1" as SessionContext["sessionID"]
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

test("#given a warmed projection and cold recall #when recall is ready on the next event-loop turn #then projection finishes before tokenization", async () => {
  // given: the real projection, committed memory, and a cold 6,862-note index.
  const root = mkdtempSync(join(tmpdir(), "memory-prompt-recall-"))
  roots.push(root)
  const host = createFakeServerContext({ directory: root })
  const settings = readSettings({}, () => {}).memory
  const now = () => 1_000
  const sessions = createMemorySessions({
    storage: host.context.storage, settings, directory: root, memoryRoot: join(root, "memory"), now, log: () => {}, oneShot: async () => false,
  })
  const bound = await sessions.get(sessionID)
  if (bound === undefined) throw new Error("memory session did not bind")
  await new GitMemoryRepo({ dir: bound.paths.repo, agentId: bound.identity }).init({
    seedFiles: [{ relativePath: "system/persona.md", content: "---\ndescription: Persona\n---\nsystem text\n" }],
  })
  const projection = createMemoryProjection({
    sessions, session: host.context.session, storage: host.context.storage, settings, now,
    warn: (error: unknown): never => {
      throw error
    },
  })
  const request = (): Pick<SessionContext, "sessionID" | "system" | "tools"> => ({
    sessionID,
    system: [{ type: "text", text: "BASE PROMPT" }] as SessionContext["system"],
    tools: {},
  })
  const warm = request()
  await projection.context(warm)
  // 고정한 블록이 실제로 들어갔다. 그래야 아래 비교가 빈 비교가 아니다.
  expect(JSON.stringify(warm.system)).not.toBe(JSON.stringify(request().system))
  const documents: RecallDocument[] = Array.from({ length: 6_862 }, (_, index) => ({
    path: `reference/note-${index}.md`,
    description: `Synthetic deployment note ${index}`,
    body: "Deployment rollback checklist. 데이터베이스 배포 東京 記憶管理. ".repeat(48),
  }))
  const order: string[] = []
  const build = Promise.withResolvers<void>()
  // Register the next-turn work before triggering the request. This is a scheduler boundary,
  // not a delay: the assertion depends on order, never on elapsed milliseconds.
  // The order assertion requires the warmed projection path to yield only to microtasks.
  setImmediate(() => {
    try {
      selectRecallCandidates(documents, ["deployment rollback"], { maxItems: 3, surfaced: new Set() })
      order.push("recall")
      build.resolve()
    } catch (error) {
      build.reject(error)
    }
  })

  // when: a warm request arrives before the ready detached build gets its event-loop turn.
  const next = request()
  const done = projection.context(next).then(() => {
    order.push("projection")
  })
  await Promise.all([done, build.promise])

  // then: the cold tokenizer cannot run between this warm request's awaits.
  expect(next.system).toEqual(warm.system)
  expect(order).toEqual(["projection", "recall"])
}, 30_000)
