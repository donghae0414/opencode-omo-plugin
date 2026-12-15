// omo 원본 omo-senpi `components/memory/pressure-dream-admission.ts`(oh-my-openagent 4cda6c98f2)를 바꾸지 않고 이식했다.
import type { ComponentLogger } from "./component-logger"
import type { InFlightReads } from "./core/compile/in-flight-reads"

/**
 * pressure dream 요청은 호출자와 분리되어 실행한다. 받아들인 입력 다음의 정상으로 끝난 turn마다 pressure를
 * 다시 확인한다(#15054). 그러므로 오래 사는 세션에서 reflection이나 dream이 system/을 목표보다 크게 만들면,
 * 다음 세션 bind를 기다리지 않고 교정 dream을 받는다.
 */
export function createPressureDreamAdmission(options: {
  readonly request: (sessionId: string) => Promise<unknown>
  /** 세션의 커밋된 system/ 추정치가 pressure 목표에 닿았는지이다. */
  readonly reached: (sessionId: string) => Promise<boolean>
  /** session_shutdown drain이 기다리는 memory 작업이다. 요청은 호출자와 분리되어 실행하므로 여기에서 추적한다. */
  readonly work: InFlightReads
  readonly logger?: ComponentLogger
}) {
  const track = (task: () => Promise<unknown>): void => {
    void options.work.track(task).catch((error: unknown) => {
      options.logger?.warn("omo-senpi memory pressure dream trigger failed", {
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }
  return {
    /** bind 시점의 advisory가 pressure를 찾았다. 세션이 이미 입력을 받았을 때만 지금 요청한다. */
    requestIfAdmitted(sessionId: string, admitted: boolean): void {
      if (admitted) track(() => options.request(sessionId))
    },
    checkAfterSettle(sessionId: string): void {
      track(async () => {
        if (await options.reached(sessionId)) await options.request(sessionId)
      })
    },
  }
}
