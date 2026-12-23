// omo `packages/omo-senpi/src/components/ulw-loop/index.test.ts`, `plan-dir-guard.test.ts`, `coordinator-routing.test.ts`
// (oh-my-openagent 573e7885f6)를 옮겼다. senpi `input`·`agent_end` 대신 opencode `prompt`·`experimental.idle` 훅을 부른다.
// 바꾼 점:
// - 실행 중 판단은 `streamingBehavior` 대신 세션의 `time.busy`·`time.idle`이다(실측 S3: 실행 중 프롬프트는 `time.busy`가 있고 `time.idle`이 없다).
// - coordinator 테스트는 오너 결정 Q1(따로 넣음)에 맞추어, 같은 idle에서 goal 계속 진행과 ulw-loop 계속 진행이 따로 들어가는지 본다.
// - task 완료 알림과 합치는 대신 끝나지 않은 task 자식이 있으면 넣지 않는다(N6).
// - 세션 id가 없는 경우, 지운 도구 안내, CLI 없음 경우는 opencode에 그 경로가 없어서 옮기지 않았다(opencode 훅은 언제나 sessionID를 준다).
// 가짜 status 답(`{ ok: true, plan }`)은 omo `status-source.ts`가 엔진 status envelope에서 만드는 모양이다. 실제 엔진으로 만든 계획도 따로 본다.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { currentBoot } from "../../src/goal/store.ts"
import { ulwLoopRpc } from "../../src/rpc.ts"
import { setupPlugin } from "../../src/server.ts"
import {
  CONTINUATION_KIND,
  CONTINUATION_PROMPT,
  STEERING_REMINDER,
  registerUlwLoopContinuation,
  type ReadStatus,
} from "../../src/ulw-loop/continuation.ts"
import { createAgentToolkit } from "../../src/ulw-loop/engine/sdk.js"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import type { ServerEvent, SessionHookInput, SessionInfo } from "../helpers/fake-context.ts"

const SESSION = "ses_ulw" as SessionHookInput<"prompt">["sessionID"]
const MESSAGE = "msg_1" as SessionHookInput<"prompt">["messageID"]
const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

let cwd: string
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "ulw-loop-continuation-"))
})
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
})

function activeStatus(id = "G001") {
  return JSON.stringify({
    ok: true,
    plan: { activeGoalId: id, goals: [{ id, status: "in_progress", title: "Ship ulw-loop", successCriteria: [{ id: "C001", status: "pending" }] }] },
  })
}

function changingActiveStatuses(count: number) {
  return Array.from({ length: count }, (_item, index) => JSON.stringify({
    ok: true,
    plan: {
      activeGoalId: "G001", updatedAt: `2026-07-03T00:00:0${index}.000Z`,
      goals: [{ id: "G001", status: "in_progress", title: "Ship ulw-loop", successCriteria: [{ id: "C001", status: "pending" }] }],
    },
  }))
}

function completeStatus() {
  return JSON.stringify({
    ok: true,
    plan: { aggregateCompletion: { status: "complete" }, goals: [{ id: "G001", status: "complete", successCriteria: [{ id: "C001", status: "pass" }] }] },
  })
}

/** opencode 세션 기록의 이 기능이 읽는 부분이다. `running`이면 실행 중 프롬프트의 모양(실측 S3)이다. */
function session(directory: string, running = false) {
  return { id: SESSION, location: { directory }, time: running ? { created: 1, busy: 2 } : { created: 1, busy: 2, idle: 3 }, tokens } as unknown as SessionInfo
}

async function register(options: { readonly outputs?: string[]; readonly planExists?: boolean; readonly live?: () => boolean; readonly readStatus?: ReadStatus } = {}) {
  const h = createFakeServerContext()
  h.setSession(SESSION, session(cwd))
  const calls: Array<{ readonly cwd: string; readonly sessionId: string }> = []
  const logs: string[] = []
  const warnings: unknown[] = []
  const outputs = options.outputs ?? [activeStatus()]
  const readStatus: ReadStatus = async (dir, sessionId) => {
    calls.push({ cwd: dir, sessionId })
    return options.readStatus?.(dir, sessionId) ?? { code: 0, stdout: outputs.shift() ?? activeStatus() }
  }
  await registerUlwLoopContinuation(h.context, {
    store: { get: async () => undefined },
    liveTasks: options.live ?? (() => false),
    warn: (error) => { warnings.push(error) },
    log: (message) => { logs.push(message) },
    readStatus,
    ...(options.planExists === false ? {} : { planExists: () => true }),
  })
  const idle = () => h.fire("experimental.idle", { sessionID: SESSION, background: [] })
  const prompt = async (text: string, running = false) => {
    h.setSession(SESSION, session(cwd, running))
    const input = { sessionID: SESSION, messageID: MESSAGE, prompt: { text }, delivery: "steer" } as SessionHookInput<"prompt">
    await h.fire("prompt", input)
    h.setSession(SESSION, session(cwd))
    return input.prompt.text
  }
  const continuations = () => h.synthetic.filter((message) => message.metadata?.kind === CONTINUATION_KIND)
  return { h, calls, logs, warnings, idle, prompt, continuations }
}

const skipped = (reason: string, details: Record<string, unknown> = {}) =>
  `omo-senpi ulw-loop continuation skipped ${JSON.stringify({ reason, ...details })}`

test("#given no plan in this directory #when a prompt and an idle arrive #then nothing is read or injected", async () => {
  const f = await register({ planExists: false })

  const text = await f.prompt("hello", true)
  await f.idle()

  expect(text).toBe("hello")
  expect(f.calls).toEqual([])
  expect(f.h.synthetic).toEqual([])
})

test("#given an active incomplete plan #when a prompt arrives while the session runs #then the steering reminder is appended", async () => {
  const f = await register()

  const text = await f.prompt("continue", true)

  expect(f.calls).toEqual([{ cwd, sessionId: SESSION }])
  expect(text).toBe(`continue\n\n${STEERING_REMINDER}`)
  expect(text).toContain("<omo-senpi-ulw-loop>")
  expect(text).toContain('ulw_loop({ operation: "status" })')
})

test("#given an active incomplete plan #when a prompt arrives while the session is idle #then the typed text is unchanged", async () => {
  const f = await register()

  const text = await f.prompt("continue")

  expect(text).toBe("continue")
  expect(f.calls).toEqual([])
})

test("#given incomplete goals #when the session goes idle #then exactly one continuation synthetic message is sent", async () => {
  const f = await register()

  await f.idle()

  expect(f.h.synthetic).toEqual([{ sessionID: SESSION, text: CONTINUATION_PROMPT, metadata: { source: "opencode-omo-plugin", kind: CONTINUATION_KIND } }])
  expect(CONTINUATION_PROMPT).toContain("Continue the active ulw-loop run")
})

test("#given incomplete goals #when the continuation repeats #then the cap stops the 9th consecutive continuation", async () => {
  const f = await register({ outputs: changingActiveStatuses(9) })

  for (let index = 0; index < 9; index += 1) await f.idle()

  expect(f.continuations()).toHaveLength(8)
  expect(f.logs).toContain(skipped("continuation-cap-reached", { count: 8 }))
})

test("#given the continuation cap was reached #when user input resets it #then continuation can resume", async () => {
  const f = await register({ outputs: changingActiveStatuses(10) })

  for (let index = 0; index < 8; index += 1) await f.idle()
  await f.prompt("still working")
  await f.idle()

  expect(f.continuations()).toHaveLength(9)
})

test("#given a stale status snapshot #when user input arrives #then the next identical active status can continue", async () => {
  const status = activeStatus("G001")
  const f = await register({ outputs: [status, status, status] })

  await f.idle()
  await f.prompt("resume after user input")
  await f.idle()

  expect(f.calls).toHaveLength(2)
  expect(f.continuations()).toHaveLength(2)
})

test("#given byte-identical status twice #when the continuation repeats #then the stale status stops it", async () => {
  const status = activeStatus("G001")
  const f = await register({ outputs: [status, status] })

  await f.idle()
  await f.idle()

  expect(f.continuations()).toHaveLength(1)
  expect(f.logs).toContain(skipped("stale-status"))
})

test("#given malformed status JSON #when a running prompt checks the status #then it degrades to no change with a warning", async () => {
  const f = await register({ outputs: ["{bad json"] })

  const text = await f.prompt("hello", true)

  expect(text).toBe("hello")
  expect(f.warnings.map(String)).toContain(`Error: omo-senpi ulw-loop status ignored ${JSON.stringify({ reason: "malformed-json" })}`)
})

test("#given the status reports all complete #when the session goes idle #then no continuation is sent", async () => {
  const f = await register({ outputs: [completeStatus()] })

  await f.idle()

  expect(f.h.synthetic).toEqual([])
  expect(f.logs).toContain(skipped("inactive"))
})

test("#given a running task child #when the session goes idle #then no continuation is sent until the child ends (N6)", async () => {
  let live = true
  const status = activeStatus("G001")
  const f = await register({ outputs: [status, status], live: () => live })

  await f.idle()
  expect(f.h.synthetic).toEqual([])
  expect(f.logs).toContain(skipped("task-children-running"))

  // 자식이 끝나면 opencode 코어가 `<background-result>`로 부모를 깨우고 idle이 다시 온다. 기다린 idle은 같은 상태 기록을 쓰지 않았다.
  live = false
  await f.idle()
  expect(f.continuations()).toHaveLength(1)
})

test("#given continuable Boulder work for this session #when the session goes idle #then ulw-loop defers to it (C10)", async () => {
  mkdirSync(join(cwd, ".opencode-omo", "plans"), { recursive: true })
  writeFileSync(join(cwd, ".opencode-omo", "plans", "t.md"), "## TODOs\n- [ ] 1. Task one\n")
  writeFileSync(join(cwd, ".opencode-omo", "boulder.json"), JSON.stringify({
    schema_version: 2,
    active_work_id: "w1",
    works: {
      w1: {
        work_id: "w1", active_plan: ".opencode-omo/plans/t.md", plan_name: "t", session_ids: [`opencode:${SESSION}`],
        status: "active", started_at: "2026-07-17T00:00:00Z", updated_at: "2026-07-17T01:00:00Z",
      },
    },
  }))
  const f = await register()

  await f.idle()

  expect(f.h.synthetic).toEqual([])
  expect(f.calls).toEqual([])
  expect(f.logs).toContain(skipped("boulder-continuation-active"))
})

test("#given Boulder work of another session or a finished checklist #when the session goes idle #then ulw-loop continues", async () => {
  mkdirSync(join(cwd, ".opencode-omo", "plans"), { recursive: true })
  writeFileSync(join(cwd, ".opencode-omo", "plans", "t.md"), "## TODOs\n- [ ] 1. Task one\n")
  writeFileSync(join(cwd, ".opencode-omo", "boulder.json"), JSON.stringify({
    active_plan: ".opencode-omo/plans/t.md", plan_name: "t", session_ids: ["ses_other"], status: "active", started_at: "2026-07-17T00:00:00Z",
  }))
  const f = await register()

  await f.idle()

  expect(f.continuations()).toHaveLength(1)
})

// plan-dir-guard.test.ts: 실제 파일로 계획 위치를 본다.
const interrupted = () => ({ type: "session.execution.interrupted", data: { sessionID: SESSION, reason: "user" } }) as unknown as ServerEvent

/** 첫 status 읽기를 멈춘다. `entered`는 읽기가 시작되면 풀리고, `release`가 읽기를 끝낸다. 뒤의 읽기는 바로 끝난다. */
function heldFirstRead() {
  const entered = Promise.withResolvers<void>()
  const result = Promise.withResolvers<{ readonly code: number; readonly stdout: string }>()
  let reads = 0
  const readStatus: ReadStatus = async () => {
    reads += 1
    if (reads > 1) return { code: 0, stdout: activeStatus("RACE") }
    entered.resolve()
    return result.promise
  }
  return { readStatus, entered: entered.promise, release: (id: string) => result.resolve({ code: 0, stdout: activeStatus(id) }), reads: () => reads }
}

// omo dev 317a82c6de의 두 사례이다. senpi 입력 방식(followUp, steer, 없음) 대신 실행 중 프롬프트(steering 때문에 status를 한 번 더
// 읽음)와 idle 때의 프롬프트이다.
for (const running of [true, false]) {
  test(`#given the idle is reading status #when ${running ? "a running" : "an idle"} user prompt arrives #then the stale continuation is discarded`, async () => {
    const held = heldFirstRead()
    const f = await register({ readStatus: held.readStatus })

    const idle = f.idle()
    await held.entered
    await f.prompt("user input", running)
    held.release("RACE")
    await idle

    expect(f.continuations()).toEqual([])
    expect(f.logs).toContain(skipped("stale-epoch"))
    expect(held.reads()).toBe(running ? 2 : 1)
  })
}

test("#given the idle is reading status #when there is no interleaving input #then the continuation remains eligible", async () => {
  const held = heldFirstRead()
  const f = await register({ readStatus: held.readStatus })

  const idle = f.idle()
  await held.entered
  held.release("CONTROL")
  await idle

  expect(f.continuations()).toHaveLength(1)
})

// omo는 `aborted: true`인 agent_end에서 세대를 올린다. opencode에서는 `session.execution.interrupted` 사건이다.
test("#given the idle is reading status #when the session is interrupted #then the stale continuation is discarded", async () => {
  const held = heldFirstRead()
  const f = await register({ readStatus: held.readStatus })

  const idle = f.idle()
  await held.entered
  await f.h.deliver(interrupted())
  held.release("ABORT")
  await idle

  expect(f.continuations()).toEqual([])
  expect(f.logs).toContain(skipped("stale-epoch"))
})

const guardCases: Array<[string, (dir: string) => void, number]> = [
  ["a cwd without .opencode-omo/ulw-loop", () => {}, 0],
  ["an unscoped plan in .opencode-omo/ulw-loop", (dir) => {
    mkdirSync(join(dir, ".opencode-omo", "ulw-loop"), { recursive: true })
    writeFileSync(join(dir, ".opencode-omo", "ulw-loop", "goals.json"), activeStatus())
  }, 0],
  [".opencode-omo/ulw-loop without <sessionID>/goals.json", (dir) => mkdirSync(join(dir, ".opencode-omo", "ulw-loop"), { recursive: true }), 0],
  ["only a session-scoped plan", (dir) => {
    mkdirSync(join(dir, ".opencode-omo", "ulw-loop", SESSION), { recursive: true })
    writeFileSync(join(dir, ".opencode-omo", "ulw-loop", SESSION, "goals.json"), activeStatus())
  }, 1],
]
for (const [label, prepare, reads] of guardCases) {
  test(`#given ${label} #when a running prompt arrives #then the status is read ${reads} time(s) (C8)`, async () => {
    prepare(cwd)
    const f = await register({ planExists: false })

    await f.prompt("continue", true)

    expect(f.calls).toHaveLength(reads)
  })
}

/** 실제 엔진으로 이 세션의 계획을 만들고 첫 목표를 시작한다. */
async function startPlan(dir: string) {
  const toolkit = createAgentToolkit({ cwd: dir, sessionId: SESSION, surface: "omo-senpi" })
  expect((await toolkit.dispatch({ operation: "create-goals", args: { brief: "- a\n- b" } })).ok).toBe(true)
  expect((await toolkit.dispatch({ operation: "complete-goals", args: {} })).ok).toBe(true)
}

async function plugin(options: Record<string, unknown> = {}) {
  const h = createFakeServerContext({ directory: cwd })
  h.setSession(SESSION, session(cwd))
  const setup = await setupPlugin({ ...h.context, options: { lsp: { enabled: false }, ...options } },
    { boot: currentBoot(), warn: (error) => { throw error }, clock: h.clock, log: () => {} })
  await setup.store.create(SESSION, "Ship the change")
  await setup.reader.read(SESSION)
  return { h, setup }
}

test("#given an active goal and an active plan #when the session goes idle #then goal and ulw-loop continuations arrive as separate messages (Q1)", async () => {
  await startPlan(cwd)
  const { h } = await plugin()

  await h.fire("experimental.idle", { sessionID: SESSION, background: [] })

  expect(h.synthetic.map((message) => message.metadata?.kind ?? (message.metadata?.goalID === undefined ? "other" : "goal")))
    .toEqual(["goal", CONTINUATION_KIND])
  expect(h.synthetic[1]?.text).toBe(CONTINUATION_PROMPT)
})

test("#given ulw_loop false #when the session goes idle with an active plan #then only the goal continues and no footer RPC exists", async () => {
  await startPlan(cwd)
  const { h } = await plugin({ ulw_loop: false })

  await h.fire("experimental.idle", { sessionID: SESSION, background: [] })

  expect(h.synthetic.map((message) => message.metadata?.kind)).toEqual([undefined])
  expect(h.rpcDefinitions.map((definition) => definition.id)).not.toContain(ulwLoopRpc.id)
  expect(h.tools().map((tool) => tool.name)).toContain("ulw_loop")
})
