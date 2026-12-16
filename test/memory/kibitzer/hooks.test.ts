// senpi omo-senpi components/memory/kibitzer/hooks.test.ts(3be31222a0)를 이식했다.
// 바꾼 점: 호스트 입력 대신 정규화한 사건을 주입한다. 자식은 실행기 경계에서 대체한다.
import { describe, expect, test } from "bun:test"

import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"

import { FakeExtensionAPI } from "./host.test-support"
import { createMemoryIdentityContext, type MemoryIdentityContext } from "./host.test-support"
import { beforeAgentStart } from "./host.test-support"
import type { KibitzerDelivery } from "../../../src/memory/kibitzer/delivery"
import { bindKibitzerInputs, createKibitzerEvents, registerKibitzerHooks, type KibitzerHookSink, type KibitzerHooksOptions } from "../../../src/memory/kibitzer/hooks"
import { createFakeServerContext } from "../../helpers/fake-context.ts"

const identity = createMemoryIdentityContext({
  identity: "agent",
  identityPaths: buildIdentityPaths("/tmp/omo-kibitzer-hooks", "agent"),
  binding: { identity: "agent", repoPathHash: "hash", boundAt: 0 },
})

function context(sessionId: string): { readonly ctx: Record<string, unknown>; dispose(): void } {
  let alive = true
  const ctx = {
    get sessionID() { return sessionId },
    sessionManager: {
      getBranch: async () => [],
      getEntryCount: () => [].length,
      getEntries: async () => [],
    },
    hasPendingMessages: () => false,
    isIdle: () => false,
    alive: () => alive,
  }
  return {
    ctx,
    dispose: () => {
      alive = false
    },
  }
}

interface Recorder {
  readonly sink: KibitzerHookSink
  readonly delivery: KibitzerHooksOptions["delivery"]
  readonly log: string[]
}

function recorder(
  overrides: { readonly sink?: Partial<KibitzerHookSink>; readonly delivery?: Partial<Recorder["delivery"]> } = {},
): Recorder {
  const log: string[] = []
  const alive = (eventCtx: unknown): string => {
    const probe = (eventCtx as { alive?: () => boolean } | undefined)?.alive
    return probe === undefined ? "?" : probe() ? "live" : "disposed"
  }
  return {
    log,
    sink: {
      onPrompt: async (payload, eventCtx) => {
        log.push(`sink:prompt:${alive(eventCtx)}:${String((payload as { prompt?: string }).prompt)}`)
      },
      onToolCall: async (payload, eventCtx) => {
        log.push(`sink:tool_call:${alive(eventCtx)}:${String((payload as { toolName?: string }).toolName)}`)
      },
      onToolResult: async (payload, eventCtx) => {
        log.push(`sink:tool_result:${alive(eventCtx)}:${String((payload as { toolName?: string }).toolName)}`)
      },
      onSettled: async (eventCtx) => {
        log.push(`sink:settled:${alive(eventCtx)}`)
      },
      ...overrides.sink,
    },
    delivery: {
      onToolResult: async (sessionId, _context, eventCtx) => {
        log.push(`delivery:tool_result:${alive(eventCtx)}:${sessionId}`)
      },
      markRunning: (sessionId) => {
        log.push(`delivery:running:${sessionId}`)
      },
      markSettled: (sessionId) => {
        log.push(`delivery:settled:${sessionId}`)
      },
      markToolStarted: (sessionId, toolCallId) => {
        log.push(`delivery:tool_started:${sessionId}:${toolCallId}`)
      },
      markToolFinished: (sessionId, toolCallId) => {
        log.push(`delivery:tool_finished:${sessionId}:${toolCallId}`)
      },
      markTurnEnded: (sessionId) => {
        log.push(`delivery:turn_ended:${sessionId}`)
      },
      ...overrides.delivery,
    },
  }
}

function options(r: Recorder, overrides: Partial<KibitzerHooksOptions> = {}): KibitzerHooksOptions {
  return {
    env: {},
    sink: r.sink,
    delivery: r.delivery,
    resolveContext: () => identity,
    resolveSessionId: (eventCtx) => {
      return (eventCtx as { sessionID?: string }).sessionID
    },
    ...overrides,
  }
}

describe("registerKibitzerHooks", () => {
  test("#given the Kibitzer hooks #when a turn's events dispatch #then every capture runs synchronously on the live ctx, before delivery and before the host disposes it", async () => {
    const pi = new FakeExtensionAPI()
    const r = recorder()
    registerKibitzerHooks(pi, options(r))
    const host = context("session-1")

    const results: unknown[][] = []
    results.push(await pi.dispatch("before_agent_start", beforeAgentStart("recall this"), host.ctx))
    results.push(
      await pi.dispatch(
        "tool_call",
        { toolName: "read", toolCallId: "call-1", input: { path: "README.md" } },
        host.ctx,
      ),
    )
    results.push(
      await pi.dispatch(
        "tool_result",
        { toolName: "read", toolCallId: "call-1", content: [{ type: "text", text: "# readme" }] },
        host.ctx,
      ),
    )
    results.push(
      await pi.dispatch("turn_end", { type: "turn_end", turnIndex: 0, message: {}, toolResults: [] }, host.ctx),
    )
    results.push(await pi.dispatch("agent_settled", {}, host.ctx))
    host.dispose()

    expect(results).toEqual([[undefined], [undefined], [undefined], [undefined], [undefined]])
    expect(r.log).toEqual([
      "delivery:running:session-1",
      "sink:prompt:live:recall this",
      "sink:tool_call:live:read",
      "delivery:tool_started:session-1:call-1",
      "sink:tool_result:live:read",
      "delivery:tool_finished:session-1:call-1",
      "delivery:tool_result:live:session-1",
      "delivery:turn_ended:session-1",
      "delivery:settled:session-1",
      "sink:settled:live",
    ])
  })

  test("#given a preview followed by a real prompt #when before_agent_start dispatches #then preview marks nothing and the real prompt still reaches delivery and the sidecar", async () => {
    // given
    const pi = new FakeExtensionAPI()
    const r = recorder()
    registerKibitzerHooks(pi, options(r))
    const host = context("session-1")

    // when
    const preview = await pi.dispatch(
      "before_agent_start",
      { type: "before_agent_start", prompt: "recall this", preview: true },
      host.ctx,
    )
    expect(preview).toEqual([undefined])
    expect(r.log).toEqual([])
    const real = await pi.dispatch("before_agent_start", beforeAgentStart("recall this"), host.ctx)

    // then
    expect(pi.handlers.find((registration) => registration.event === "before_agent_start")?.options).toEqual({
      previewSafe: true,
    })
    expect(r.log).toEqual(["delivery:running:session-1", "sink:prompt:live:recall this"])
    expect(real).toEqual([undefined])
  })

  test("#given a before_agent_start payload that is not a prompt #when dispatched #then nothing is captured or marked", async () => {
    const pi = new FakeExtensionAPI()
    const r = recorder()
    registerKibitzerHooks(pi, options(r))

    const result = await pi.dispatch("before_agent_start", { type: "before_agent_start" }, context("session-1").ctx)

    expect(result).toEqual([undefined])
    expect(r.log).toEqual([])
  })

  test.each(["SENPI_MEMORY_REFLECTION", "SENPI_MEMORY_FACTS"])(
    "#given a %s child process #when hooks dispatch #then no event reaches the sidecar",
    async (sentinel) => {
      const pi = new FakeExtensionAPI()
      const r = recorder()
      registerKibitzerHooks(pi, options(r, { env: { [sentinel]: "1" } }))
      const host = context("child")

      const results = [
        await pi.dispatch("before_agent_start", beforeAgentStart("recall this"), host.ctx),
        await pi.dispatch("tool_call", { toolName: "read", input: { path: "README.md" } }, host.ctx),
        await pi.dispatch("tool_result", { toolName: "read", content: [] }, host.ctx),
        await pi.dispatch("agent_settled", {}, host.ctx),
      ]

      expect(results).toEqual([[undefined], [undefined], [undefined], [undefined]])
      expect(r.log.filter((line) => line.startsWith("sink:"))).toEqual([])
    },
  )

  test("#given a tool_result for an unbound session #when dispatched #then the event is still captured and delivery is skipped", async () => {
    const pi = new FakeExtensionAPI()
    const r = recorder()
    registerKibitzerHooks(pi, options(r, { resolveContext: () => undefined }))

    await pi.dispatch("tool_result", { toolName: "read", content: [] }, context("unbound").ctx)

    expect(r.log).toEqual(["sink:tool_result:live:read"])
  })

  test("#given a sink that throws on tool_call #when dispatched #then the handler resolves undefined and warns once", async () => {
    const pi = new FakeExtensionAPI()
    const warnings: unknown[][] = []
    const r = recorder({
      sink: {
        onToolCall: async () => {
          throw new Error("boom")
        },
      },
    })
    registerKibitzerHooks(
      pi,
      options(r, {
        logger: {
          warn: (...args) => {
            warnings.push(args)
          },
          info: () => {},
          error: () => {},
        },
      }),
    )

    const result = await pi.dispatch("tool_call", { toolName: "read", input: {} }, context("session-warning").ctx)

    expect(result).toEqual([undefined])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.[0]).toBe("omo-senpi kibitzer tool_call capture failed")
  })

  test("#given a delivery whose onToolResult rejects #when tool_result dispatches #then the capture still happened, the handler resolves undefined and a warning is logged", async () => {
    const pi = new FakeExtensionAPI()
    const warnings: unknown[][] = []
    const r = recorder({
      delivery: {
        onToolResult: async () => {
          throw new Error("boom")
        },
      },
    })
    registerKibitzerHooks(
      pi,
      options(r, {
        logger: {
          warn: (...args) => {
            warnings.push(args)
          },
          info: () => {},
          error: () => {},
        },
      }),
    )

    const result = await pi.dispatch("tool_result", { toolName: "read", content: [] }, context("session-warning").ctx)

    expect(result).toEqual([undefined])
    expect(r.log).toEqual(["sink:tool_result:live:read"])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.[0]).toBe("omo-senpi kibitzer tool_result delivery failed")
  })

  test("#given a stale session resolver #when before_agent_start dispatches #then it returns undefined and warns", async () => {
    const pi = new FakeExtensionAPI()
    const warnings: unknown[] = []
    const r = recorder()
    registerKibitzerHooks(
      pi,
      options(r, {
        resolveSessionId: () => {
          throw new Error("stale context")
        },
        logger: {
          warn: (_message, details) => {
            warnings.push(details)
          },
          info: () => {},
          error: () => {},
        },
      }),
    )

    const result = await pi.dispatch("before_agent_start", beforeAgentStart("recall this"), context("stale").ctx)

    expect(result).toEqual([undefined])
    expect(warnings).toHaveLength(1)
    expect(r.log).toEqual([])
  })
})

// opencode는 입력이 기록에 들어갈 때 입력마다 session.inbox.delivered를 한 번 낸다(core/src/session/inbox.ts:592-610).
describe("bindKibitzerInputs", () => {
  async function inputs(allowed: { value: boolean }) {
    const host = createFakeServerContext({ directory: "/tmp/omo-kibitzer-inputs" })
    const events = createKibitzerEvents()
    const woken: string[] = []
    events.on("before_agent_start", (payload) => { woken.push((payload as { prompt: string }).prompt) })
    await bindKibitzerInputs(host.context as never, events, { warn: () => {}, allow: async () => allowed.value, hasPendingInput: () => false })
    const event = (type: string, data: Record<string, unknown>) => host.deliver({ type, data: { sessionID: "ses_main", ...data } } as never)
    return { host, woken, event }
  }

  test("an input wakes once in its run; its id is dropped when the run ends", async () => {
    const f = await inputs({ value: true })
    f.host.setMessages("ses_main", [{ type: "user", id: "msg_1", text: "FIRST" }] as never)
    await f.event("session.inbox.delivered", { inboxID: "msg_1" })
    await f.event("session.inbox.delivered", { inboxID: "msg_1" })
    expect(f.woken).toEqual(["FIRST"])
    await f.event("session.execution.succeeded", {})
    await f.event("session.inbox.delivered", { inboxID: "msg_1" })
    expect(f.woken).toEqual(["FIRST", "FIRST"])
  })

  test("bodies are kept only for watched sessions, and an unqueued body is dropped when the run ends", async () => {
    const allowed = { value: false }
    const f = await inputs(allowed)
    f.host.setMessages("ses_main", [
      { type: "user", id: "msg_off", text: "OFF_FROM_HISTORY" },
      { type: "user", id: "msg_failed", text: "FAILED_FROM_HISTORY" },
      { type: "user", id: "msg_queued", text: "QUEUED_FROM_HISTORY" },
    ] as never)
    await f.host.fire("prompt", { sessionID: "ses_main", messageID: "msg_off", prompt: { text: "OFF_FROM_HOOK" } } as never)
    allowed.value = true
    await f.host.fire("prompt", { sessionID: "ses_main", messageID: "msg_failed", prompt: { text: "FAILED_FROM_HOOK" } } as never)
    await f.event("session.inbox.enqueued", { inboxID: "msg_queued", item: { type: "user", delivery: "queue", payload: { text: "QUEUED_FROM_HOOK" } } })
    await f.event("session.execution.succeeded", {})
    for (const inboxID of ["msg_off", "msg_failed", "msg_queued"]) await f.event("session.inbox.delivered", { inboxID })
    expect(f.woken).toEqual(["OFF_FROM_HISTORY", "FAILED_FROM_HISTORY", "QUEUED_FROM_HOOK"])
  })
})
