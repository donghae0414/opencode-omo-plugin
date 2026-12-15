// omo 원본 omo-senpi `components/memory/wiring-shutdown.ts`(`runMemorySessionShutdown`, oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점(오너 결정 B3b-Q3):
// - senpi는 세션마다 `session_shutdown`에서 부른다. 이 플러그인은 opencode 서버가 플러그인을 끌 때(`register.ts`의 `stop`, senpi quit과
//   같은 자리)만 부른다. 그때 바인딩된 세션마다 reason "quit"으로 실행한다. 모든 세션이 하나의 1500 ms 기한을 같이 쓴다.
//   `session.deleted`에서는 부르지 않는다.
// - 이 플러그인에 없는 부분(status 줄, recall corpus cache, Kibitzer, prompt cache, 세션별 분리 reconcile)의 settle은 없다.
// - facts 취소는 senpi처럼 identity마다가 아니라 추출기 하나(`extractor.ts` `stop`)이다. 한 번 시작하고 세션마다 같은 작업을 기한과 겨룬다.
import type { InFlightReads } from "./core/compile/in-flight-reads"
import type { ShutdownDrain, ShutdownDrainInput } from "./shutdown-drain"

interface Settles {
  settled(): Promise<void>
}

export interface MemorySessionShutdownParts {
  readonly shutdownDrain: ShutdownDrain
  readonly maintenance: Settles & { dispose(): void }
  readonly launches: Settles
  /** 아직 실행 중인 memory 작업이다(분리된 dream·pressure 요청). */
  readonly work: InFlightReads
  /** 실행 중인 facts 추출의 취소이다. 이미 시작한 같은 작업을 돌려준다. */
  readonly cancelFacts: () => Promise<void>
  readonly resetSession: (sessionId: string) => void
  /** 이미 취소한 세션의 분리된 reconcile이다. drain은 그 pass가 시작한 전이가 끝날 때까지 기다린다. */
  readonly reconciling: Promise<void> | undefined
}

export async function runMemorySessionShutdown(parts: MemorySessionShutdownParts, input: ShutdownDrainInput): Promise<void> {
  const drain = parts.shutdownDrain
  // 백그라운드 packing은 종료를 붙잡을 가치가 없다. drain 전에 멈춘다.
  parts.maintenance.dispose()
  // journal flush를 가장 먼저 실행한다. drain 전의 await가 고정 예산을 쓰기 전이다.
  const journalFlushed = await drain.flushJournal(input)
  await drain.raceDetached(input, "maintenance-settle", () => parts.maintenance.settled())
  const { reconciling } = parts
  if (reconciling !== undefined) await drain.raceDetached(input, "reconcile-settle", () => reconciling)
  await drain.raceDetached(input, "facts-cancel", () => parts.cancelFacts())
  await drain.run(input, { journalFlushed })
  // reflection launch도 identity dir 아래에서 child를 실행한다. 남은 예산 안에서 기다린다.
  // 예산보다 오래 걸리는 run은 분리된 상태로 계속 실행한다(의도한 동작이다).
  await drain.raceDetached(input, "reflection-launch-settle", () => parts.launches.settled())
  await drain.raceDetached(input, "memory-work-settle", () => parts.work.settled())
  // 마지막 settle의 경쟁이 끝났다. 세션의 detached-step 기록을 지울 수 있다(#11696).
  drain.releaseDetached(input.sessionId)
  parts.resetSession(input.sessionId)
}
