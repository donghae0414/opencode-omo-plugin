// senpi omo-senpi `components/memory/identity-runtime.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 플러그인 설정 결과와 비동기 모델 포트를 쓴다. agent 디렉터리 선택·고정과 launch-facts 범위는 제외했다.
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout.ts"

import { identityContext } from "../../src/memory/context.ts"
import { createIdentityRuntime } from "../../src/memory/identity-runtime.ts"
import { memoryConfig } from "../../src/memory/worker/config.ts"
import { readSettings } from "../../src/options.ts"

function loadConfig() {
  return memoryConfig(readSettings(undefined, (problem) => { throw new Error(problem) }))
}

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

describe("memory identity runtime", () => {
  const kinds = ["manual", "different", "aborted", "shared", "success", "failure"] as const
  test.each(kinds)(
    "#given overlapping identity observers (%s) #when the owner settles #then cancellation belongs to each caller",
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), "omo-reconcile-flight-"))
      roots.push(root)
      const paths = buildIdentityPaths(root, "agent-test")
      const identity = identityContext({ identity: "agent-test", paths, durableRoot: paths.root })
      const runtime = createIdentityRuntime(identity, {
        loadConfig,
        cwd: () => root,
        resolveModelRegistry: async () => undefined,
      })
      const state = await runtime.store.readState()
      const readState = runtime.store.readState.bind(runtime.store)
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<typeof state>()
      const probe = spyOn(runtime.store, "readState")
        .mockImplementationOnce(() => {
          entered.resolve()
          return release.promise
        })
        .mockImplementation(readState)
      const controller = new AbortController()
      const joiner = new AbortController()
      const reason = new DOMException("Settle observer budget exhausted", "TimeoutError")
      const ownReason = new Error("joining observer retired")
      const failure = new Error("reservation read failed")
      // 참여 호출별 신호와 결과를 비교한다(#11277).
      type Kind = (typeof kinds)[number]
      const secondSignal: Record<Kind, AbortSignal | undefined> = {
        manual: undefined,
        different: joiner.signal,
        aborted: joiner.signal,
        shared: controller.signal,
        success: joiner.signal,
        failure: joiner.signal,
      }
      const firstOutcome: Record<Kind, unknown> = {
        manual: reason,
        different: reason,
        aborted: reason,
        shared: reason,
        success: undefined,
        failure,
      }
      const secondOutcome: Record<Kind, unknown> = {
        manual: undefined,
        different: undefined,
        aborted: ownReason,
        shared: reason,
        success: undefined,
        failure,
      }
      const probeCalls: Record<Kind, number> = {
        manual: 3,
        different: 3,
        aborted: 1,
        shared: 1,
        success: 2,
        failure: 1,
      }
      const first = runtime.reconcile(controller.signal).catch((error: unknown) => error)
      const second = runtime.reconcile(secondSignal[kind]).catch((error: unknown) => error)
      try {
        await entered.promise
        expect(probe).toHaveBeenCalledTimes(1)
        if (kind === "aborted") joiner.abort(ownReason)
        if (kind !== "success") controller.abort(reason)
        if (kind === "failure") release.reject(failure)
        else release.resolve(state)
        expect(await first).toBe(firstOutcome[kind])
        expect(await second).toBe(secondOutcome[kind])
        expect(probe).toHaveBeenCalledTimes(probeCalls[kind])
        probe.mockRestore()
        await runtime.reconcile()
      } finally {
        release.resolve(state)
        await Promise.all([first, second])
        probe.mockRestore()
      }
    },
  )

  test("#given a foreign-abort retry #when a later joiner's flight aborts too #then the retry still runs under its own signal and completes (#11277)", async () => {
    const root = await mkdtemp(join(tmpdir(), "omo-reconcile-flight-"))
    roots.push(root)
    const paths = buildIdentityPaths(root, "agent-test")
    const identity = identityContext({ identity: "agent-test", paths, durableRoot: paths.root })
    const runtime = createIdentityRuntime(identity, {
      loadConfig,
      cwd: () => root,
      resolveModelRegistry: async () => undefined,
    })
    const state = await runtime.store.readState()
    const readState = runtime.store.readState.bind(runtime.store)
    const enteredFirst = Promise.withResolvers<void>()
    const enteredSecond = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<typeof state>()
    const releaseSecond = Promise.withResolvers<typeof state>()
    const probe = spyOn(runtime.store, "readState")
      .mockImplementationOnce(() => {
        enteredFirst.resolve()
        return releaseFirst.promise
      })
      .mockImplementationOnce(() => {
        enteredSecond.resolve()
        return releaseSecond.promise
      })
      .mockImplementation(readState)
    const owner = new AbortController()
    const claimer = new AbortController()
    const lateJoiner = new AbortController()
    const ownerReason = new DOMException("Settle observer budget exhausted", "TimeoutError")
    const claimerReason = new DOMException("second observer retired", "TimeoutError")
    const first = runtime.reconcile(owner.signal).catch((error: unknown) => error)
    // 두 번째 호출이 첫 번째 재시도를 시작한다.
    const second = runtime.reconcile(claimer.signal).catch((error: unknown) => error)
    const third = runtime.reconcile(lateJoiner.signal).catch((error: unknown) => error)
    await enteredFirst.promise
    expect(probe).toHaveBeenCalledTimes(1)
    owner.abort(ownerReason)
    releaseFirst.resolve(state)
    await enteredSecond.promise
    expect(probe).toHaveBeenCalledTimes(2)
    claimer.abort(claimerReason)
    releaseSecond.resolve(state)
    expect(await first).toBe(ownerReason)
    expect(await second).toBe(claimerReason)
    expect(await third).toBe(undefined)
    probe.mockRestore()
    await runtime.reconcile()
  })

})
