// omo packages/utils/src/logger.ts (oh-my-openagent 26b30fd7af)를 바꾸지 않고 옮겼다.
export type SharedSubunitLogger = (message: string, data?: unknown) => void

let sharedSubunitLogger: SharedSubunitLogger = () => {}

export function configureSharedSubunitLogger(logger: SharedSubunitLogger | undefined): void {
  sharedSubunitLogger = logger ?? (() => {})
}

export function log(message: string, data?: unknown): void {
  sharedSubunitLogger(message, data)
}
