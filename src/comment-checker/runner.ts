// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent 커밋 3979885dd1의 packages/comment-checker-core/src/runner.ts,
// stdin-delivery.ts, apply-patch-edits.ts, types.ts와 packages/omo-senpi/src/components/comment-checker/runner.ts.
// 수정: 바이너리 탐색(resolveCommentCheckerBinary)과 `--prompt` 인자는 뺐다. stdin 전달은 Node 스트림 경로만 둔다.
// patch 파서는 패치 텍스트만 읽는다(opencode patch 결과에는 파일 메타데이터가 없다). 주석을 한국어로 옮겼다.

import { spawn as spawnChild } from "node:child_process"

/** 바이너리가 stdin으로 받는 PostToolUse 훅 입력. */
export interface HookInput {
  readonly session_id: string
  readonly tool_name: string
  readonly transcript_path: string
  readonly cwd: string
  readonly hook_event_name: string
  readonly tool_input: {
    readonly file_path: string
    readonly content?: string
    readonly old_string?: string
    readonly new_string?: string
  }
}

export interface CheckFailure {
  /** 검사기가 시작하지 않았으면(EACCES, ENOEXEC, ENOENT 같은 spawn 오류) `null`이다. */
  readonly exitCode: number | null
  /** 검사기의 stderr, 또는 시작하지 않았을 때 spawn 오류 메시지. */
  readonly stderr: string
}

export interface CheckResult {
  readonly hasComments: boolean
  readonly message: string
  /**
   * 검사기가 프로토콜(0 = 문제 없음, 2 = stderr에 주석 경고) 밖에서 끝났을 때 있다. 예: 시작할 수 없는 바이너리.
   * 결과는 "주석 없음"과 같다. 호출자는 이 값으로 고장 난 검사기를 다시 실행하지 않는다.
   */
  readonly failure?: CheckFailure
}

export type SpawnSignal = "SIGTERM" | "SIGKILL"

export type SpawnProcess = {
  readonly stdin: {
    /**
     * `input`을 쓰고 stdin을 닫는다. 한 번만 끝난다. 전체를 쓰면 resolve하고, 그렇지 않으면 스트림 오류로 reject한다
     * (검사기가 읽지 않고 끝나면 EPIPE). 어댑터가 스트림이 있는 동안 모든 stdin `error` 이벤트를 받는다.
     * 그래서 어떤 오류도 처리되지 않은 예외가 되어 호스트를 끝내지 않는다.
     */
    send(input: string): Promise<void>
  }
  readonly stdout: AsyncIterable<Uint8Array | string>
  readonly stderr: AsyncIterable<Uint8Array | string>
  readonly exited: Promise<number>
  kill(signal: SpawnSignal): void
}

export type SpawnFn = (args: readonly string[]) => SpawnProcess

export interface RunCommentCheckerOptions {
  readonly spawn?: SpawnFn
  readonly timeoutMs?: number
  readonly killGraceMs?: number
}

const EMPTY_RESULT: CheckResult = { hasComments: false, message: "" }
const MAX_FAILURE_STDERR = 500

type ExitOutcome =
  { readonly kind: "exited"; readonly code: number } | { readonly kind: "not-started"; readonly reason: string }

function normalizeMessage(message: string): string {
  return message.replace(/\r\n/g, "\n")
}

function failed(exitCode: number | null, stderr: string): CheckResult {
  return {
    ...EMPTY_RESULT,
    failure: { exitCode, stderr: normalizeMessage(stderr).trim().slice(0, MAX_FAILURE_STDERR) },
  }
}

async function readText(stream: AsyncIterable<Uint8Array | string>): Promise<string | undefined> {
  const decoder = new TextDecoder()
  let text = ""
  try {
    for await (const chunk of stream) text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
  } catch { // no-excuse-ok: catch -- 읽을 수 없는 출력은 없는 출력과 같다. 종료 결과가 판정한다.
    return undefined
  }
  return text + decoder.decode()
}

function killProcessSafely(process: SpawnProcess, signal: SpawnSignal): void {
  try {
    process.kill(signal)
  } catch (error) {
    if (!(error instanceof Error)) throw error
  }
}

type NodeWritableStdin = {
  on(event: "error", listener: (error: Error) => void): unknown
  end(chunk: string, callback: (error?: Error | null) => void): unknown
}

function sendAndCloseStdin(stdin: NodeWritableStdin, input: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const settle = (error?: Error | null) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve()
    }
    // 이 리스너는 스트림이 있는 동안 남는다. Node와 Bun은 end() 콜백 뒤에도 닫힌 파이프 오류를 낼 수 있다.
    // 리스너가 없는 'error' 이벤트는 호스트 전체를 끝낸다.
    stdin.on("error", settle)
    stdin.end(input, settle)
  })
}

function spawnCommentChecker(args: readonly string[]): SpawnProcess {
  const [command, ...commandArgs] = args
  if (command === undefined) throw new Error("comment-checker command is required")
  const subprocess = spawnChild(command, commandArgs, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
  const exited = new Promise<number>((resolve, reject) => {
    subprocess.on("error", reject)
    subprocess.on("close", (code) => resolve(code ?? 1))
  })
  return {
    stdin: { send: (input: string) => sendAndCloseStdin(subprocess.stdin, input) },
    stdout: subprocess.stdout,
    stderr: subprocess.stderr,
    exited,
    kill(signal) {
      subprocess.kill(signal)
    },
  }
}

/**
 * `<binaryPath> check`를 실행하고 `hookInput`을 JSON으로 stdin에 보낸다. 종료 코드 0은 문제 없음, 2는 stderr에 경고가
 * 있음이다. 다른 종료 코드와 시작 실패는 `failure`로 돌려준다. 시간 초과(기본 30초)는 빈 결과이다.
 * 느린 검사기는 고장 난 검사기가 아니다.
 */
export async function runCommentChecker(
  binaryPath: string,
  hookInput: HookInput,
  options: RunCommentCheckerOptions = {},
): Promise<CheckResult> {
  const spawn = options.spawn ?? spawnCommentChecker
  const timeoutMs = options.timeoutMs ?? 30_000
  const killGraceMs = options.killGraceMs ?? 1_000

  let process: SpawnProcess
  try {
    process = spawn([binaryPath, "check"])
  } catch (error) {
    if (error instanceof Error) return failed(null, error.message)
    throw error
  }
  const spawned = process
  const inputDelivered = spawned.stdin.send(JSON.stringify(hookInput)).then(
    () => true,
    () => {
      killProcessSafely(spawned, "SIGKILL")
      return false
    },
  )

  let timeoutId: ReturnType<typeof setTimeout> | null = null
  let graceId: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<"timeout">((resolve) => {
    timeoutId = setTimeout(() => {
      killProcessSafely(spawned, "SIGTERM")
      graceId = setTimeout(() => killProcessSafely(spawned, "SIGKILL"), killGraceMs)
      resolve("timeout")
    }, timeoutMs)
  })

  try {
    const stdoutPromise = readText(spawned.stdout)
    const stderrPromise = readText(spawned.stderr)
    // spawn 오류(EACCES, ENOEXEC, ENOENT)는 `exited`를 reject한다. Bun에서는 출력 스트림도 중단된다.
    // 그래서 출력 스트림이 검사기가 시작하지 않은 사실을 숨기면 안 된다.
    const exitPromise = spawned.exited.then(
      (code): ExitOutcome => ({ kind: "exited", code }),
      (error: unknown): ExitOutcome => ({
        kind: "not-started",
        reason: error instanceof Error ? error.message : String(error),
      }),
    )
    const completed = Promise.all([stdoutPromise, stderrPromise, exitPromise, inputDelivered] as const)
    const race = await Promise.race([completed, timeoutPromise] as const)
    if (race === "timeout") return EMPTY_RESULT

    const [, stderr, exit, delivered] = race
    if (exit.kind === "not-started") return failed(null, exit.reason)
    if (exit.code === 0) return EMPTY_RESULT
    if (exit.code === 2) {
      // 검사기가 입력을 끝까지 읽지 않았으면 그 경고를 믿을 수 없다.
      return delivered && stderr !== undefined ? { hasComments: true, message: normalizeMessage(stderr) } : EMPTY_RESULT
    }
    // 프로토콜 밖의 종료이다. 입력 전달과 관계없이 보고한다. 시작할 수 없는 검사기는 stdin을 읽기 전에 끝난다.
    return failed(exit.code, stderr ?? "")
  } catch (error) {
    if (error instanceof Error) return EMPTY_RESULT
    throw error
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId)
    if (graceId !== null) clearTimeout(graceId)
  }
}

/** 패치 하나가 남기는 파일 내용. 추가한 파일은 `before`가 빈 문자열이다. */
export type PatchEdit = { readonly filePath: string; readonly before: string; readonly after: string }

type PatchAccumulator = {
  operation: "add" | "update" | "delete"
  filePath: string
  movePath?: string
  oldLines: string[]
  newLines: string[]
}

function joinPatchLines(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`
}

/**
 * `*** Begin Patch` 형식의 패치 텍스트에서 추가·수정한 파일의 이전·이후 줄을 읽는다. 삭제한 파일은 뺀다.
 * 이동한 파일은 새 경로를 쓴다.
 */
export function parsePatchEdits(patch: string): PatchEdit[] {
  const edits: PatchEdit[] = []
  let current: PatchAccumulator | undefined

  const flush = (): void => {
    if (current === undefined) return
    const after = joinPatchLines(current.newLines)
    if (current.operation === "add" && after.length > 0) {
      edits.push({ filePath: current.filePath, before: "", after })
    }
    if (current.operation === "update" && after.length > 0) {
      edits.push({ filePath: current.movePath ?? current.filePath, before: joinPatchLines(current.oldLines), after })
    }
    current = undefined
  }

  for (const line of patch.split(/\r?\n/)) {
    if (line === "*** Begin Patch" || line === "*** End Patch") continue
    if (line.startsWith("*** Add File: ")) {
      flush()
      current = { operation: "add", filePath: line.slice("*** Add File: ".length).trim(), oldLines: [], newLines: [] }
      continue
    }
    if (line.startsWith("*** Update File: ")) {
      flush()
      current = { operation: "update", filePath: line.slice("*** Update File: ".length).trim(), oldLines: [], newLines: [] }
      continue
    }
    if (line.startsWith("*** Delete File: ")) {
      flush()
      current = { operation: "delete", filePath: line.slice("*** Delete File: ".length).trim(), oldLines: [], newLines: [] }
      continue
    }
    if (line.startsWith("*** Move to: ")) {
      if (current?.operation === "update") current.movePath = line.slice("*** Move to: ".length).trim()
      continue
    }
    if (current === undefined || line.startsWith("@@")) continue
    if (current.operation === "add") {
      if (line.startsWith("+")) current.newLines.push(line.slice(1))
      continue
    }
    if (current.operation === "update") {
      if (line.startsWith("-")) current.oldLines.push(line.slice(1))
      if (line.startsWith("+")) current.newLines.push(line.slice(1))
    }
  }
  flush()
  return edits
}
