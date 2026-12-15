import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { failedBeforeLaunch, waitFor } from "./e43.ts"

// dream 시나리오(E46~E51)가 같이 쓰는 도구이다.

export const readJson = (path: string): Record<string, unknown> | undefined => {
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

export function memoryPaths(host: QaHost) {
  return resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory")).paths
}

export function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  check(result.status === 0, `git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

type Paths = ReturnType<typeof memoryPaths>

/** run의 ledger이다(`runs/<id>/ledger.json`, 3a `core/reflection/run-ledger.ts`). kind, trigger, origin이 있다. */
export const runLedger = (paths: Paths, runId: string) => readJson(join(paths.reflection, "runs", runId, "ledger.json"))

/** 주어진 origin의 dream run을 기다린다. 실행 전에 실패한 기록이 있으면 그 이유로 바로 실패한다. */
export function waitForDream(paths: Paths, origin: string, signal: AbortSignal) {
  return waitFor(paths.reflection, () => {
    failedBeforeLaunch(join(paths.reflection, "completions"))
    return dreamRuns(paths).find((run) => run.origin === origin)
  }, signal)
}

/** 디스크에 있는 dream run 목록이다. */
export function dreamRuns(paths: Paths) {
  const runs = join(paths.reflection, "runs")
  if (!existsSync(runs)) return []
  return readdirSync(runs).flatMap((runId) => {
    const ledger = runLedger(paths, runId)
    return ledger?.kind === "dream" ? [{ runId, origin: String(ledger.origin), ledger }] : []
  })
}

/** 완료 기록을 기다린다(`reflection/completions/<id>.json`). */
export function waitForCompletion(paths: Paths, runId: string, signal: AbortSignal) {
  return waitFor(paths.reflection, () => readJson(join(paths.reflection, "completions", `${runId}.json`)), signal)
}

/**
 * dream gate의 미반영 양(8192 바이트 초과, omo `dream-trigger-gates.ts:8`)을 넘는 turn이다. 반복 없는 문장으로 9 KiB를 넘긴다.
 * 모델은 짧게 답한다.
 */
export function largeTurn(topic: string) {
  const lines = Array.from({ length: 90 }, (_, index) =>
    `Note ${index + 1} about ${topic}: the team measured item ${index * 7 + 3} on day ${index % 28 + 1} and wrote that it needs review number ${index * 13 + 5}.`)
  return `Here are my project notes. Do not call the memory tool for them. Reply with the single word NOTED.\n\n${lines.join("\n")}`
}
