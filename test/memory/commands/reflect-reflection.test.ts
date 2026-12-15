// senpi omo-senpi `components/memory/commands/reflect.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: opencode 명령 포트에 요청을 보내고 알림 또는 명령 오류를 검사한다.
import { describe, expect, test } from "bun:test"
import type { Notice } from "../../../src/goal/notice.ts"
import type { MemoryCommandDeps } from "../../../src/memory/commands/shared.ts"
import { readSettings } from "../../../src/options.ts"
import { createFakeServerContext } from "../../helpers/fake-context.ts"
import { fixture, SESSION } from "./fixture.ts"
import { runReflect } from "../../../src/memory/commands/reflect.ts"
import type { ManualReflectionReceipt, ManualReflectionRequest } from "../../../src/memory/reflection-wiring.ts"
const TEST_IDENTITY = "test-memory"

function memorySettings(memory: Readonly<Record<string, unknown>> = {}) {
  return readSettings({ memory }, (problem) => { throw new Error(problem) }).memory
}

async function harness(memory: Readonly<Record<string, unknown>> = {}, unbound = false) {
  const f = await fixture()
  const notices: Notice[] = []
  const deps: MemoryCommandDeps = {
    settings: memorySettings({ ...memory, ...("agents" in memory && typeof memory.agents === "object" && memory.agents !== null && TEST_IDENTITY in memory.agents
      ? { agents: { [f.identity]: memory.agents[TEST_IDENTITY] } } : {}) }),
    sessions: unbound ? { get: async () => undefined } : f.sessions,
    session: createFakeServerContext().context.session,
    notify: async (sessionID, notice) => { expect(sessionID).toBe(SESSION); notices.push(notice) },
    bustPromptCache: () => {},
  }
  return { deps, notices }
}

async function reflect(options: {
  readonly memory?: Readonly<Record<string, unknown>>
  readonly noSink?: boolean
  readonly unbound?: boolean
  readonly receipt?: ManualReflectionReceipt
} = {}) {
  const { deps, notices } = await harness(options.memory, options.unbound)
  const requests: ManualReflectionRequest[] = []
  const commandDeps = options.noSink ? deps : {
    ...deps,
    requestReflection: async (sessionID: string, request: ManualReflectionRequest) => {
      expect(sessionID).toBe(SESSION)
      requests.push(request)
      return options.receipt ?? { disposition: "reserved", runId: "run-1" } as const
    },
  }
  return { requests, notices, invoke: (args = "") => runReflect(commandDeps, SESSION, args) }
}

describe("/reflect", () => {
  test("reserves free-text focus without a recent filter and reports the run ID", async () => {
    const { invoke, requests, notices } = await reflect()
    await invoke("tighten commit rules")
    expect(requests).toHaveLength(1)
    expect(requests[0]?.focus).toBe("tighten commit rules")
    expect(requests[0]?.recentN).toBeUndefined()
    expect(notices.at(-1)?.message).toContain("reserved")
    expect(notices.at(-1)?.message).toContain("run-1")
    expect(notices.at(-1)?.variant).toBe("info")
  })

  test("splits the recent count from the focus text", async () => {
    const { invoke, requests } = await reflect()
    await invoke("--recent 5 keep it short")
    expect(requests[0]?.recentN).toBe(5)
    expect(requests[0]?.focus).toBe("keep it short")
  })

  test("splits the conversation IDs into the request", async () => {
    const { invoke, requests } = await reflect()
    await invoke("--conversation sess-a,sess-b")
    expect(requests[0]?.conversationIds).toEqual(["sess-a", "sess-b"])
  })

  test("reports a queued request and its run ID when a run is active", async () => {
    const { invoke, notices } = await reflect({ receipt: { disposition: "pending", runId: "run-7" } })
    await invoke()
    expect(notices.at(-1)?.message).toContain("queued")
    expect(notices.at(-1)?.message).toContain("run-7")
  })

  test("rejects a non-numeric --recent without requesting reflection", async () => {
    const { invoke, requests, notices } = await reflect()
    await expect(invoke("--recent soon")).rejects.toThrow("--recent expects a positive integer")
    expect(requests).toHaveLength(0)
    expect(notices).toEqual([])
  })

  test("reports an actionable error when the reflection sink is absent", async () => {
    const { invoke, notices } = await reflect({ noSink: true })
    await expect(invoke()).rejects.toThrow("reflection is not available")
    expect(notices).toEqual([])
  })

  test("rejects an unbound session without requesting reflection", async () => {
    const { invoke, requests } = await reflect({ unbound: true })
    await expect(invoke()).rejects.toThrow("not bound")
    expect(requests).toHaveLength(0)
  })

  test.each([
    { reflection: { enabled: false } },
    { agents: { [TEST_IDENTITY]: { reflection: { enabled: false } } } },
  ])("rejects reflection disabled by %j without submitting a request", async (memory) => {
    const { invoke, requests, notices } = await reflect({ memory })
    await expect(invoke()).rejects.toThrow("reflection is disabled")
    expect(requests).toHaveLength(0)
    expect(notices).toEqual([])
  })
})
