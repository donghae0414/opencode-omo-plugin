// senpi omo-senpi `components/memory/identity-runtime.test.ts`의 "binds every launch to its own run (#10339)" 절과
// `launch-facts.ts` `factsForScope` 규칙(oh-my-openagent ceec5ecc4b)을 이 플러그인의 배선으로 확인한다.
// fake ctx는 opencode 플러그인 API 모양을 따른다: `session.get`은 세션 정보(`model`이 없으면 기본 모델), `session.context`는 메시지
// 배열, `model.list`는 `{ data }`이다(`src/memory/session-context-resolver.ts`, `worker/model-registry.ts`).
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout.ts"
import { identityContext } from "../../src/memory/context.ts"
import { createIdentityRuntime } from "../../src/memory/identity-runtime.ts"
import { currentLaunchScope, type LaunchScope } from "../../src/memory/launch-facts.ts"
import { createMemoryReflectionWiring } from "../../src/memory/reflection-wiring.ts"
import { memoryConfig } from "../../src/memory/worker/config.ts"
import { readSettings } from "../../src/options.ts"

const settings = (options?: Record<string, unknown>) => readSettings(options, (problem) => { throw new Error(problem) })
const quiet = { info: () => {}, warn: () => {}, error: () => {} }

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

async function identityRoot(name: string) {
  const root = await mkdtemp(join(tmpdir(), `omo-launch-scope-${name}-`))
  roots.push(root)
  const paths = buildIdentityPaths(root, name)
  return { root, session: { identity: name, paths, durableRoot: paths.root } }
}

/** 실제 wiring이다. `model.list`를 열 때까지 launch가 멈추고, `session.get`이 어느 세션을 읽는지 기록한다. */
// 실제 opencode serve의 `session.context` 메시지 모양이다(QA E11 영수증, `test/memory/extractor.test.ts`와 같음). 끝난 turn 하나가 journal의 step이 된다.
const oneTurn = [
  { id: "msg_u1", type: "user", text: "Keep replies short.", time: { created: 1797210346664 } },
  {
    id: "msg_a1", type: "assistant", agent: "build", model: { id: "gpt-6-luna", providerID: "openai" },
    time: { created: 1797210346681 }, content: [{ type: "text", text: "OK." }],
  },
]

async function wiringHarness(name: string, options?: Record<string, unknown>) {
  const { root, session } = await identityRoot(name)
  const gate = Promise.withResolvers<void>()
  const listed = Promise.withResolvers<void>()
  const parentReads: string[] = []
  const launches = { count: 0 }
  const ctx = {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        parentReads.push(sessionID)
        return { id: sessionID }
      },
      context: async () => oneTurn,
    },
    model: {
      list: async () => {
        launches.count += 1
        listed.resolve()
        await gate.promise
        return { data: [] }
      },
    },
    plugin: { list: async () => [] },
  }
  const wiring = createMemoryReflectionWiring(ctx as never, {
    sessions: { get: async () => session as never, peek: () => session as never },
    settings: settings(options),
    directory: root,
    pluginID: "omo",
    notify: async () => {},
    logger: quiet,
    isIdle: async () => false,
    pressureReached: async () => false,
  })
  return { wiring, parentReads, launches, listed: listed.promise, open: () => gate.resolve() }
}

describe("memory reflection launch reads only its own run's parent session (#10339)", () => {
  test("#given session A's launch is waiting #when session B prompts before A's launch reads its facts #then A's launch reads A, never B", async () => {
    // given
    const { wiring, parentReads, open } = await wiringHarness("agent-two-sessions")
    await wiring.prompted("session-a")
    const receipt = await wiring.requestReflection("session-a", {})
    expect(receipt.disposition).toBe("reserved")

    // when
    await wiring.prompted("session-b")
    open()
    await wiring.settledAll()

    // then
    expect(parentReads).toEqual(["session-a"])
  }, 30_000)

  // omo `wiring-runtime.ts:245-252`: trigger launch는 trigger 세션의 사실을 읽는다(`reflection-wiring.ts`의 settle trigger 경로).
  test("#given session A's settle triggers a launch that is waiting #when session B prompts before the launch reads its facts #then the launch reads A, never B", async () => {
    // given: step_count 1이면 첫 settle이 reflection을 예약한다(QA E43의 설정)
    const { wiring, parentReads, launches, listed, open } = await wiringHarness("agent-trigger", { memory: { reflection: { trigger: { step_count: 1 } } } })
    await wiring.prompted("session-a")
    await wiring.journal("session-a")
    await wiring.settled("session-a")
    await listed
    expect(launches.count).toBe(1)

    // when
    await wiring.prompted("session-b")
    open()
    await wiring.settledAll()

    // then
    expect(parentReads).toEqual(["session-a"])
  }, 30_000)

  test("#given B's run is queued behind A's #when A's run ends and the follow-up launches while C is the latest session #then the follow-up reads no parent", async () => {
    // given
    const { wiring, parentReads, launches, open } = await wiringHarness("agent-follow-up")
    await wiring.prompted("session-a")
    expect((await wiring.requestReflection("session-a", {})).disposition).toBe("reserved")
    await wiring.prompted("session-b")
    expect((await wiring.requestReflection("session-b", {})).disposition).toBe("pending")

    // when
    await wiring.prompted("session-c")
    open()
    await wiring.settledAll()

    // then: A's own launch read A; the follow-up for B started from A's run, so it has no parent session
    expect(launches.count).toBe(2)
    expect(parentReads).toEqual(["session-a"])
  }, 30_000)
})

describe("memory identity runtime reconcile binds each launch to the caller only when it is the run's conversation", () => {
  async function runtimeSeeingScopes(name: string) {
    const { root, session } = await identityRoot(name)
    const seen: (LaunchScope | undefined)[] = []
    const runtime = createIdentityRuntime(identityContext(session), {
      loadConfig: () => memoryConfig(settings()),
      cwd: () => root,
      resolveModelRegistry: async () => undefined,
      resolveSessionModel: async () => {
        seen.push(currentLaunchScope())
        return undefined
      },
      logger: quiet,
    })
    return { runtime, seen }
  }

  // reconcile이 받는 run은 앞 host가 남긴 pending run이다(`run-reconciliation-prelaunch.ts`: active가 없으면 promotePending 뒤 launch).
  async function reconcileQueuedRun(name: string, callerSessionId: string) {
    const { runtime, seen } = await runtimeSeeingScopes(name)
    const reserved = await runtime.store.tryReserve({ trigger: "manual", conversationIds: ["conversation-a"], snapshots: [] })
    if (reserved.status !== "active") throw new Error("expected an active manual reservation")
    const readState = runtime.store.readState.bind(runtime.store)
    spyOn(runtime.store, "readState").mockImplementation(async (options) => ({ ...(await readState(options)), active: undefined }))
    spyOn(runtime.store, "promotePending").mockImplementationOnce(async () => reserved.run)
    await runtime.reconcile(undefined, { callerSessionId })
    await runtime.settled()
    return seen
  }

  test("#given a queued run for conversation A #when session B's settle reconciles it #then the launch has no parent session", async () => {
    expect(await reconcileQueuedRun("agent-bind-other", "conversation-b")).toEqual([{ conversationIds: ["conversation-a"] }])
  }, 30_000)

  test("#given a queued run for conversation A #when session A's settle reconciles it #then the launch reads A", async () => {
    expect(await reconcileQueuedRun("agent-bind-own", "conversation-a")).toEqual([
      { conversationIds: ["conversation-a"], sessionId: "conversation-a" },
    ])
  }, 30_000)
})
