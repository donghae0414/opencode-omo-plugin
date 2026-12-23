// omo `packages/omo-senpi/src/components/ulw-execute-continuation/index.test.ts`(oh-my-openagent 573e7885f6)를 옮겼다. senpi
// `input`·`agent_end`·`agent_settled` 대신 opencode `prompt`·`experimental.idle` 훅을 부른다.
// 바꾼 점:
// - 실행 중 판단은 `streamingBehavior` 대신 세션의 `time.busy`·`time.idle`이다(ulw-loop 실측 S3: 실행 중 프롬프트는 `time.busy`가 있고
//   `time.idle`이 없다).
// - 세션 키는 `senpi:<id>` 대신 `opencode:<id>`, Boulder 파일은 `.opencode-omo/boulder.json`이다.
// - "extension-sourced input"과 "missing session manager" 경우는 옮기지 않았다. opencode `prompt` 훅은 사용자 프롬프트에서만 돌고
//   (synthetic 메시지는 지나지 않는다), 훅은 언제나 sessionID를 준다.
// - opencode에만 있는 경우를 더했다: 끝나지 않은 task 자식, 세션을 읽는 동안 온 사용자 프롬프트(세대 검사), `ulw_execute` 옵션,
//   goal 계속 진행과 따로 넣기, 계속할 수 없던 작업이 같은 서명으로 돌아올 때 다시 넣기.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { currentBoot } from "../../src/goal/store.ts"
import { setupPlugin } from "../../src/server.ts"
import { CONTINUATION_KIND, STEERING_REMINDER, registerUlwExecuteContinuation } from "../../src/ulw-execute/continuation.ts"
import { CONTINUATION_KIND as ULW_LOOP_KIND } from "../../src/ulw-loop/continuation.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import type { ServerEvent, SessionHookInput, SessionInfo } from "../helpers/fake-context.ts"

const SESSION = "ses_exec" as SessionHookInput<"prompt">["sessionID"]
const MESSAGE = "msg_1" as SessionHookInput<"prompt">["messageID"]
const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

let cwd: string
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "ulw-execute-continuation-"))
  mkdirSync(join(cwd, ".opencode-omo", "plans"), { recursive: true })
})
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
})

function writePlan(content: string) {
  writeFileSync(join(cwd, ".opencode-omo", "plans", "t.md"), content)
}

type Work = { readonly status?: string; readonly session?: string; readonly updatedAt?: string }

function writeBoulder({ status = "active", session = `opencode:${SESSION}`, updatedAt = "2026-07-17T01:00:00Z" }: Work = {}) {
  writeFileSync(join(cwd, ".opencode-omo", "boulder.json"), JSON.stringify({
    schema_version: 2,
    active_work_id: "w1",
    works: {
      w1: {
        work_id: "w1", active_plan: ".opencode-omo/plans/t.md", plan_name: "t", session_ids: [session],
        status, started_at: "2026-07-17T00:00:00Z", updated_at: updatedAt,
      },
    },
  }))
}

/** opencode 세션 기록의 이 기능이 읽는 부분이다. `running`이면 실행 중 프롬프트의 모양(ulw-loop 실측 S3)이다. */
function session(directory: string, running = false) {
  return { id: SESSION, location: { directory }, time: running ? { created: 1, busy: 2 } : { created: 1, busy: 2, idle: 3 }, tokens } as unknown as SessionInfo
}

async function register(options: { readonly live?: () => boolean; readonly get?: (original: () => Promise<SessionInfo>) => Promise<SessionInfo> } = {}) {
  const h = createFakeServerContext()
  h.setSession(SESSION, session(cwd))
  const logs: string[] = []
  const get = options.get
  const context = get === undefined ? h.context : {
    ...h.context,
    session: { ...h.context.session, get: (input: Parameters<typeof h.context.session.get>[0]) => get(() => h.context.session.get(input)) },
  }
  await registerUlwExecuteContinuation(context, {
    liveTasks: options.live ?? (() => false),
    warn: (error) => { throw error },
    log: (message) => { logs.push(message) },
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
  return { h, logs, idle, prompt, continuations }
}

const skipped = (reason: string, details: Record<string, unknown> = {}) =>
  `omo-senpi ulw-execute-continuation skipped ${JSON.stringify({ reason, ...details })}`

test("#given no boulder state #when the session goes idle #then it stays quiet", async () => {
  const f = await register()

  await f.idle()

  expect(f.h.synthetic).toEqual([])
  expect(f.logs).toContain(skipped("not-continuable"))
})

test("#given malformed boulder JSON #when the session goes idle #then nothing is injected and nothing throws", async () => {
  writeFileSync(join(cwd, ".opencode-omo", "boulder.json"), "not-json")
  const f = await register()

  await f.idle()

  expect(f.h.synthetic).toEqual([])
})

const quietCases: Array<[string, Work]> = [
  ["completed work", { status: "completed" }],
  ["work owned by another harness", { session: `senpi:${SESSION}` }],
  ["work of another opencode session", { session: "opencode:ses_other" }],
]
for (const [label, work] of quietCases) {
  test(`#given ${label} #when the session goes idle #then nothing is injected`, async () => {
    writePlan("## TODOs\n- [ ] 1. One\n")
    writeBoulder(work)
    const f = await register()

    await f.idle()

    expect(f.h.synthetic).toEqual([])
  })
}

test("#given a plan without top-level checkboxes #when the session goes idle #then nothing is injected", async () => {
  writePlan("## TODOs\nnothing yet\n")
  writeBoulder()
  const f = await register()

  await f.idle()

  expect(f.h.synthetic).toEqual([])
})

test("#given active work with remaining tasks #when the session goes idle #then one continuation directive is injected", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n- [ ] 2. Task two\n")
  writeBoulder()
  const f = await register()

  await f.idle()

  expect(f.h.synthetic).toHaveLength(1)
  expect(f.h.synthetic[0]?.metadata).toEqual({ source: "opencode-omo-plugin", kind: CONTINUATION_KIND })
  const content = f.h.synthetic[0]?.text ?? ""
  expect(content).toContain(`Plan file: \`${join(cwd, ".opencode-omo", "plans", "t.md")}\``)
  expect(content).toContain(`Boulder state: \`${join(cwd, ".opencode-omo", "boulder.json")}\``)
  expect(content).toContain(`Ledger: \`${join(cwd, ".opencode-omo", "ulw-execute", "ledger.jsonl")}\``)
  expect(content).toContain("Remaining top-level checkboxes: 2 of 2")
  expect(content).toContain("[Status: 0/2, next: 1.")
  expect(content).toContain(`Your session id in boulder.json: opencode:${SESSION}`)
})

test("#given zero remaining tasks but total > 0 #when the session goes idle #then the final-gate directive is still injected", async () => {
  writePlan("## TODOs\n- [x] 1. Task one\n- [x] 2. Task two\n")
  writeBoulder()
  const f = await register()

  await f.idle()

  const content = f.continuations()[0]?.text ?? ""
  expect(content).toContain("[Status: 2/2, next: none (final gate pending)]")
  expect(content).toContain("Run the Final Verification Wave and mark the boulder work completed.")
})

test("#given active work #when directive renders #then it instructs honoring the recorded PR delivery mode", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  const f = await register()

  await f.idle()

  expect(f.continuations()).toHaveLength(1)
  const content = f.continuations()[0]?.text ?? ""
  expect(content).toContain("--make-pr")
  expect(content).toContain("--ship")
  expect(content).toContain("delivery mode")
})

test("#given paused work #when the session goes idle #then the continuation directive is injected", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder({ status: "paused" })
  const f = await register()

  await f.idle()

  expect(f.continuations()).toHaveLength(1)
  expect(f.continuations()[0]?.text).toContain("[Status: 0/1")
})

test("#given an identical boulder signature twice #when the idle repeats #then the second is suppressed", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  const f = await register()

  await f.idle()
  await f.idle()

  expect(f.continuations()).toHaveLength(1)
  expect(f.logs).toContain(skipped("stale-signature"))
})

test("#given work that stopped being continuable #when it comes back with the same signature #then it is injected again", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  const f = await register()

  await f.idle()
  writeBoulder({ status: "completed" })
  await f.idle()
  writeBoulder()
  await f.idle()

  expect(f.continuations()).toHaveLength(2)
  expect(f.logs).toContain(skipped("not-continuable"))
})

test("#given 9 consecutive idles with a changing signature #when the cap is 8 #then only 8 continuations are injected", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  const f = await register()

  for (let index = 0; index < 9; index += 1) {
    writeBoulder({ updatedAt: `2026-07-17T01:00:0${index}Z` })
    await f.idle()
  }

  expect(f.continuations()).toHaveLength(8)
  expect(f.logs).toContain(skipped("continuation-cap-reached", { count: 8 }))
})

test("#given the cap was reached #when user input arrives #then it resets and the continuation resumes", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  const f = await register()

  for (let index = 0; index < 8; index += 1) {
    writeBoulder({ updatedAt: `2026-07-17T01:00:0${index}Z` })
    await f.idle()
  }
  expect(f.continuations()).toHaveLength(8)
  await f.prompt("hello")
  writeBoulder({ updatedAt: "2026-07-17T01:00:10Z" })
  await f.idle()

  expect(f.continuations()).toHaveLength(9)
})

test("#given eligible work #when a prompt arrives while the session runs #then the steering reminder is appended", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  const f = await register()

  const text = await f.prompt("hello", true)

  expect(text).toBe(`hello\n\n${STEERING_REMINDER}`)
  expect(STEERING_REMINDER).toContain("`.opencode-omo/boulder.json`")
})

test("#given eligible work #when a prompt arrives while the session is idle #then the typed text is unchanged", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  const f = await register()

  expect(await f.prompt("hello")).toBe("hello")
})

test("#given no eligible work #when a prompt arrives while the session runs #then the typed text is unchanged", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder({ status: "completed" })
  const f = await register()

  expect(await f.prompt("hello", true)).toBe("hello")
})

test("#given a running task child #when the session goes idle #then nothing is injected until the child ends", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  let live = true
  const f = await register({ live: () => live })

  await f.idle()
  expect(f.h.synthetic).toEqual([])
  expect(f.logs).toContain(skipped("task-children-running"))

  // 자식이 끝나면 opencode 코어가 부모를 깨우고 idle이 다시 온다. 기다린 idle은 서명을 쓰지 않았다.
  live = false
  await f.idle()
  expect(f.continuations()).toHaveLength(1)
})

test("#given a user prompt arrives while the idle reads the session #when the read ends #then the stale idle injects nothing", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let first = true
  const f = await register({
    get: async (original) => {
      if (first) {
        first = false
        await gate
      }
      return original()
    },
  })

  const idle = f.idle()
  await f.prompt("new direction")
  release()
  await idle

  expect(f.h.synthetic).toEqual([])
  expect(f.logs).toContain(skipped("stale-epoch"))
})

test("#given the session is interrupted while the idle reads the session #when the read ends #then the stale idle injects nothing", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let first = true
  const f = await register({
    get: async (original) => {
      if (first) {
        first = false
        await gate
      }
      return original()
    },
  })

  const idle = f.idle()
  await f.h.deliver({ type: "session.execution.interrupted", data: { sessionID: SESSION, reason: "user" } } as unknown as ServerEvent)
  release()
  await idle

  expect(f.h.synthetic).toEqual([])
  expect(f.logs).toContain(skipped("stale-epoch"))
})

async function plugin(options: Record<string, unknown> = {}) {
  const h = createFakeServerContext({ directory: cwd })
  h.setSession(SESSION, session(cwd))
  const setup = await setupPlugin({ ...h.context, options: { lsp: { enabled: false }, ...options } },
    { boot: currentBoot(), warn: (error) => { throw error }, clock: h.clock, log: () => {} })
  await setup.store.create(SESSION, "Ship the change")
  await setup.reader.read(SESSION)
  return h
}

test("#given an active goal and continuable work #when the session goes idle #then goal and ulw-execute continuations arrive separately and ulw-loop stays out", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  const h = await plugin()

  await h.fire("experimental.idle", { sessionID: SESSION, background: [] })

  expect(h.synthetic.map((message) => message.metadata?.kind ?? (message.metadata?.goalID === undefined ? "other" : "goal")))
    .toEqual(["goal", CONTINUATION_KIND])
  expect(h.synthetic.some((message) => message.metadata?.kind === ULW_LOOP_KIND)).toBe(false)
})

test("#given ulw_execute false #when the session goes idle or a running prompt arrives #then no continuation and no steering block", async () => {
  writePlan("## TODOs\n- [ ] 1. Task one\n")
  writeBoulder()
  const h = await plugin({ ulw_execute: false })

  await h.fire("experimental.idle", { sessionID: SESSION, background: [] })
  h.setSession(SESSION, session(cwd, true))
  const input = { sessionID: SESSION, messageID: MESSAGE, prompt: { text: "hello" }, delivery: "steer" } as SessionHookInput<"prompt">
  await h.fire("prompt", input)

  expect(h.synthetic.map((message) => message.metadata?.kind)).toEqual([undefined])
  expect(input.prompt.text).not.toContain("<omo-senpi-ulw-execute>")
})
