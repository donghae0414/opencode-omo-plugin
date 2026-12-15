// senpi omo-senpi `components/memory/worker/supervisor-manifest.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { realpathSync } from "node:fs"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const childFixture = join(import.meta.dir, "__fixtures__", "supervisor-child.ts")

export async function makeSupervisorRun(
  roots: string[],
  options: {
    readonly mode: "inspect" | "graceful" | "held-exit" | "stubborn" | "model-not-found"
    readonly hardDeadlineAt?: number
    readonly terminationGraceMs?: number
    readonly nextAttempt?: { readonly attempt: number; readonly model: string; readonly thinking?: string }
  },
): Promise<string> {
  const runDir = realpathSync.native(await mkdtemp(join(tmpdir(), "memory-run-supervisor-")))
  roots.push(runDir)
  await mkdir(runDir, { recursive: true, mode: 0o700 })
  await writeFile(
    join(runDir, "ledger.json"),
    `${JSON.stringify({ version: 1, runId: "run-a", kind: "reflection" })}\n`,
  )
  await writeFile(
    join(runDir, "launch.json"),
    `${JSON.stringify({
      version: 1,
      runId: "run-a",
      attempt: 1,
      kind: "reflection",
      nextAttempt: options.nextAttempt,
      memoryRoot: runDir,
      command: process.execPath,
      args: [childFixture, options.mode, runDir],
      cwd: runDir,
      env: { ...process.env },
      // 기한을 검사하지 않는 실행에는 부하 여유를 준다. 부하가 큰 Windows CI에서 Bun 실행과 신원 fsync는 10초를 넘을 수 있다. 자식이 정상 종료해도 기한에 도달하면 timedOut이다.
      hardDeadlineAt: options.hardDeadlineAt ?? Date.now() + 45_000,
      terminationGraceMs: options.terminationGraceMs ?? 1_000,
      maxOutputBytes: 65_536,
      stdoutPath: join(runDir, "child-stdout.log"),
      stderrPath: join(runDir, "child-stderr.log"),
    })}\n`,
    { mode: 0o600 },
  )
  return runDir
}
