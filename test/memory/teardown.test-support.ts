// senpi omo-senpi `components/memory/teardown.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { rmSync as nodeRmSync } from "node:fs"
import { rm as nodeRm } from "node:fs/promises"

export const TEARDOWN_FAILURE_PREFIX = "teardown-failure:"

export type TeardownRmOptions = {
  recursive?: boolean
  force?: boolean
  maxRetries?: number
  retryDelay?: number
}

export type RmSyncFn = (path: string, options?: TeardownRmOptions) => void
export type RmAsyncFn = (path: string, options?: TeardownRmOptions) => Promise<void>
export type SleepSyncFn = (ms: number) => void
export type SleepAsyncFn = (ms: number) => Promise<void>

export type RmSyncEfaultTolerantDeps = {
  rmSync?: RmSyncFn
  sleep?: SleepSyncFn
  efaultAttempts?: number
  efaultDelayMs?: number
}

export type RmEfaultTolerantDeps = {
  rm?: RmAsyncFn
  sleep?: SleepAsyncFn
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

function defaultSleepAsync(ms: number): Promise<void> {
  return Bun.sleep(ms)
}

function errorCode(error: unknown): string | undefined {
  if (error !== null && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code
  }
  return undefined
}

// Windows 파일 잠금 오류와 EFAULT는 삭제를 재시도한다.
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

export async function rmEfaultTolerant(
  path: string,
  options: TeardownRmOptions = DEFAULT_OPTIONS,
  deps: RmEfaultTolerantDeps = {},
): Promise<void> {
  const rm = deps.rm ?? nodeRm
  const sleep = deps.sleep ?? defaultSleepAsync
  const attempts = deps.efaultAttempts ?? DEFAULT_EFAULT_ATTEMPTS
  const delayMs = deps.efaultDelayMs ?? DEFAULT_EFAULT_DELAY_MS
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await rm(path, options)
      return
    } catch (error) {
      if (!RETRYABLE_CODES.has(errorCode(error) ?? "")) throw error
      lastError = error
      if (attempt + 1 < attempts) await sleep(delayMs)
    }
  }
  throw teardownFailure(path, attempts, lastError)
}

export type RmWhenReleasedDeps = RmEfaultTolerantDeps & {
  releaseTimeoutMs?: number
  releasePollMs?: number
  now?: () => number
}

// Windows에서 자식이 디렉터리의 핸들이나 작업 디렉터리를 놓을 때까지 삭제를 기다린다.
const RELEASE_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY"])
const DEFAULT_RELEASE_TIMEOUT_MS = 30_000
const DEFAULT_RELEASE_POLL_MS = 50

export async function rmWhenReleased(
  path: string,
  options: TeardownRmOptions = DEFAULT_OPTIONS,
  deps: RmWhenReleasedDeps = {},
): Promise<void> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? defaultSleepAsync
  const deadline = now() + (deps.releaseTimeoutMs ?? DEFAULT_RELEASE_TIMEOUT_MS)
  for (;;) {
    try {
      await rmEfaultTolerant(path, options, deps)
      return
    } catch (error) {
      if (!RELEASE_CODES.has(errorCode(error) ?? "") || now() >= deadline) throw error
      await sleep(deps.releasePollMs ?? DEFAULT_RELEASE_POLL_MS)
    }
  }
}
