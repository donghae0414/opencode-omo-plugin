// senpi omo-senpi `extension/types.ts`의 `ComponentLogger`(oh-my-openagent ceec5ecc4b)와 같은 모양이다. 이식한 memory 코드가
// 이 인터페이스로 로그를 남긴다. 연결 코드는 이 패키지의 MIT 코드이다.
// 바꾼 점: senpi 로그 채널 대신 플러그인의 `log`(info, debug)와 `warn`(warn, error)에 보낸다.
import type { Warn } from "../hooks.ts"

export interface ComponentLogger {
  /** 선택이다. debug 채널이 없는 호스트는 예상한 상태의 진단을 버린다. */
  debug?(message: string, details?: unknown): void
  info(message: string, details?: unknown): void
  warn(message: string, details?: unknown): void
  error(message: string, details?: unknown): void
}

export function createComponentLogger(log: (message: string) => void, warn: Warn): ComponentLogger {
  const text = (message: string, details: unknown) => (details === undefined ? message : `${message} ${JSON.stringify(details)}`)
  return {
    info: (message, details) => log(text(message, details)),
    warn: (message, details) => void warn(new Error(text(message, details))),
    error: (message, details) => void warn(new Error(text(message, details))),
  }
}
