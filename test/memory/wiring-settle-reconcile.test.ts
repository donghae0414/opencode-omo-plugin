// omo 원본 omo-senpi `components/memory/wiring.test.ts`(oh-my-openagent 2253abb938)의 두 turn settle 테스트(#12355)를 옮겼다.
// 바꾼 점: omo는 `createRuntime`으로 가짜 runtime을 넣는다. 이 플러그인 wiring은 그 seam이 없으므로 실제 runtime의 `reconcile`만 바꾼다.
// senpi `extension_handler_stalled` 로그 대신 settle마다 시간 제한을 둔다.
import { expect, spyOn, test } from "bun:test"
import * as identityRuntime from "../../src/memory/identity-runtime"
import { withinDreamTest } from "./dream-trigger.test-support"
import { settleFixture } from "./wiring-settle.test-support"

test("#given a never-resolving reflection reconcile #when two turns settle #then neither waits on it, cancels it or starts another pass, and none starts after it finishes (#12355)", async () => {
  // 준비: 실제 memory wiring이 settle 처리를 하고, runtime의 reconcile만 끝나지 않는다.
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const passSignals: Array<AbortSignal | undefined> = []
  const passOptions: unknown[] = []
  const realCreate = identityRuntime.createIdentityRuntime
  const create = spyOn(identityRuntime, "createIdentityRuntime").mockImplementation((identity, deps) =>
    Object.assign(realCreate(identity, deps), {
      // abort를 무시한다. turn 끝이 이 pass를 기다릴지는 settle 경로만 정한다.
      reconcile: (signal?: AbortSignal, options?: unknown) => {
        passSignals.push(signal)
        passOptions.push(options)
        entered.resolve()
        return release.promise
      },
    }),
  )
  const f = await settleFixture("settle-agent")
  try {
    // 실행: 시간 제한은 확인을 제한할 뿐이고, 검사하는 완료를 대신 주지 않는다.
    await withinDreamTest(f.turn(), "first memory settle")
    await withinDreamTest(entered.promise, "memory reconciliation entered")
    await withinDreamTest(f.turn(), "second memory settle")

    // 확인: 어느 turn 끝도 pass에서 멈추지 않았다. pass는 두 settle보다 오래 살았고 한 번만 시작했다.
    expect(passSignals).toHaveLength(1)
    expect(passSignals[0]?.aborted).toBe(false)
    // 세션 pass는 증분 pass이다. run 디렉터리나 reservation이 바뀌지 않은 turn에서는 바로 돌아온다.
    expect(passOptions).toEqual([expect.objectContaining({ skipUnchanged: true })])

    // 실행: pass가 끝나면 다음 turn은 세션을 reconcile된 상태로 본다.
    release.resolve()
    await withinDreamTest(f.wiring.settledAll(), "memory reconciliation finished")
    await withinDreamTest(f.turn(), "third memory settle")

    // 확인
    expect(passSignals).toHaveLength(1)
    expect(f.logs).toEqual([])
  } finally {
    release.resolve()
    create.mockRestore()
    await f.wiring.stop()
  }
})
