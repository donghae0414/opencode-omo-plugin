import { expect, test } from "bun:test"
import { createWorkflowSessionPort } from "../../../src/workflow/adapter/opencode-sessions"
import type { WorkflowSessionEvent } from "../../../src/workflow/adapter/types"

type Scripted = { readonly events: readonly string[]; readonly failure?: Error }

// @opencode/plugin 2.5.1 `dist/promise/adapter.js:18-43`의 사건 스트림을 따른다. 호스트 스트림이 끝나면 반복도 끝나고,
// 호스트 스트림이 실패하면 `next`가 거부된다. 구독은 부를 때마다 새 스트림을 연다.
function scriptedEvents(streams: readonly Scripted[]) {
  let opened = 0
  const subscribe = () => {
    const script = streams[opened++] ?? { events: [] }
    return {
      async *[Symbol.asyncIterator]() {
        for (const sessionID of script.events) yield { type: "session.execution.started", data: { sessionID } }
        if (script.failure) throw script.failure
        if (opened >= streams.length) await new Promise(() => {})
      },
    }
  }
  return { event: { subscribe }, opened: () => opened }
}

function collect(count: number) {
  const seen: string[] = []
  const done = Promise.withResolvers<void>()
  const listener = (event: WorkflowSessionEvent) => {
    seen.push(event.sessionID)
    if (seen.length === count) done.resolve()
    if (event.sessionID === "throws") throw new Error("listener failed")
  }
  return { seen, done: done.promise, listener }
}

test("a listener failure is reported and later events still arrive", async () => {
  const events = scriptedEvents([{ events: ["throws", "next"] }])
  const warnings: unknown[] = []
  const port = createWorkflowSessionPort({ ...events, session: {} } as never, (error) => void warnings.push(error))
  const { seen, done, listener } = collect(2)
  const stop = port.subscribe(listener)
  await done
  stop()
  expect(seen).toEqual(["throws", "next"])
  expect(warnings).toEqual([new Error("listener failed")])
})

test("an ended or failed event stream is opened again until the subscription stops", async () => {
  const failure = new Error("stream failed")
  const events = scriptedEvents([{ events: ["first"] }, { events: ["second"], failure }, { events: ["third"] }])
  const warnings: unknown[] = []
  const port = createWorkflowSessionPort({ ...events, session: {} } as never, (error) => void warnings.push(error))
  const { seen, done, listener } = collect(3)
  const stop = port.subscribe(listener)
  await done
  stop()
  expect(seen).toEqual(["first", "second", "third"])
  expect(events.opened()).toBe(3)
  expect(warnings).toContain(failure)
})
