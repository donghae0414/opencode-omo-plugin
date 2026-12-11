import { describe, expect, test } from "bun:test"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { currentBoot } from "../../src/goal/store"
import { LOOP_GUARD_SOURCE, registerLoopGuard } from "../../src/loop-guard/hook"
import {
  buildLoopGuardBlockReason, buildLoopGuardHardStopSteer, buildLoopGuardHardStopWarning,
} from "../../src/loop-guard/notice"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"

type Before = ToolHooks["execute.before"]
type Synthetic = Parameters<ReturnType<typeof createFakeServerContext>["context"]["session"]["synthetic"]>[0]

const SESSION = "ses_lg"

function call(tool: string, input: unknown, codemode = false): Before {
  return {
    tool, input, codemode, sessionID: SESSION as Before["sessionID"], agent: "build" as Before["agent"],
    messageID: "msg_1" as Before["messageID"], id: "call_1" as Before["id"],
  }
}

async function harness() {
  const host = createFakeServerContext()
  let recovered: (input: Synthetic) => void = () => {}
  const recovery = new Promise<Synthetic>((resolve) => { recovered = resolve })
  const session = {
    ...host.context.session,
    synthetic: (input: Synthetic) => {
      const result = host.context.session.synthetic(input)
      if (input.metadata?.kind === "recovery") void result.then(() => recovered(input))
      return result
    },
  }
  const warnings: unknown[] = []
  await registerLoopGuard({ ...host.context, session }, (error) => void warnings.push(error))
  /** 호출 하나를 훅에 넣는다. 훅이 막으면 오류 메시지를, 아니면 undefined를 돌려준다. */
  const run = async (tool: string, input: unknown, codemode = false) => {
    try {
      await host.fireTool("execute.before", call(tool, input, codemode))
      return undefined
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
  const notices = () => host.synthetic.filter((item) => item.metadata?.source === LOOP_GUARD_SOURCE)
  return { host, run, notices, recovery, warnings }
}

const READ = { path: "src/a.ts" }

describe("loop-guard", () => {
  test("the third identical call sends the identical reminder as a steer synthetic and still runs", async () => {
    // given
    const { run, notices } = await harness()

    // when
    const results = [await run("read", READ), await run("read", READ), await run("read", { ...READ })]

    // then
    expect(results).toEqual([undefined, undefined, undefined])
    expect(notices().map((item) => [item.description, item.resume, item.metadata?.kind])).toEqual([
      ["⚠ Loop guard · identical calls ×3 (read)", false, "identical"],
    ])
    expect(notices()[0]?.text).toContain("LOOP GUARD - IDENTICAL TOOL CALLS: you called `read` 3 times in a row")
  })

  test("after two ignored reminders the guard blocks, then interrupts and queues a recovery turn", async () => {
    // given
    const { host, run, notices, recovery } = await harness()

    // when
    const results: (string | undefined)[] = []
    for (let i = 0; i < 9; i++) results.push(await run("read", READ))
    const recovered = await recovery

    // then
    expect(results).toEqual([
      undefined, undefined, undefined, undefined, undefined, undefined,
      buildLoopGuardBlockReason("read", 1), buildLoopGuardBlockReason("read", 2), buildLoopGuardBlockReason("read", 3),
    ])
    expect(notices().map((item) => item.metadata?.kind)).toEqual(["identical", "identical", "escalation", "recovery"])
    expect(notices()[2]).toMatchObject({
      text: buildLoopGuardHardStopWarning("read", 3), description: "! Loop guard · turn interrupted (read)", resume: false,
    })
    expect(recovered.text).toBe(buildLoopGuardHardStopSteer("read"))
    expect(recovered.resume).toBeUndefined()
    expect(host.interrupts).toEqual([{ sessionID: SESSION }])
    expect(host.waits).toEqual([{ sessionID: SESSION }])
  })

  test("a later hard stop in the same episode interrupts again without a second escalation or recovery", async () => {
    // given
    const { host, run, notices, recovery } = await harness()
    for (let i = 0; i < 9; i++) await run("read", READ)
    await recovery

    // when
    const result = await run("read", READ)
    await host.clock.advance(0)

    // then
    expect(result).toBe(buildLoopGuardBlockReason("read", 4))
    expect(host.interrupts).toHaveLength(2)
    expect(notices().map((item) => item.metadata?.kind)).toEqual(["identical", "identical", "escalation", "recovery"])
  })

  test("a different call ends the episode, so the next identical run starts over", async () => {
    // given
    const { run } = await harness()
    for (let i = 0; i < 6; i++) await run("read", READ)

    // when
    const different = await run("grep", { pattern: "x" })
    const again = [await run("read", READ), await run("read", READ)]

    // then
    expect([different, ...again]).toEqual([undefined, undefined, undefined])
  })

  test("a user prompt clears the session's history", async () => {
    // given
    const { host, run, notices } = await harness()
    await run("read", READ)
    await run("read", READ)

    // when
    await host.fire("prompt", { sessionID: SESSION } as never)
    await run("read", READ)

    // then
    expect(notices()).toEqual([])
  })

  test("calls inside Code Mode are not counted", async () => {
    // given
    const { run, notices } = await harness()

    // when
    for (let i = 0; i < 9; i++) await run("read", READ, true)

    // then
    expect(notices()).toEqual([])
  })

  test("five near-identical reads of one file send the near-identical reminder; distinct files do not", async () => {
    // given
    const same = await harness()
    const distinct = await harness()

    // when
    for (let i = 1; i <= 5; i++) await same.run("read", { path: "src/a.ts", offset: i * 10 })
    for (let i = 1; i <= 5; i++) await distinct.run("read", { path: `src/f${i}.ts`, offset: 10 })

    // then
    expect(same.notices().map((item) => item.description)).toEqual(["⚠ Loop guard · near-identical calls ×5 (read)"])
    expect(distinct.notices()).toEqual([])
  })

  test("a two-call rotation repeated three times sends the pattern reminder", async () => {
    // given
    const { run, notices } = await harness()

    // when
    for (let i = 0; i < 3; i++) {
      await run("read", READ)
      await run("grep", { pattern: "x" })
    }

    // then
    expect(notices().map((item) => item.description)).toEqual(["⚠ Loop guard · repeating pattern ×3 (period 2)"])
    expect(notices()[0]?.text).toContain("repeat the cycle [read -> grep] 3 times (period 2)")
  })

  test("setupPlugin registers the guard", async () => {
    // given
    const host = createFakeServerContext()
    await setupPlugin({ ...host.context, options: { lsp: { enabled: false } } }, {
      boot: currentBoot(), warn: () => {}, clock: host.clock,
    })

    // when
    for (let i = 0; i < 3; i++) await host.fireTool("execute.before", call("read", READ))

    // then
    expect(host.synthetic.filter((item) => item.metadata?.source === LOOP_GUARD_SOURCE)).toHaveLength(1)
  })
})
