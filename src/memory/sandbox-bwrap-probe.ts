// senpi omo-senpi `components/memory/sandbox-bwrap-probe.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 동작을 바꾸지 않았다.

/**
 * 실행 파일의 존재 여부가 아니라 샌드박스를 시작할 수 있는지 확인한다.
 * Ubuntu 24.04 이상에서 AppArmor가 사용자 네임스페이스를 제한하면 bwrap이 있어도 실행이 실패할 수 있다(#6873).
 */
import { type ChildProcess, spawn } from "node:child_process"

export type SandboxUsability = { readonly usable: true } | { readonly usable: false; readonly reason: string }

export interface BwrapSmokeResult {
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly errorMessage?: string
  readonly stderr: string
}

const SMOKE_TIMEOUT_MS = 3_000
const REASON_STDERR_CHARS = 200

/** 사용자 네임스페이스와 UID/GID 매핑을 설정하는 최소 명령이다. */
const SMOKE_ARGS = ["--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev", "true"] as const

export function classifyBwrapSmoke(result: BwrapSmokeResult): SandboxUsability {
  if (result.timedOut) return unusable(`smoke test timed out after ${SMOKE_TIMEOUT_MS}ms`, result.stderr)
  if (result.errorMessage !== undefined)
    return unusable(`smoke test could not run: ${result.errorMessage}`, result.stderr)
  if (result.exitCode === 0) return { usable: true }
  return unusable(`smoke test exited ${result.exitCode ?? "without an exit code"}`, result.stderr)
}

// 실행 파일 경로마다 확정 결과를 한 번만 저장한다. 시간 초과 결과는 저장하지 않는다.
// 같은 경로에 대한 동시 요청은 실행 중인 검사를 공유한다.
const verdicts = new Map<string, SandboxUsability>()
const pendingProbes = new Map<string, Promise<SandboxUsability>>()

export async function probeBwrapUsability(executable: string): Promise<SandboxUsability> {
  const memoized = verdicts.get(executable)
  if (memoized !== undefined) return memoized

  const pending = pendingProbes.get(executable)
  if (pending !== undefined) return pending

  const probePromise = (async () => {
    try {
      const result = await runBwrapSmoke(executable)
      const verdict = classifyBwrapSmoke(result)
      if (!result.timedOut) verdicts.set(executable, verdict)
      return verdict
    } finally {
      pendingProbes.delete(executable)
    }
  })()

  pendingProbes.set(executable, probePromise)
  return probePromise
}

async function runBwrapSmoke(executable: string): Promise<BwrapSmokeResult> {
  // Node에서 실행하는 엔진도 지원하도록 node:child_process를 쓴다.
  return await new Promise<BwrapSmokeResult>((resolve) => {
    let settled = false
    const finish = (result: BwrapSmokeResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timeoutHandle)
      resolve(result)
    }
    let child: ChildProcess
    try {
      child = spawn(executable, [...SMOKE_ARGS], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true })
    } catch (error) {
      finish({
        exitCode: null,
        timedOut: false,
        errorMessage: error instanceof Error ? error.message : String(error),
        stderr: "",
      })
      return
    }
    const stderrChunks: Buffer[] = []
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk))
    const timeoutHandle = setTimeout(() => {
      child.kill("SIGKILL")
      finish({ exitCode: null, timedOut: true, stderr: "" })
    }, SMOKE_TIMEOUT_MS)
    child.once("error", (error) => finish({ exitCode: null, timedOut: false, errorMessage: error.message, stderr: "" }))
    child.once("close", (code) =>
      finish({ exitCode: code, timedOut: false, stderr: Buffer.concat(stderrChunks).toString("utf8") }),
    )
  })
}

function unusable(cause: string, stderr: string): SandboxUsability {
  const tail = stderr.trim().slice(-REASON_STDERR_CHARS)
  return { usable: false, reason: tail === "" ? cause : `${cause}: ${tail}` }
}
