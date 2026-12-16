import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFakeServerContext, type SessionInfo } from "../helpers/fake-context.ts"
import { registerMemory } from "../../src/memory/register"
import { readSettings } from "../../src/options"
import { KIBITZER_AGENT } from "../../src/memory/kibitzer/task-runtime"
import { internalSessionMetadata } from "../../src/internal-session"
import { identityContext } from "../../src/memory/context"
import { PendingNudges } from "../../src/memory/core/recall/gate"
import { RECALL_CUSTOM_TYPE } from "../../src/memory/recall-notice"
import { RECALL_PATHS_KEY } from "../../src/memory/kibitzer/delivery"
import { loadKibitzerPersona } from "../../src/memory/core/recall/assets/assets"
import { createTranscriptWindow } from "../../src/memory/kibitzer/hooks"
import { kibitzerSidecarSessionDir } from "../../src/memory/kibitzer/observe-paths"
import { mkdirSync as mkdir, statSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import type { SessionContext } from "@opencode/plugin/promise/session"

const model = { providerID: "openai", id: "gpt-6-luna" }
const note = { path: "notes/checklist.md", hint: "Check kubernetes rollouts with the canary checklist." }
const sessionID = "ses_main"
const prompt = { sessionID, messageID: "msg_1", prompt: { text: "What is the kubernetes rollout canary checklist?" } }

// packages/core/src/session.ts:310-349는 생성할 때 모델, 에이전트, 메타데이터를 보관한다.
// packages/core/src/session/session.ts:169-185,302-310에서 입력과 wait를 분리한다.
async function fixture(options: { onStorageRemove?: (key: string) => void; recall?: boolean; createGate?: Promise<void> } = {}) {
  const { onStorageRemove } = options
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kibitzer-host-")))
  const directory = join(root, "work")
  mkdirSync(directory)
  const host = createFakeServerContext({ directory })
  const create = host.context.session.create
  const creating = Promise.withResolvers<void>()
  host.context.session.create = async (input) => {
    creating.resolve()
    await options.createGate
    const child = { ...await create(input), model: input?.model } as SessionInfo
    host.setSession(child.id, child)
    return child
  }
  // 구독 처리 순서를 맞추는 장벽이다. 다른 디렉터리 세션의 inbox 사건은 `session.get`까지만 가고 아무것도 깨우지 않는다.
  const get = host.context.session.get
  const barriers = new Map<string, () => void>()
  host.context.session.get = async (input) => {
    barriers.get(input.sessionID)?.()
    return get(input)
  }
  let barrierCount = 0
  const flush = async () => {
    const id = `ses_barrier${++barrierCount}`
    host.setSession(id, { id, location: { directory: join(root, "elsewhere") }, model, time: { created: Date.now(), updated: Date.now() } } as SessionInfo)
    const seen = Promise.withResolvers<void>()
    barriers.set(id, seen.resolve)
    host.emit({ type: "session.inbox.delivered", data: { sessionID: id, inboxID: "msg_barrier" } } as never)
    await seen.promise
  }
  // packages/core/src/session/inbox.ts:588-615는 입력이 기록에 들어갈 때 `session.inbox.delivered`를 낸다.
  const start = async (inboxID = prompt.messageID) => {
    host.emit({ type: "session.inbox.delivered", data: { sessionID, inboxID } } as never)
    await flush()
  }
  host.setModels([{ ...model, modelID: model.id, enabled: true, limit: { context: 400000, output: 128000 }, cost: [] }] as never)
  host.setSession(sessionID, { id: sessionID, location: { directory }, model, time: { created: Date.now(), updated: Date.now() } } as SessionInfo)
  host.setMessages(sessionID, [{ type: "user", text: prompt.prompt.text, id: prompt.messageID }] as never)
  const settings = readSettings({ memory: { recall: { enabled: options.recall ?? true, category: "quick" } }, categories: { quick: { model: "openai/gpt-6-luna" } } }, (problem) => { throw new Error(problem) })
  const warnings: unknown[] = []
  const memory = await registerMemory({ ...host.context, storage: {
    ...host.context.storage,
    async remove(key) {
      await host.context.storage.remove(key)
      onStorageRemove?.(key)
    },
  } }, settings.memory, {
    warn: (error) => void warnings.push(error), log: () => {}, notify: async () => {},
    memoryRoot: join(root, "memory"), categories: settings.categories,
  })
  const kibitzer = memory.kibitzer!
  const call = (name: string, id: string, agent: string, input: unknown) => host.tools().find((tool) => tool.name === name)!.execute(
    input as never, { sessionID: id, messageID: "msg_1", id: "call1", agent, signal: new AbortController().signal } as never)
  await call("memory", sessionID, "build", { command: "create", reason: "seed", file_path: note.path, description: "Kubernetes rollout canary checklist", file_text: note.hint, source: "agent" })
  const context = identityContext((await memory.sessions.get(sessionID))!)
  const pending = new PendingNudges(context.identityPaths.recallPending)
  // packages/core/src/session/model-request.ts:454-491,640-647에서 정의의 참조로 실행 도구를 찾는다.
  const request = (id = sessionID, agent = "build") => ({
    sessionID: id, model, agent, system: [{ type: "text", text: "base" }],
    tools: Object.fromEntries(["read", "grep", ...host.tools().map((tool) => tool.name)].map((name) => [name, { description: name }])),
    messages: [{ id: prompt.messageID, role: "user", content: [{ type: "text", text: "go" }] }] as SessionContext["messages"],
  })
  return { host, memory, request, pending, kibitzer, context, call, warnings, start, flush, creating: creating.promise, async close() {
    await memory.stop()
    rmSync(root, { recursive: true, force: true })
  } }
}

test("only a live parentless internal kibitzer gets the persona and five scoped tools; deleting the parent removes it", async () => {
  const f = await fixture()
  try {
    const { host, kibitzer } = f
    expect(host.creates).toHaveLength(0)
    const requests: ReturnType<typeof f.request>[] = []
    host.setWait(async ({ sessionID: id }) => {
      const event = f.request(id, KIBITZER_AGENT)
      await host.fire("context", event as never)
      requests.push(event)
      const child = await host.context.session.get({ sessionID: id })
      host.setSession(id, { ...child, outcome: "succeeded" } as SessionInfo)
    })
    await host.fire("prompt", prompt as never)
    await f.start()
    await kibitzer.whenIdle()
    // `seen`을 지우는 실행 끝 뒤에 같은 입력의 delivered가 다시 와도 입력 ID마다 한 번만 깨운다.
    host.emit({ type: "session.execution.succeeded", data: { sessionID } } as never)
    await f.start()
    await kibitzer.whenIdle()
    expect(f.warnings).toEqual([])
    expect(host.creates).toHaveLength(1)
    expect(host.creates[0].parentID).toBeUndefined()
    expect(host.creates[0].metadata).toMatchObject(internalSessionMetadata(KIBITZER_AGENT))
    expect(requests).toHaveLength(1)
    const user = f.request()
    await host.fire("context", user as never)
    expect(Object.keys(user.tools).filter((key) => key.startsWith("omo_kibitzer_"))).toEqual([])
    for (const name of ["memory", "read", "grep"]) expect(user.tools[name].description).toBe(name)
    await expect(f.call("omo_kibitzer_read", sessionID, "build", { path: "a" })).rejects.toThrow()
    expect(requests[0].system).toEqual([{ type: "text", text: loadKibitzerPersona() }])
    expect(Object.keys(requests[0].tools).sort()).toEqual(["grep", "memory", "nudge", "read", "session_entries"])
    const removed = Promise.withResolvers<string>()
    const remove = host.context.session.remove
    host.context.session.remove = async (input) => { const result = await remove(input); removed.resolve(input.sessionID); return result }
    host.emit({ type: "session.deleted", data: { sessionID } } as never)
    expect(await removed.promise).toBe(requests[0].sessionID)
  } finally { await f.close() }
})

// E57 영수증 `.omo/evidence/e2e/2026-12-15T17-04-55.607Z/E57-attempt-1.json`:
// work에서 받은 inbox 한 건이 work와 config/opencode에서 각각 내부 세션을 만들었다.
test("a delivered inbox item cannot wake kibitzer in another plugin location", async () => {
  const f = await fixture()
  try {
    const { host, kibitzer } = f
    const get = host.context.session.get
    const main = await get({ sessionID })
    host.setSession(sessionID, { ...main, location: { directory: join(main.location.directory, "other") } } as SessionInfo)
    const barrierID = "ses_barrier"
    host.setSession(barrierID, { ...main, id: barrierID } as SessionInfo)
    const barrier = Promise.withResolvers<void>()
    host.context.session.get = async (input) => {
      if (input.sessionID === barrierID) barrier.resolve()
      return get(input)
    }
    host.emit({
      type: "session.inbox.enqueued",
      data: { sessionID, inboxID: prompt.messageID, item: { type: "user", delivery: "steer", payload: { text: prompt.prompt.text } } },
    } as never)
    host.emit({ type: "session.inbox.delivered", data: { sessionID, inboxID: prompt.messageID } } as never)
    host.emit({ type: "session.inbox.delivered", data: { sessionID: barrierID, inboxID: "msg_barrier" } } as never)
    await barrier.promise
    await kibitzer.whenIdle()
    expect(f.warnings).toEqual([])
    expect(host.creates).toHaveLength(0)
  } finally { await f.close() }
})

// E58: toolDelivery의 두 번째 요청은 assistant와 별도 tool 결과를 싣는다.
// .omo/evidence/e2e/2026-12-15T17-28-04.365Z/E58-attempt-1.json
test("a tool-boundary block follows its result on each primary request until its anchor leaves", async () => {
  const f = await fixture()
  try {
    const result: SessionContext["messages"][number] = {
      role: "tool", content: [{ type: "tool-result", id: "call1", name: "read", result: { type: "text", value: "E58_READ_FIXTURE" } }],
    }
    const withResult = () => {
      const request = f.request()
      request.messages.push({ id: "msg_tool", role: "assistant", content: [
        { type: "tool-call", id: "call1", name: "read", input: { path: "fixture" } },
      ] }, result)
      return request
    }
    f.kibitzer.delivery.markRunning(sessionID)
    f.kibitzer.delivery.markToolStarted(sessionID, "call1")
    await f.kibitzer.delivery.accept(sessionID, f.context, [note])
    f.kibitzer.delivery.markToolFinished(sessionID, "call1")
    expect(f.host.prompts).toHaveLength(0)
    const first = withResult()
    await f.host.fire("context", first as never)
    expect(first.messages.map(message => message.role)).toEqual(["user", "assistant", "tool", "user"])
    expect(first.messages[3]?.content).toEqual([{ type: "text", text: expect.stringContaining(note.hint) }])
    const key = `recall-steer:${sessionID}`
    expect(await f.host.context.storage.get(key)).toEqual([{ anchor: "msg_tool", text: expect.stringContaining(note.hint) }])
    const followUp = withResult()
    followUp.messages.push({ id: "msg_later", role: "assistant", content: [{ type: "text", text: "done" }] })
    await f.host.fire("context", followUp as never)
    expect(followUp.messages).toEqual([...first.messages, { id: "msg_later", role: "assistant", content: [{ type: "text", text: "done" }] }])
    await f.kibitzer.delivery.accept(sessionID, f.context, [{ ...note, path: "notes/second.md" }])
    const cleared = Promise.withResolvers<void>()
    const drop = f.kibitzer.onCompactionAccepted.bind(f.kibitzer)
    f.kibitzer.onCompactionAccepted = async (...args) => { await drop(...args); cleared.resolve() }
    // packages/schema/src/session-event.ts:634의 압축 완료 경계이다. 끝난 압축은 문맥 맨 앞에 있다(core/src/session/history.ts:224-265).
    await f.host.fire("compaction", { sessionID } as never)
    f.host.setMessages(sessionID, [
      { type: "compaction", id: "cmp_1", status: "completed", metadata: { keepID: prompt.messageID } },
      { type: "user", text: prompt.prompt.text, id: prompt.messageID },
    ] as never)
    f.host.emit({ type: "session.compaction.ended", data: { sessionID } } as never)
    await cleared.promise
    expect(await f.pending.take(sessionID)).toEqual([])
    expect(await f.host.context.storage.get(key)).toBeDefined()
    const next = f.request()
    await f.host.fire("context", next as never)
    expect(JSON.stringify(next.messages)).not.toContain(note.hint)
    expect(await f.host.context.storage.get(key)).toBeUndefined()
    const restored = withResult()
    await f.host.fire("context", restored as never)
    expect(restored.messages).toHaveLength(3)
  } finally { await f.close() }
})

test("deleting the session removes its persisted tool-boundary blocks", async () => {
  const key = `recall-steer:${sessionID}`
  const removed = Promise.withResolvers<void>()
  const f = await fixture({ onStorageRemove: name => { if (name === key) removed.resolve() } })
  try {
    const storage = f.host.context.storage
    await storage.set(key, [{ anchor: "msg_tool", text: note.hint }])
    f.host.emit({ type: "session.deleted", data: { sessionID } } as never)
    await removed.promise
    expect(await storage.get(key)).toBeUndefined()
  } finally { await f.close() }
})

// E58의 후속 요청과 fork는 같은 metadata로 이전 힌트를 읽는다.
// .omo/evidence/e2e/2026-12-15T17-20-18.168Z/E58-attempt-1.json
// packages/core/src/session/prompt.ts:42-68은 접수 훅 뒤에 첨부와 스킬을 준비하고 실패할 수 있다. 접수 훅은 대기 힌트를 엿보기만 한다.
test("the prompt hook only peeks the durable hint; the input's first primary request takes it and later requests replay it", async () => {
  const f = await fixture()
  try {
    await f.kibitzer.delivery.accept(sessionID, f.context, [note])
    const event = { ...prompt, metadata: {} as Record<string, unknown> }
    await f.host.fire("prompt", event as never)
    expect(event.metadata[RECALL_CUSTOM_TYPE]).toEqual(expect.stringContaining(note.hint))
    expect(event.metadata[RECALL_PATHS_KEY]).toEqual([note.path])
    expect(readdirSync(f.context.identityPaths.recallPending)).toHaveLength(1)
    const request = () => {
      const base = f.request()
      return { ...base, messages: base.messages.map(message => ({ ...message, metadata: event.metadata })) }
    }
    const first = request()
    await f.host.fire("context", first as never)
    expect(first.messages.map(message => message.content)).toEqual([
      [{ type: "text", text: "go" }],
      [{ type: "text", text: expect.stringContaining(note.hint) }],
    ])
    expect(await f.pending.take(sessionID)).toEqual([])
    const repeated = request()
    await f.host.fire("context", repeated as never)
    expect(repeated.messages).toEqual(first.messages)
  } finally { await f.close() }
})

test("an input that never starts leaves the hint pending for the next input; a second input that peeked it gets no copy", async () => {
  const f = await fixture()
  try {
    await f.kibitzer.delivery.accept(sessionID, f.context, [note])
    const cancelled = { ...prompt, messageID: "msg_cancelled", metadata: {} as Record<string, unknown> }
    await f.host.fire("prompt", cancelled as never)
    const later = { ...prompt, messageID: "msg_2", metadata: {} as Record<string, unknown> }
    const third = { ...prompt, messageID: "msg_3", metadata: {} as Record<string, unknown> }
    await f.host.fire("prompt", later as never)
    await f.host.fire("prompt", third as never)
    const base = f.request()
    const started = { ...base, messages: [
      ...base.messages,
      { id: "msg_a", role: "assistant", content: [{ type: "text", text: "ok" }] },
      { id: "msg_2", role: "user", content: [{ type: "text", text: "second" }], metadata: later.metadata },
      { id: "msg_3", role: "user", content: [{ type: "text", text: "third" }], metadata: third.metadata },
    ] as SessionContext["messages"] }
    await f.host.fire("context", started as never)
    const texts = started.messages.map(message => JSON.stringify(message.content))
    expect(texts.filter(text => text.includes(note.hint))).toHaveLength(1)
    expect(texts.findIndex(text => text.includes(note.hint))).toBe(texts.findIndex(text => text.includes("second")) + 1)
  } finally { await f.close() }
})

// packages/core/src/session/compaction.ts:973-985의 압축 끝 사건은 구독으로 온다. 다음 주 요청이 먼저 와도 압축 전 힌트를 넣지 않는다.
test("a compaction seen first by the next primary request drops the hints accepted before it", async () => {
  const f = await fixture()
  try {
    await f.host.fire("compaction", { sessionID } as never)
    await f.kibitzer.delivery.accept(sessionID, f.context, [note])
    const queued = { ...prompt, messageID: "msg_2", metadata: {} as Record<string, unknown> }
    await f.host.fire("prompt", queued as never)
    f.host.setMessages(sessionID, [
      { type: "compaction", id: "cmp_1", status: "completed", metadata: { keepID: prompt.messageID } },
      { type: "user", text: prompt.prompt.text, id: prompt.messageID },
      { type: "user", text: "next", id: "msg_2" },
    ] as never)
    const base = f.request()
    const next = { ...base, messages: [
      ...base.messages,
      { id: "msg_a", role: "assistant", content: [{ type: "text", text: "ok" }] },
      { id: "msg_2", role: "user", content: [{ type: "text", text: "next" }], metadata: queued.metadata },
    ] as SessionContext["messages"] }
    await f.host.fire("context", next as never)
    expect(JSON.stringify(next.messages.map(message => message.content))).not.toContain(note.hint)
    expect(await f.pending.take(sessionID)).toEqual([])
  } finally { await f.close() }
})

// 끝 사건 경로가 먼저 압축을 보고 아직 힌트를 지우기 전이면(여기서는 삭제를 붙잡음) 다음 주 요청은 그 삭제를 기다린다.
// omo는 `session_compact` 처리기에서 바로 지운다(omo 원본 trigger-wiring.ts:143-149, kibitzer/delivery.ts:168-182).
test("the next primary request waits for a compaction-end path that has not yet dropped the hints accepted before it", async () => {
  const f = await fixture()
  try {
    await f.host.fire("compaction", { sessionID } as never)
    await f.kibitzer.delivery.accept(sessionID, f.context, [note])
    f.host.setMessages(sessionID, [
      { type: "compaction", id: "cmp_1", status: "completed", metadata: { keepID: prompt.messageID } },
      { type: "user", text: prompt.prompt.text, id: prompt.messageID },
    ] as never)
    const entered = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    const drop = f.kibitzer.onCompactionAccepted.bind(f.kibitzer)
    f.kibitzer.onCompactionAccepted = async (...args) => { entered.resolve(); await hold.promise; await drop(...args) }
    f.host.emit({ type: "session.compaction.ended", data: { sessionID } } as never)
    await entered.promise
    const get = f.host.context.session.get
    const bound = Promise.withResolvers<void>()
    f.host.context.session.get = async (input) => { if (input.sessionID === sessionID) bound.resolve(); return get(input) }
    const next = f.request()
    const request = f.host.fire("context", next as never)
    // 요청이 세션을 확인한(`session.get`) 뒤의 압축 확인과 대기 힌트 꺼내기는 메모리 호출뿐이다. 한 이벤트 루프 차례 뒤에는
    // 삭제를 기다리지 않는 요청이면 이미 꺼내기를 delivery 큐에 넣었다. 그때 삭제를 풀어 준다.
    await bound.promise
    await new Promise((resolve) => setImmediate(resolve))
    hold.resolve()
    await request
    expect(f.warnings).toEqual([])
    expect(JSON.stringify(next.messages)).not.toContain(note.hint)
    expect(await f.pending.take(sessionID)).toEqual([])
  } finally { await f.close() }
})

// omo는 recall 설정이 아니라 가지의 압축 이력으로 수를 센다(omo prompt.ts:211-218,280-311).
test("with recall off the compacted-message count is still recorded and rendered", async () => {
  const f = await fixture({ recall: false })
  try {
    f.host.setMessages(sessionID, [
      { type: "user", text: "one", id: "msg_0" },
      { type: "assistant", id: "msg_a", content: [{ type: "text", text: "ok" }] },
      { type: "user", text: prompt.prompt.text, id: prompt.messageID },
    ] as never)
    await f.host.fire("compaction", { sessionID } as never)
    f.host.setMessages(sessionID, [
      { type: "compaction", id: "cmp_1", status: "completed", metadata: { keepID: prompt.messageID } },
      { type: "user", text: prompt.prompt.text, id: prompt.messageID },
    ] as never)
    const request = f.request()
    await f.host.fire("context", request as never)
    expect(JSON.stringify(request.messages)).toContain("2 earlier messages were compacted out of the live context")
  } finally { await f.close() }
})

test("a queued input wakes kibitzer only when it is delivered, never from the prompt hook or a cancel", async () => {
  const f = await fixture()
  try {
    f.host.setWait(async ({ sessionID: id }) => {
      const child = await f.host.context.session.get({ sessionID: id })
      f.host.setSession(id, { ...child, outcome: "succeeded" } as SessionInfo)
    })
    await f.host.fire("prompt", prompt as never)
    f.host.emit({ type: "session.inbox.enqueued", data: { sessionID, inboxID: prompt.messageID, item: { type: "user", delivery: "queue", payload: { text: prompt.prompt.text } } } } as never)
    f.host.emit({ type: "session.inbox.cancelled", data: { sessionID, inboxID: prompt.messageID } } as never)
    await f.flush()
    await f.kibitzer.whenIdle()
    expect(f.host.creates).toHaveLength(0)
    await f.start()
    await f.kibitzer.whenIdle()
    expect(f.host.creates).toHaveLength(1)
  } finally { await f.close() }
})

for (const end of ["parent delete", "server stop"] as const) {
  test(`a ${end} while the kibitzer session is being created removes the late session without prompting it`, async () => {
    const gate = Promise.withResolvers<void>()
    const f = await fixture({ createGate: gate.promise })
    try {
      const removed = Promise.withResolvers<string>()
      const remove = f.host.context.session.remove
      f.host.context.session.remove = async (input) => { const result = await remove(input); removed.resolve(input.sessionID); return result }
      await f.start()
      await f.creating
      const ending = end === "parent delete"
        ? (f.host.emit({ type: "session.deleted", data: { sessionID } } as never), Promise.resolve())
        : f.memory.stop()
      gate.resolve()
      await ending
      const child = await removed.promise
      expect(child).toStartWith("ses_child")
      expect(f.host.prompts.filter(input => input.sessionID === child)).toEqual([])
    } finally { await f.close() }
  })
}

// 두 도구를 같이 부른 assistant 메시지에서 한 도구만 끝나면 그 결과 행이 호출 바로 뒤에 들어온다. 다른 호출의 번호는 그대로여야 한다(오너 결정 Q6).
test("one parallel tool finishing first keeps the other running call's cursor", () => {
  const window = createTranscriptWindow(sessionID)
  const tool = (id: string, status: string) => ({ type: "tool", id, name: "read", state: { status, input: { path: id }, content: [{ type: "text", text: "ok" }] } })
  const snapshot = (first: string) => [
    { id: "msg_1", message: { role: "user", content: [{ type: "text", text: "go" }] } },
    { id: "msg_2", message: { role: "assistant", content: [tool("a", first), tool("b", "running")] } },
  ]
  const before = window.refresh(snapshot("running"))
  const after = window.refresh(snapshot("completed"))
  const cursorOf = (entries: unknown[], path: string) => entries.findIndex((entry) => JSON.stringify(entry)?.includes(`"path":"${path}"`))
  expect(cursorOf(after, "b")).toBe(cursorOf(before, "b"))
  expect(cursorOf(after, "a")).toBe(cursorOf(before, "a"))
  expect(after.filter(Boolean)).toHaveLength(before.filter(Boolean).length + 1)
})

test("the branch window keeps overlapping cursors and never reuses a reverted or compacted position", () => {
  const window = createTranscriptWindow(sessionID)
  const rows = Array.from({ length: 600 }, (_, id) => ({ id: String(id) }))
  const first = window.refresh(rows)
  expect(first.filter(Boolean)).toHaveLength(512)
  expect(window.refresh([...rows, { id: "next" }]).at(-2)).toEqual(first.at(-1))
  const after = window.refresh(rows.slice(0, 2))
  expect(after[0]).toBeUndefined()
  expect(after.length).toBeGreaterThan(first.length)
  window.narrow()
  expect(window.refresh(rows.slice(0, 1)).length).toBeGreaterThan(after.length)
})

// 자식 대화 전체(입력, assistant 글, 도구 호출과 결과)가 비공개 child.jsonl에 omo처럼 원문 그대로 남는다.
// 도구 결과는 도구가 이미 가린다(tools/result.ts). 비밀 모양의 값은 자식 모델이 쓴 글과 도구 인자에만 둔다.
test("the child conversation lands raw in a private bounded child.jsonl", async () => {
  const f = await fixture()
  try {
    const { host, kibitzer } = f
    const secret = "sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD"
    host.setWait(async ({ sessionID: id }) => {
      host.setMessages(id, [{
        type: "assistant", id: "msg_child_1", model, tokens: { input: 1, output: 1, cache: { read: 0, write: 0 } },
        content: [
          { type: "reasoning", text: "thinking about canary " + secret },
          { type: "tool", id: "tc_1", name: "read", state: { status: "completed", input: { path: "notes/checklist.md", query: secret }, content: [{ type: "text", text: "tool says ok" }] } },
          { type: "text", text: "final answer " + secret + " " + "x".repeat(20000) },
        ],
      }] as never)
      const child = await host.context.session.get({ sessionID: id })
      host.setSession(id, { ...child, outcome: "succeeded" } as SessionInfo)
    })
    await f.start()
    await kibitzer.whenIdle()
    // 감사 기록은 비동기 줄 서기로 쓴다. stop이 그 줄이 끝나기를 기다린다.
    await f.memory.stop()
    const dir = kibitzerSidecarSessionDir(f.context.identityPaths.recall, sessionID)
    const file = join(dir, "child.jsonl")
    const text = await readFile(file, "utf8")
    const rows = text.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(rows.map((row) => row.kind)).toEqual(["start", "input", "reasoning", "tool_call", "tool_result", "assistant", "end"])
    expect(rows[1]).toMatchObject({ source: "seed" })
    expect(String(rows[1].text)).toContain("canary")
    expect(rows[2]).toMatchObject({ text: "thinking about canary " + secret })
    expect(rows[3]).toMatchObject({ id: "tc_1", name: "read", input: JSON.stringify({ path: "notes/checklist.md", query: secret }) })
    expect(rows[4]).toMatchObject({ status: "completed", text: "tool says ok" })
    expect(rows[5]).toMatchObject({ text: "final answer " + secret + " " + "x".repeat(20000) })
    expect(rows[6]).toMatchObject({ outcome: "succeeded" })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(file).size).toBeLessThanOrEqual(1_048_576)
  } finally { await f.close() }
})

test("a child.jsonl at its size cap takes no further lines", async () => {
  const f = await fixture()
  try {
    const dir = kibitzerSidecarSessionDir(f.context.identityPaths.recall, sessionID)
    const file = join(dir, "child.jsonl")
    mkdir(dir, { recursive: true })
    writeFileSync(file, "x".repeat(1_048_576 - 10))
    f.host.setWait(async ({ sessionID: id }) => {
      const child = await f.host.context.session.get({ sessionID: id })
      f.host.setSession(id, { ...child, outcome: "succeeded" } as SessionInfo)
    })
    await f.start()
    await f.kibitzer.whenIdle()
    await f.memory.stop()
    expect(statSync(file).size).toBe(1_048_576 - 10)
  } finally { await f.close() }
})
