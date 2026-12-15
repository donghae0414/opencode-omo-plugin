// 리뷰 m6: dream idle 타이머의 초기화를 `registerMemory`가 등록한 훅과 이벤트로 시험한다. 훅 연결 하나를 지우면 실패한다.
// 이벤트 모양은 opencode `packages/schema/src/session-event.ts`(`InboxEnqueued`, `Execution.Started`, `Execution.Interrupted`)이다.
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readSettings } from "../../src/options.ts"
import { registerMemory } from "../../src/memory/register.ts"
import { createFakeServerContext, type ServerEvent } from "../helpers/fake-context.ts"
import { FakeScheduler } from "./dream-trigger.test-support"

let root = ""
let work = ""

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "memory-dream-hooks-")))
  work = join(root, "proj")
  mkdirSync(work)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

async function armed() {
  const host = createFakeServerContext({ directory: work })
  host.setSession("s1", { id: "s1", time: { created: 1 } } as never)
  const scheduler = new FakeScheduler()
  const warnings: unknown[] = []
  const registered = await registerMemory(host.context, readSettings({ memory: {} }, () => {}).memory, {
    warn: (error) => void warnings.push(error),
    log: () => {},
    notify: async () => {},
    memoryRoot: join(root, "memory"),
    dreamScheduler: scheduler,
  })
  await host.fire("prompt", { sessionID: "s1", messageID: "m1", prompt: { text: "hello" }, delivery: "steer" } as never)
  await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
  const timer = scheduler.latest()
  expect(timer.cancelled).toBe(false)
  return { host, scheduler, registered, timer, warnings }
}

const event = (type: string, data: Record<string, unknown>) => ({ type, data: { sessionID: "s1", ...data } }) as unknown as ServerEvent

describe("dream idle timer through the registered hooks", () => {
  it("#given an armed idle timer #when a new prompt arrives #then the timer is cancelled", async () => {
    const { host, timer } = await armed()
    await host.fire("prompt", { sessionID: "s1", messageID: "m2", prompt: { text: "again" }, delivery: "steer" } as never)
    expect(timer.cancelled).toBe(true)
  })

  it("#given an armed idle timer #when a run starts without the prompt hook (synthetic wake) #then the timer is cancelled", async () => {
    const { host, timer } = await armed()
    await host.deliver(event("session.execution.started", {}))
    expect(timer.cancelled).toBe(true)
  })

  it("#given an armed idle timer #when the run is interrupted #then the timer is cancelled", async () => {
    const { host, timer } = await armed()
    await host.deliver(event("session.execution.interrupted", { reason: "user" }))
    expect(timer.cancelled).toBe(true)
  })

  it("#given an armed idle timer #when a compaction starts and reading the session fails #then the timer is still cancelled", async () => {
    const { host, timer, warnings } = await armed()
    host.failAlways("session.context", new Error("context unavailable"))
    await host.fire("compaction", { sessionID: "s1" } as never)
    expect(timer.cancelled).toBe(true)
    expect(warnings.length).toBeGreaterThan(0)
  })

  it("#given an armed idle timer #when the plugin starts to stop #then the timer is cancelled before the drain runs and a later settle arms nothing", async () => {
    const { host, scheduler, registered, timer } = await armed()
    const stopping = registered.stop()
    expect(timer.cancelled).toBe(true)
    await stopping
    const before = scheduler.scheduled.length
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    expect(scheduler.scheduled).toHaveLength(before)
  })
})
