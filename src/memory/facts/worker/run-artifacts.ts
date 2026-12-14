// senpi omo-senpi `components/memory/worker/run-artifacts.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - facts 실행에 필요한 원자적 JSON과 결과 검사만 남긴다.
// - memory-core 의존성이 있는 경우 실제 모듈에서 가져온다.
import { randomUUID } from "node:crypto"
import { open, readFile, rename, unlink } from "../../core/fs/resilient"
import { dirname } from "node:path"

export interface RunOutcome {
  readonly version: 1
  readonly runId: string
  readonly attempt?: number
  readonly finishedAt: string
  readonly childExit: {
    readonly code: number | null
    readonly signal: string | null
  }
  readonly timedOut: boolean
  /** Published by recovery from a validated worktree tip, not by a supervisor that saw the child exit. */
  readonly recoveredFromWorktree?: true
}

export function runOutcomeMatchesLedger(ledger: { readonly attempt?: number }, outcome: RunOutcome): boolean {
  return ledger.attempt === outcome.attempt
}

export async function readRunJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T
}

export async function writeRunJsonAtomic(path: string, value: unknown, mode = 0o600): Promise<void> {
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`
  const file = await open(temporary, "wx", mode)
  let renamed = false
  try {
    try {
      await file.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8")
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, path)
    renamed = true
    await syncDirectory(dirname(path))
  } finally {
    if (!renamed) await unlinkRunArtifact(temporary)
  }
}

async function syncDirectory(path: string): Promise<void> {
  try {
    const directory = await open(path, "r")
    try {
      await directory.sync()
    } finally {
      await directory.close()
    }
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined
    if (process.platform !== "win32" || !["EISDIR", "EPERM"].includes(String(code))) throw error
  }
}

export async function updateRunLedger(path: string, fields: Readonly<Record<string, unknown>>): Promise<void> {
  const current = await readRunJson<Record<string, unknown>>(path)
  await writeRunJsonAtomic(path, { ...current, ...fields })
}

export async function unlinkRunArtifact(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
  }
}
