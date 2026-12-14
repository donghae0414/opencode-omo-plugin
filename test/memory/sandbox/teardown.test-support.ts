// senpi omo-senpi `components/memory/teardown.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 테스트가 쓰는 동기 정리 함수만 이식했다.

import { rmSync as nodeRmSync } from "node:fs"

export const TEARDOWN_FAILURE_PREFIX = "teardown-failure:"

export type TeardownRmOptions = {
  recursive?: boolean
  force?: boolean
  maxRetries?: number
  retryDelay?: number
}

export type RmSyncFn = (path: string, options?: TeardownRmOptions) => void
export type SleepSyncFn = (ms: number) => void

export type RmSyncEfaultTolerantDeps = {
  rmSync?: RmSyncFn
  sleep?: SleepSyncFn
  efaultAttempts?: number
  efaultDelayMs?: number
}

const DEFAULT_OPTIONS: TeardownRmOptions = {
  recursive: true,
  force: true,
  maxRetries: 10,
  retryDelay: 200,
}

const DEFAULT_EFAULT_ATTEMPTS = 3
const DEFAULT_EFAULT_DELAY_MS = 50

function defaultSleepSync(ms: number): void {
  Bun.sleepSync(ms)
}

function errorCode(error: unknown): string | undefined {
  if (error !== null && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code
  }
  return undefined
}

// Windows의 파일 잠금 오류와 EFAULT가 발생하면 정리를 다시 시도한다.
const RETRYABLE_CODES = new Set(["EFAULT", "EBUSY", "EPERM", "ENOTEMPTY"])

function teardownFailure(path: string, attempts: number, cause: unknown): Error {
  const code = errorCode(cause)
  const error = Object.assign(
    new Error(`${TEARDOWN_FAILURE_PREFIX} ${code ?? "EFAULT"} persisted after ${attempts} attempts removing ${path}`),
    code === undefined ? {} : { code },
  )
  error.cause = cause
  return error
}

export function rmSyncEfaultTolerant(
  path: string,
  options: TeardownRmOptions = DEFAULT_OPTIONS,
  deps: RmSyncEfaultTolerantDeps = {},
): void {
  const rm = deps.rmSync ?? nodeRmSync
  const sleep = deps.sleep ?? defaultSleepSync
  const attempts = deps.efaultAttempts ?? DEFAULT_EFAULT_ATTEMPTS
  const delayMs = deps.efaultDelayMs ?? DEFAULT_EFAULT_DELAY_MS
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      rm(path, options)
      return
    } catch (error) {
      if (!RETRYABLE_CODES.has(errorCode(error) ?? "")) throw error
      lastError = error
      if (attempt + 1 < attempts) sleep(delayMs)
    }
  }
  throw teardownFailure(path, attempts, lastError)
}
