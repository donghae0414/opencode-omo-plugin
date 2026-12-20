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

// 실제 서버 E122(2026-12-19 14:22): 멈춘 노드의 step 시작에 어댑터가 다시 interrupt했다. 첫 interrupt가 이미 실행을 멈췄으므로 두 번째는
// `interrupted: false`였고, 두 번째 호출이 첫 호출의 표시를 지웠다. 그래서 그 뒤의 `interrupted` 사건이 사용자 Stop으로 처리되었다.
test("#given a plugin interrupt that stopped the session and a second one that found nothing running #when the interrupted event arrives #then it is still the plugin's own", async () => {
  const answers = [true, false]
  const session = { interrupt: async () => ({ interrupted: answers.shift() ?? false }) }
  const port = createWorkflowSessionPort({ event: scriptedEvents([]).event, session } as never, () => undefined)

  expect(await port.interrupt("node")).toBe(true)
  expect(await port.interrupt("node")).toBe(false)

  expect(port.ownInterrupt("node")).toBe(true)
  expect(port.ownInterrupt("node")).toBe(false)
})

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
