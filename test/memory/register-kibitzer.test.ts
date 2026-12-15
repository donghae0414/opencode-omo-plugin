import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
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
async function fixture(onStorageRemove?: (key: string) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kibitzer-host-")))
  const directory = join(root, "work")
  mkdirSync(directory)
  const host = createFakeServerContext({ directory })
  const create = host.context.session.create
  host.context.session.create = async (input) => {
    const child = { ...await create(input), model: input?.model } as SessionInfo
    host.setSession(child.id, child)
    return child
  }
  host.setModels([{ ...model, modelID: model.id, enabled: true, limit: { context: 400000, output: 128000 }, cost: [] }] as never)
  host.setSession(sessionID, { id: sessionID, location: { directory }, model, time: { created: Date.now(), updated: Date.now() } } as SessionInfo)
  host.setMessages(sessionID, [{ type: "user", text: prompt.prompt.text, id: prompt.messageID }] as never)
  const settings = readSettings({ memory: { recall: { enabled: true, category: "quick" } }, categories: { quick: { model: "openai/gpt-6-luna" } } }, (problem) => { throw new Error(problem) })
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
  return { host, memory, request, pending, kibitzer, context, call, warnings, async close() {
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
    await host.fire("prompt", prompt as never)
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
    // packages/schema/src/session-event.ts:634의 압축 완료 경계이다.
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
  const f = await fixture(name => { if (name === key) removed.resolve() })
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
test("the prompt takes the durable hint before composition; each primary request projects its metadata once", async () => {
  const f = await fixture()
  try {
    await f.kibitzer.delivery.accept(sessionID, f.context, [note])
    const event = { ...prompt, metadata: {} as Record<string, unknown> }
    await f.host.fire("prompt", event as never)
    expect(event.metadata[RECALL_CUSTOM_TYPE]).toEqual(expect.stringContaining(note.hint))
    expect(await f.pending.take(sessionID)).toEqual([])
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
    const repeated = request()
    await f.host.fire("context", repeated as never)
    expect(repeated.messages).toEqual(first.messages)
  } finally { await f.close() }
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
    await host.fire("prompt", prompt as never)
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
    expect(String(rows[5].text)).toStartWith("final answer " + secret)
    expect(String(rows[5].text).length).toBeLessThanOrEqual(8192)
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
    await f.host.fire("prompt", prompt as never)
    await f.kibitzer.whenIdle()
    await f.memory.stop()
    expect(statSync(file).size).toBe(1_048_576 - 10)
  } finally { await f.close() }
})
