// omo 원본 omo-senpi `components/memory/transient-sweep-once.ts`(oh-my-openagent ceec5ecc4b, omo #12900)를 그대로 옮겼다.
// 프로세스 하나에서 memory 루트마다 한 번, 등록 경로 밖에서 sweep한다. 정리 대상은 적어도 하루 지난 것이므로 그 간격에 한 번이면
// 된다. 첫 등록이 루트를 claim하고 unref한 지연 뒤에 시작한다. claim은 TRANSIENT_RUN_MAX_AGE_MS 뒤에 끝나므로 오래 사는 서버는
// 그 뒤의 첫 등록에서 다시 sweep한다. 지연된 sweep이 시작하기 전에 마지막 등록이 해제되면 claim을 돌려준다. claim은 registry
// symbol로 `globalThis`에 두므로, 한 프로세스에 로드된 이 모듈의 모든 사본(opencode는 디렉터리마다 플러그인 인스턴스를 만듦)이 나눠 쓴다.
import { realpathSync } from "./core/fs/resilient"
import { TRANSIENT_RUN_MAX_AGE_MS } from "./transient-sweep.ts"

const CLAIMS = Symbol.for("omo.memory.transient-sweep.claims")

const TRANSIENT_SWEEP_DEFER_MS = 1_000

export interface TransientSweepSchedule {
  readonly cancel: () => void
}

interface SweepClaim {
  readonly claimedAt: number
  /** 이 루트를 아직 잡고 있는 등록이다. 마지막 등록이 해제될 때 claim을 놓는다(omo #12900). */
  readonly holders: Set<object>
  readonly timer: ReturnType<typeof setTimeout>
  started: boolean
}

type ClaimHolder = { [CLAIMS]?: Map<string, SweepClaim> }

function claimedRoots(): Map<string, SweepClaim> {
  const holder = globalThis as ClaimHolder
  holder[CLAIMS] ??= new Map<string, SweepClaim>()
  return holder[CLAIMS]
}

// 심볼릭 링크나 끝 구분자로 닿은 루트도 같은 루트이다. 쓴 문자열을 key로 쓰면 표기마다 한 번씩 sweep했다(omo #12900).
function sweepKey(memoryRoot: string): string {
  try {
    return realpathSync(memoryRoot)
  } catch {
    return memoryRoot
  }
}

export function scheduleTransientSweepOnce(input: {
  readonly memoryRoot: string
  readonly start: () => void
  readonly deferMs?: number
  readonly now?: () => number
}): TransientSweepSchedule | undefined {
  const claims = claimedRoots()
  const claimedAt = (input.now ?? Date.now)()
  const key = sweepKey(input.memoryRoot)
  const existing = claims.get(key)
  if (existing !== undefined && claimedAt - existing.claimedAt < TRANSIENT_RUN_MAX_AGE_MS) {
    // 뒤의 등록도 claim을 잡는다. 이 루트의 다른 등록이 열려 있는 동안 claim한 쪽의 해제만으로 지연된 sweep을 취소하지 않는다.
    existing.holders.add({})
    return undefined
  }
  if (existing !== undefined && !existing.started) clearTimeout(existing.timer)
  const holder = {}
  const claim: SweepClaim = {
    claimedAt,
    holders: new Set([holder]),
    timer: setTimeout(() => {
      claim.started = true
      input.start()
    }, input.deferMs ?? TRANSIENT_SWEEP_DEFER_MS),
    started: false,
  }
  claim.timer.unref?.()
  claims.set(key, claim)
  return {
    cancel: () => {
      claim.holders.delete(holder)
      // 이 루트의 다른 등록이 아직 열려 있다. claim과 sweep은 그대로 둔다.
      if (claim.holders.size > 0) return
      if (!claim.started) clearTimeout(claim.timer)
      if (claims.get(key) === claim) claims.delete(key)
    },
  }
}
