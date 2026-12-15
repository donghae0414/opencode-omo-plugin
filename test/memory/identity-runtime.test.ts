// senpi omo-senpi `components/memory/identity-runtime.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// oh-my-openagent 4cda6c98f2의 latch·lock 대기 테스트 3개(#12355)를 더했다.
// 바꾼 점: 플러그인 설정 결과와 비동기 모델 포트를 쓴다. agent 디렉터리 선택·고정과 launch-facts 범위는 제외했다.
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { existsSync, realpathSync } from "node:fs"
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises"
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

test("#given a held reflection-scheduler lock #when a pass beside the turn reconciles #then it waits for the lock while the default pass defers (#12355)", async () => {
  const root = await mkdtemp(join(tmpdir(), "omo-reconcile-flight-"))
  roots.push(root)
  const paths = buildIdentityPaths(root, "agent-test")
  const identity = identityContext({ identity: "agent-test", paths, durableRoot: paths.root })
  const runtime = createIdentityRuntime(identity, {
    loadConfig,
    cwd: () => root,
    resolveModelRegistry: async () => undefined,
  })
  const probe = spyOn(runtime.store, "readState")
  try {
    await runtime.reconcile()
    const deferred = probe.mock.calls.map(([lockOptions]) => lockOptions?.waitTimeoutMs)
    probe.mockClear()
    await runtime.reconcile(undefined, { onContention: "wait" })
    const waited = probe.mock.calls.map(([lockOptions]) => lockOptions?.waitTimeoutMs)

    expect(deferred.length).toBeGreaterThan(0)
    expect(deferred.every((timeout) => timeout === 0)).toBe(true)
    expect(waited).toEqual(deferred.map(() => undefined))
  } finally {
    probe.mockRestore()
  }
})


// Review 4875313693: a completion temporary too fresh to remove is deferred work no runs/ or reservation write announces.
test("#given a fresh completion temporary a pass had to keep #when it ages past the cleanup threshold #then a later skip-unchanged pass removes it", async () => {
  // given
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "omo-reconcile-latch-temp-")))
  roots.push(root)
  const paths = buildIdentityPaths(root, "agent-test")
  const identity = identityContext({ identity: "agent-test", paths, durableRoot: paths.root })
  const completions = join(identity.identityPaths.reflection, "completions")
  await mkdir(join(identity.identityPaths.reflection, "runs"), { recursive: true })
  await mkdir(completions, { recursive: true })
  const temporary = join(completions, `completion.json.tmp-${crypto.randomUUID()}`)
  await writeFile(temporary, "{}")
  const runtime = createIdentityRuntime(identity, {
    loadConfig,
    cwd: () => root,
    resolveModelRegistry: async () => undefined,
  })
  await runtime.reconcile(undefined, { skipUnchanged: true })
  expect(existsSync(temporary)).toBe(true)

  // when
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  await utimes(temporary, twoDaysAgo, twoDaysAgo)
  await runtime.reconcile(undefined, { skipUnchanged: true })

  // then
  expect(existsSync(temporary)).toBe(false)
})


test("#given a pass that left every run reconciled #when later passes may skip an unchanged identity #then only a new run directory starts another pass", async () => {
  // given
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "omo-reconcile-latch-")))
  roots.push(root)
  const paths = buildIdentityPaths(root, "agent-test")
  const identity = identityContext({ identity: "agent-test", paths, durableRoot: paths.root })
  const runsDir = join(identity.identityPaths.reflection, "runs")
  await mkdir(runsDir, { recursive: true })
  const runtime = createIdentityRuntime(identity, {
    loadConfig,
    cwd: () => root,
    resolveModelRegistry: async () => undefined,
  })
  const passes = spyOn(runtime.store, "readState")
  await runtime.reconcile(undefined, { skipUnchanged: true })
  const afterFirst = passes.mock.calls.length
  expect(afterFirst).toBeGreaterThan(0)

  // when
  await runtime.reconcile(undefined, { skipUnchanged: true })

  // then
  expect(passes.mock.calls.length).toBe(afterFirst)

  // when: a caller that needs a real pass, and then a new run directory
  await runtime.reconcile()
  const afterForced = passes.mock.calls.length
  expect(afterForced).toBeGreaterThan(afterFirst)
  await mkdir(join(runsDir, "run-new"))
  await runtime.reconcile(undefined, { skipUnchanged: true })

  // then
  expect(passes.mock.calls.length).toBeGreaterThan(afterForced)

  // when: the empty run directory goes away, the latch is set again, then another process reserves
  await rm(join(runsDir, "run-new"), { recursive: true })
  await runtime.reconcile(undefined, { skipUnchanged: true })
  const latched = passes.mock.calls.length
  await runtime.reconcile(undefined, { skipUnchanged: true })
  expect(passes.mock.calls.length).toBe(latched)
  // A reservation another process took and then died holding: no run directory was created.
  await writeFile(join(identity.identityPaths.reflection, "pending.json"), "")
  // The pass reads the reservation through these stubs (readState, the stale-queue set-aside that runs first, and
  // the lone-pending promotion prelaunch tries next), so the planted file is only the on-disk signal.
  passes.mockImplementation(async () => ({}))
  const setsAside = spyOn(runtime.store, "setAsidePending").mockImplementation(async () => undefined)
  const promotes = spyOn(runtime.store, "promotePending").mockImplementation(async () => undefined)
  await runtime.reconcile(undefined, { skipUnchanged: true })
  await rm(join(identity.identityPaths.reflection, "pending.json"))

  // then
  expect(passes.mock.calls.length).toBeGreaterThan(latched)

  // when: a pass ends while a reservation is held
  await writeFile(join(identity.identityPaths.reflection, "active.lock"), "")
  await runtime.reconcile()
  const afterHeld = passes.mock.calls.length
  await runtime.reconcile(undefined, { skipUnchanged: true }).catch(() => undefined)

  // then: the latch was not set, so the next turn-end call runs a pass
  expect(passes.mock.calls.length).toBeGreaterThan(afterHeld)
  promotes.mockRestore()
  setsAside.mockRestore()
  passes.mockRestore()
})

