// kibitzer 내부 세션 핸들(task-runtime.ts `resident`)의 steer 문맥과 감사 기록을 실제 등록 경로로 시험한다.
// 가짜 호스트는 opencode의 context 훅(packages/core/src/session/model-request.ts:639-646)과 도구 실행 경로를 흉내 낸다.
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { createFakeServerContext, type SessionInfo } from "../../helpers/fake-context.ts"
import { KIBITZER_AGENT, KIBITZER_CHILD_TRANSCRIPT_MAX_BYTES, registerKibitzerRuntime } from "../../../src/memory/kibitzer/task-runtime"

const model = { providerID: "openai", id: "gpt-6-luna" }
type Message = SessionContext["messages"][number]

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kibitzer-runtime-")))
  const host = createFakeServerContext({ directory: root })
  const create = host.context.session.create
  host.context.session.create = async (input) => {
    const child = { ...await create(input), model: input?.model } as SessionInfo
    host.setSession(child.id, child)
    return child
  }
  const warnings: unknown[] = []
  const runtime = await registerKibitzerRuntime(host.context as never, root, (error) => void warnings.push(error), Date.now)
  const sessionDir = join(root, "sidecar")
  const spec = {
    model: { provider: model.providerID, id: model.id }, selectedModel: "openai/gpt-6-luna", systemPrompt: "persona",
    sessionDir, prompt: "SEED",
    memberScopedTools: [{
      name: "read", description: "read", parameters: { type: "object", properties: { path: { type: "string" } } },
      execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
    }],
  } as never
  const request = (sessionID: string, messages: Message[]) => ({
    sessionID, model, agent: KIBITZER_AGENT, system: [{ type: "text", text: "base" }],
    tools: { omo_kibitzer_read: { description: "read" } }, messages,
  })
  const finish = async (id: string) => {
    host.setSession(id, { ...await host.context.session.get({ sessionID: id }), outcome: "succeeded" } as SessionInfo)
  }
  const callRead = (sessionID: string, id: string) => host.tools().find((tool) => tool.name === "omo_kibitzer_read")!.execute(
    { path: "a" } as never, { sessionID, messageID: "m", id, agent: KIBITZER_AGENT, signal: new AbortController().signal } as never)
  return { root, host, runtime, spec, sessionDir, request, finish, callRead, warnings, close: () => rmSync(root, { recursive: true, force: true }) }
}

const user = (id: string, text: string): Message => ({ id, role: "user", content: [{ type: "text", text }] })
const toolTurn = (id: string): Message[] => [
  { id, role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read", input: { path: "a" } }] },
  { role: "tool", content: [{ type: "tool-result", id: "c1", name: "read", result: { type: "text", value: "ok" } }] },
] as Message[]
const texts = (messages: readonly Message[]) => messages.map((message) => message.content.map((part) => "text" in part ? part.text : part.type).join(""))

// senpi는 소비한 steer를 자식 세션 기록에 남긴다(agent-session.ts:5121-5132). 같은 자식의 다음 wake도 그 steer를 원래 자리에서 한 번 본다.
test("a consumed steer stays in the same child's later requests, once, after the tool result it followed", async () => {
  const f = await fixture()
  try {
    const { handle } = await f.runtime.createSession(f.spec)
    const id = handle.sessionId
    const seen: Message[][] = []
    f.host.setWait(async () => {
      await f.host.fire("context", f.request(id, [user("u1", "SEED")]) as never)
      await handle.steer("STEER")
      const second = f.request(id, [user("u1", "SEED"), ...toolTurn("a1")])
      await f.host.fire("context", second as never)
      seen.push(second.messages)
      await f.callRead(id, "call-1")
      await f.finish(id)
    })
    expect(await handle.waitForIdle()).toMatchObject({ status: "completed" })
    expect(texts(seen[0]!)).toEqual(["SEED", "tool-call", "tool-result", "STEER"])
    await handle.followUp("FOLLOW")
    f.host.setWait(async () => {
      const third = f.request(id, [user("u1", "SEED"), ...toolTurn("a1"), { id: "a2", role: "assistant", content: [{ type: "text", text: "done" }] }, user("u2", "FOLLOW")])
      await f.host.fire("context", third as never)
      seen.push(third.messages)
      await f.finish(id)
    })
    expect(await handle.waitForIdle()).toMatchObject({ status: "completed" })
    expect(texts(seen[1]!)).toEqual(["SEED", "tool-call", "tool-result", "STEER", "done", "FOLLOW"])
    expect(f.warnings).toEqual([])
  } finally { f.close() }
})

// senpi에서 steer는 자식 세션 기록의 메시지이므로 그 자리와 함께 압축된다(agent-session.ts:5121-5132). 기준이 문맥에서 사라진 steer는 버린다.
test("a consumed steer whose anchor left the request context is dropped and never comes back", async () => {
  const f = await fixture()
  try {
    const { handle } = await f.runtime.createSession(f.spec)
    const id = handle.sessionId
    f.host.setWait(async () => {
      await f.host.fire("context", f.request(id, [user("u1", "SEED")]) as never)
      await handle.steer("STEER")
      await f.host.fire("context", f.request(id, [user("u1", "SEED"), ...toolTurn("a1")]) as never)
      await f.callRead(id, "call-1")
      await f.finish(id)
    })
    expect(await handle.waitForIdle()).toMatchObject({ status: "completed" })
    const seen: Message[][] = []
    for (const messages of [[user("u2", "FOLLOW")], [user("u1", "SEED"), ...toolTurn("a1"), user("u2", "FOLLOW")]]) {
      await handle.followUp("FOLLOW")
      f.host.setWait(async () => {
        const request = f.request(id, messages)
        await f.host.fire("context", request as never)
        seen.push(request.messages)
        await f.finish(id)
      })
      expect(await handle.waitForIdle()).toMatchObject({ status: "completed" })
    }
    expect(texts(seen[0]!)).toEqual(["FOLLOW"])
    expect(texts(seen[1]!)).toEqual(["SEED", "tool-call", "tool-result", "FOLLOW"])
    expect(f.warnings).toEqual([])
  } finally { f.close() }
})

// senpi는 메시지마다 끝날 때 기록한다. steer 줄은 그 steer가 따라온 assistant 차례와 도구 결과 뒤에 온다. 글은 자르지 않는다.
test("child.jsonl keeps the conversation order and writes long text whole", async () => {
  const f = await fixture()
  try {
    const { handle } = await f.runtime.createSession(f.spec)
    const id = handle.sessionId
    const long = "x".repeat(20_000)
    f.host.setWait(async () => {
      await f.host.fire("context", f.request(id, [user("u1", "SEED")]) as never)
      await handle.steer("STEER")
      await f.host.fire("context", f.request(id, [user("u1", "SEED"), ...toolTurn("a1")]) as never)
      await f.callRead(id, "call-1")
      f.host.setMessages(id, [
        { type: "user", id: "u1", text: "SEED" },
        { type: "assistant", id: "a1", model, content: [{ type: "tool", id: "c1", name: "read", state: { status: "completed", input: { path: "a" }, content: [{ type: "text", text: "ok" }] } }] },
        { type: "assistant", id: "a2", model, content: [{ type: "text", text: long }] },
      ] as never)
      await f.finish(id)
    })
    await handle.waitForIdle()
    await f.runtime.settled()
    const rows = readFileSync(join(f.sessionDir, "child.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(rows.map((row) => row.kind === "input" ? `input:${String(row.source)}` : row.kind)).toEqual([
      "start", "input:seed", "tool_call", "tool_result", "input:steer", "assistant", "end",
    ])
    expect(rows[5]).toMatchObject({ text: long })
  } finally { f.close() }
})

// 자식을 다시 만들 때 두 세대가 같은 child.jsonl에 동시에 쓴다. 크기 확인과 쓰기가 한 작업이어야 상한을 넘지 않는다.
test("two child generations writing one child.jsonl near the cap never pass it", async () => {
  const f = await fixture()
  try {
    mkdirSync(f.sessionDir, { recursive: true })
    const file = join(f.sessionDir, "child.jsonl")
    writeFileSync(file, "x".repeat(KIBITZER_CHILD_TRANSCRIPT_MAX_BYTES - 40))
    const first = await f.runtime.createSession(f.spec)
    const second = await f.runtime.createSession(f.spec)
    f.host.setWait(async ({ sessionID }) => { await f.finish(sessionID) })
    await Promise.all([first.handle.waitForIdle(), second.handle.waitForIdle()])
    await f.runtime.settled()
    expect(statSync(file).size).toBeLessThanOrEqual(KIBITZER_CHILD_TRANSCRIPT_MAX_BYTES)
    expect(statSync(file).size).toBeGreaterThan(KIBITZER_CHILD_TRANSCRIPT_MAX_BYTES - 40)
  } finally { f.close() }
})
