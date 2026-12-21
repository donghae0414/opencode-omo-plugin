// omo `packages/omo-senpi/src/components/ulw-loop/footer-status.test.ts`(oh-my-openagent 573e7885f6)를 N4에 맞추어 옮겼다.
// omo는 같은 프로세스에서 `ctx.ui.setStatus`를 부르고 spinner timer를 돌린다. 여기서는 서버가 `ulwLoopRpc`의 `active`를 보내고(서버 테스트),
// TUI가 그 값을 따라가서 spinner 줄을 그린다(TUI 테스트). goal 파일 경로와 캐시 테스트(`footer-status.realfs.test.ts`, `goal-json-cache.test.ts`)는
// goal이 플러그인 저장소에 있어서 옮기지 않았다.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { currentBoot } from "../../src/goal/store.ts"
import { ulwLoopRpc } from "../../src/rpc.ts"
import { setupPlugin } from "../../src/server.ts"
import { delayToNextLoadingSpinnerFrame } from "../../src/tui/loading-spinner.ts"
import { createUlwLoopFeed, ulwLoopFooterLine } from "../../src/tui/ulw-loop-status.tsx"
import { createUlwLoopFooter } from "../../src/ulw-loop/continuation.ts"
import { createAgentToolkit } from "../../src/ulw-loop/engine/sdk.js"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import type { SessionHookInput, SessionInfo } from "../helpers/fake-context.ts"
import { createFakeTuiRpc } from "../helpers/fake-tui-rpc.ts"

const SESSION = "ses_footer" as SessionHookInput<"prompt">["sessionID"]
const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

let cwd: string
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "ulw-loop-footer-"))
})
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
})

async function server() {
  const h = createFakeServerContext({ directory: cwd })
  h.setSession(SESSION, { id: SESSION, location: { directory: cwd }, time: { created: 1, busy: 2, idle: 3 }, tokens } as unknown as SessionInfo)
  const setup = await setupPlugin({ ...h.context, options: { lsp: { enabled: false } } },
    { boot: currentBoot(), warn: (error) => { throw error }, clock: h.clock, log: () => {} })
  const toolkit = createAgentToolkit({ cwd, sessionId: SESSION, surface: "omo-senpi" })
  const changes = () => h.rpcEmits.filter((emit) => emit.definition.id === ulwLoopRpc.id).map((emit) => emit.args[1])
  const toolResult = (tool: string) => h.fireTool("execute.after", {
    tool, codemode: false, status: "completed", sessionID: SESSION, agent: "build" as ToolHooks["execute.after"]["agent"],
    messageID: "msg_1" as ToolHooks["execute.after"]["messageID"], id: "call_1" as ToolHooks["execute.after"]["id"], input: {},
    result: { metadata: {}, content: [], output: undefined },
  } as ToolHooks["execute.after"])
  const status = async () => (await h.callRpc("status", { sessionID: SESSION }) as { readonly active: boolean }).active
  return { h, setup, toolkit, changes, toolResult, status }
}

async function startPlan(toolkit: ReturnType<typeof createAgentToolkit>) {
  expect((await toolkit.dispatch({ operation: "create-goals", args: { brief: "- a" } })).ok).toBe(true)
  expect((await toolkit.dispatch({ operation: "complete-goals", args: {} })).ok).toBe(true)
}

test("publishes active only when both the goal and the ulw-loop plan are active", async () => {
  const s = await server()
  await startPlan(s.toolkit)

  expect(await s.status()).toBe(false)
  await s.setup.store.create(SESSION, "Ship the change")
  await new Promise<void>((resolve) => setImmediate(resolve))

  expect(await s.status()).toBe(true)
  expect(s.changes()).toEqual([{ sessionID: SESSION, active: true }])
})

test("a shell or ulw_loop tool result starts the footer once the plan becomes active; other tools do not read the plan", async () => {
  const s = await server()
  await s.setup.store.create(SESSION, "Ship the change")
  expect(await s.status()).toBe(false)
  await startPlan(s.toolkit)

  await s.toolResult("read")
  expect(s.changes()).toEqual([])
  for (const tool of ["ulw_loop", "shell", "execute"]) await s.toolResult(tool)

  expect(s.changes()).toEqual([{ sessionID: SESSION, active: true }])
})

test("clears when the goal completes and when the plan completes", async () => {
  const s = await server()
  await startPlan(s.toolkit)
  await s.setup.store.create(SESSION, "Ship the change")
  expect(await s.status()).toBe(true)

  await s.setup.store.update(SESSION, { status: "complete", source: "model" })
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(s.changes().at(-1)).toEqual({ sessionID: SESSION, active: false })

  await s.setup.store.create(SESSION, "Ship again")
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(s.changes().at(-1)).toEqual({ sessionID: SESSION, active: true })
  const plan = await s.toolkit.status()
  if (!plan.ok) throw new Error("status failed")
  const goalId = plan.result.plan.activeGoalId
  expect((await s.toolkit.dispatch({ operation: "checkpoint", args: { goalId, status: "blocked", evidence: "waiting on input" } })).ok).toBe(true)
  await s.h.fire("experimental.idle", { sessionID: SESSION, background: [] })
  expect(s.changes().at(-1)).toEqual({ sessionID: SESSION, active: false })
})

test("a session forgotten while its update waits for the goal is not shown again or published", async () => {
  const goalRead = Promise.withResolvers<boolean>()
  const asked = Promise.withResolvers<void>()
  const published: Array<readonly [string, boolean]> = []
  const footer = createUlwLoopFooter({
    goalActive: () => {
      asked.resolve()
      return goalRead.promise
    },
    publish: async (sessionID, active) => void published.push([sessionID, active]),
  })

  const pending = footer.sync(SESSION, true)
  await asked.promise
  footer.forget(SESSION)
  goalRead.resolve(true)
  await pending
  await footer.sync(SESSION, false)

  expect(published).toEqual([])
})

/** 여기의 답은 모두 promise 사슬이다. event loop 한 바퀴면 끝난다. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))
// 클라이언트가 던지는 RPC 오류의 모양이다(opencode `packages/client/src/promise/rpc.ts`). workflow 줄 테스트와 같은 값이다.
const UNAVAILABLE = { type: "rpc.unavailable", message: "RPC is unavailable: opencode-omo-plugin-ulw-loop" }

function tui(active: boolean | unknown) {
  const host = createFakeTuiRpc()
  host.setRpcCall(async ({ rpcID, method }) => {
    if (rpcID !== ulwLoopRpc.id || method !== "status") throw new Error(`unexpected ${rpcID}.${method}`)
    if (typeof active !== "boolean") throw active
    return { output: { active } }
  })
  const feed = createUlwLoopFeed(host.context, () => {})
  const shown: boolean[] = []
  return { host, feed, shown, follow: (sessionID = SESSION as string) => feed.follow(sessionID, (value) => { shown.push(value) }) }
}

test("the TUI shows the followed session's state and its pushed changes only", async () => {
  const t = tui(true)
  t.follow()
  await settled()

  await t.host.publishRpc(ulwLoopRpc, "changed", { sessionID: "other", active: false })
  await t.host.publishRpc(ulwLoopRpc, "changed", { sessionID: SESSION, active: false })

  expect(t.shown).toEqual([true, false])
})

test("the TUI shows nothing when the server has no ulw-loop status (ulw_loop false)", async () => {
  const t = tui(UNAVAILABLE)
  t.follow()
  await settled()

  expect(t.shown).toEqual([false])
})

test("the TUI fetches again after the server reconnects", async () => {
  const t = tui(true)
  t.follow()
  await settled()

  t.host.dropEventStream()
  t.host.emit("server.connected", {} as never)
  await settled()
  await t.host.publishRpc(ulwLoopRpc, "changed", { sessionID: SESSION, active: false })

  expect(t.shown).toEqual([true, true, false])
})

test("the footer line walks omo's shared spinner cycle every 90ms", () => {
  const frames: string[] = []
  for (let now = 0; frames.length < 11; now += delayToNextLoadingSpinnerFrame(now)) frames.push(ulwLoopFooterLine(now))

  expect(frames).toEqual([..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⠋"].map((glyph) => `⚡ ${glyph} ultraworking`))
  expect(delayToNextLoadingSpinnerFrame(0)).toBe(90)
})
