// 리뷰 M1: 대기 입력 감시와 `session.get` 시간값 adapter를 시험한다. 이벤트 모양은 opencode `packages/schema/src/session-event.ts`이고,
// `resume: false` 입력은 세션을 깨우지 않고 inbox에 남는다(opencode `core/src/session/synthetic.ts:45`).
import { describe, expect, it } from "bun:test"
import { createSessionInputWatch, idleProbe } from "../../src/memory/session-input-watch.ts"
import { createFakeServerContext, type ServerEvent } from "../helpers/fake-context.ts"

const event = (type: string, data: Record<string, unknown>) => ({ type, data: { sessionID: "s1", ...data } }) as unknown as ServerEvent

function watched() {
  const host = createFakeServerContext()
  const runs: string[] = []
  const warnings: unknown[] = []
  const watch = createSessionInputWatch(host.context.event, { runChanged: (id) => void runs.push(id), warn: (error) => void warnings.push(error) })
  return { host, watch, runs, warnings }
}

describe("session input watch", () => {
  it("#given an idle session #when a resume:false notice is enqueued #then the probe reports not idle until it is delivered", async () => {
    const { host, watch } = watched()
    host.setSession("s1", { id: "s1", time: { created: 1, busy: 10, idle: 20 } } as never)
    const probe = idleProbe(host.context.session, watch)
    expect(await probe("s1")).toBe(true)

    await host.deliver(event("session.inbox.enqueued", { inboxID: "msg_1", item: { type: "synthetic", delivery: "steer", payload: { text: "done" } } }))
    expect(await probe("s1")).toBe(false)
    expect(await probe("s2-unrelated").catch(() => "no session")).toBe("no session")

    await host.deliver(event("session.inbox.delivered", { inboxID: "msg_1" }))
    expect(await probe("s1")).toBe(true)
  })

  it("#given a pending item #when it is cancelled #then the session counts as idle again", async () => {
    const { host, watch } = watched()
    await host.deliver(event("session.inbox.enqueued", { inboxID: "msg_1", item: { type: "user", delivery: "queue", payload: { text: "later" } } }))
    expect(watch.hasPendingInput("s1")).toBe(true)
    await host.deliver(event("session.inbox.cancelled", { inboxID: "msg_1" }))
    expect(watch.hasPendingInput("s1")).toBe(false)
  })

  it("#given the event stream ends #when the probe runs #then every session counts as having pending input (fail closed)", async () => {
    const warnings: unknown[] = []
    const ended = { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) } as never
    const watch = createSessionInputWatch(ended, { runChanged: () => {}, warn: (error) => void warnings.push(error) })
    await Promise.resolve()
    await Promise.resolve()
    expect(watch.hasPendingInput("s1")).toBe(true)
    expect(warnings).toHaveLength(1)
  })

  it("#given run start and interrupt events #when they arrive #then each reports the run change for its session", async () => {
    const { host, runs } = watched()
    await host.deliver(event("session.execution.started", {}))
    await host.deliver(event("session.execution.interrupted", { reason: "user" }))
    await host.deliver(event("session.execution.succeeded", {}))
    expect(runs).toEqual(["s1", "s1"])
  })

  it("#given session times #when the probe runs #then a run whose busy time is after its idle time is not idle", async () => {
    const { host, watch } = watched()
    const probe = idleProbe(host.context.session, watch)
    host.setSession("s1", { id: "s1", time: { created: 1, busy: 30, idle: 20 } } as never)
    expect(await probe("s1")).toBe(false)
    host.setSession("s1", { id: "s1", time: { created: 1, busy: 30 } } as never)
    expect(await probe("s1")).toBe(false)
    host.setSession("s1", { id: "s1", time: { created: 1 } } as never)
    expect(await probe("s1")).toBe(true)
  })
})
