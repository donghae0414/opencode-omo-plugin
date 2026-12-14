// senpi omo-senpi `components/memory/worker/supervisor-test-signals.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { watch } from "../../../src/memory/core/fs/resilient"
import { mkdir, readdir, writeFile } from "../../../src/memory/core/fs/resilient"
import { join } from "node:path"

export function waitForTestState<T>(
  subscribe: (check: () => void) => () => void,
  probe: () => T | undefined | Promise<T | undefined>,
  timeoutMs: number,
  description: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let checking = false
    let pending = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    let unsubscribe: (() => void) | undefined
    const finish = (error?: Error, value?: T) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      unsubscribe?.()
      if (error !== undefined) reject(error)
      else resolve(value as T)
    }
    // 비동기 탐색 중에 수신된 재생 알림으로 최종 전이가 유실되지 않게 한다.
    const check = async () => {
      if (settled) return
      if (checking) {
        pending = true
        return
      }
      checking = true
      try {
        do {
          pending = false
          const value = await probe()
          if (value !== undefined) {
            finish(undefined, value)
            return
          }
        } while (pending)
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      } finally {
        checking = false
      }
    }
    unsubscribe = subscribe(() => {
      void check()
    })
    timeout = setTimeout(() => finish(new Error(`waited ${timeoutMs}ms for ${description}`)), timeoutMs)
    void check()
  })
}

export function waitForFilesystemState<T>(
  directory: string,
  probe: () => T | undefined | Promise<T | undefined>,
  timeoutMs: number,
  description: string,
): Promise<T> {
  return waitForTestState(
    (check) => {
      const watcher = watch(directory, check)
      // macOS 감시자는 등록 직후 이벤트를 잃을 수 있다.
      const recheck = setInterval(check, 25)
      return () => {
        watcher.close()
        clearInterval(recheck)
      }
    },
    probe,
    timeoutMs,
    description,
  )
}

export async function createTestClock(runDir: string, initial: number): Promise<string> {
  const clockDir = join(runDir, "clock-events")
  await mkdir(clockDir, { recursive: true })
  await writeFile(join(clockDir, `000000-${initial}`), "")
  return clockDir
}

export async function advanceTestClock(clockDir: string, value: number): Promise<void> {
  const sequence = (await readdir(clockDir)).length.toString().padStart(6, "0")
  await writeFile(join(clockDir, `${sequence}-${value}`), "")
}
