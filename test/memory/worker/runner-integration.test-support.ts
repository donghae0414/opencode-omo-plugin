// senpi omo-senpi `components/memory/worker/runner-integration.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { expect } from "bun:test"
import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { rmEfaultTolerant } from "../teardown.test-support"
import { createRunnerHarness, type RunnerHarness } from "./runner.test-support"

const harnesses: RunnerHarness[] = []
const WINDOWS_CLEANUP_RACE_CODES = new Set(["EBUSY", "ENOTEMPTY", "EPERM"])

// Windows에서 종료한 자식은 파일 핸들을 비동기로 놓는다. 다음 파일의 예산을 쓰지 않도록 재시도한다. 알려진 정리 경합만 허용한다.
async function removeRoot(root: string): Promise<void> {
  try {
    await rmEfaultTolerant(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 })
  } catch (error) {
    if (
      process.platform === "win32" &&
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      WINDOWS_CLEANUP_RACE_CODES.has(error.code)
    )
      return
    throw error
  }
}

export async function cleanupRunnerHarnesses(): Promise<void> {
  await Promise.all(harnesses.splice(0).map((item) => removeRoot(item.root)))
}

export async function harness(options: Parameters<typeof createRunnerHarness>[0]): Promise<RunnerHarness> {
  const created = await createRunnerHarness(options)
  harnesses.push(created)
  return created
}

export async function assertWorktreesClean(item: RunnerHarness): Promise<void> {
  expect(existsSync(item.identity.paths.worktrees)).toBe(true)
  expect(await readdir(item.identity.paths.worktrees)).toEqual([])
}
