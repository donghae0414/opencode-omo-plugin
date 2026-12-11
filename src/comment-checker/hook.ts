// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent 커밋 3979885dd1의 packages/omo-senpi/src/components/comment-checker/component.ts,
// hook-input.ts, failure-notice.ts, constants.ts, utils.ts.
// 수정: senpi `tool_result` 이벤트 대신 opencode 도구 `execute.after` 훅을 쓴다. 턴은 assistant 메시지(`messageID`)이다.
// 다운로더와 UI 알림은 뺐다. patch는 파일마다 이전·이후 내용을 edit 또는 write 입력으로 보낸다
// (omo-senpi는 apply_patch에 file_path만 보낸다. 그러면 바이너리가 내용이 없다고 검사를 건너뛴다).
// 주석을 한국어로 옮겼다.

import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { isAbsolute, resolve } from "node:path"
import type { Warn } from "../hooks.ts"
import { appendTextBlocks } from "../lsp/post-edit.ts"
import { resolveCommentCheckerBinary } from "./resolver.ts"
import { parsePatchEdits, runCommentChecker, type CheckResult, type HookInput } from "./runner.ts"

export const COMMENT_CHECKER_FEEDBACK_HEADER = "comment-checker found issues in"
export const COMMENT_CHECKER_UNAVAILABLE = "comment-checker binary unavailable; hook disabled until the plugin reloads"
export const COMMENT_CHECKER_COULD_NOT_RUN = "comment-checker could not run; hook disabled until the plugin reloads"
export const COMMENT_CHECKER_LOOKUP_FAILED = "comment-checker binary resolution failed"

const MUTATION_TOOLS = new Set(["write", "edit", "patch"])

type AfterEvent = ToolHooks["execute.after"]
type ToolInput = HookInput["tool_input"]

export interface CommentCheckerOptions {
  /** 로그 한 줄을 받는다. 서버는 다른 훅과 같은 `warn`을 넘긴다. */
  readonly warn: Warn
  readonly resolveBinary?: () => string | null
  readonly check?: (binaryPath: string, input: HookInput) => Promise<CheckResult>
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const text = (value: unknown) => typeof value === "string" ? value : undefined

function toolInputs(tool: string, input: unknown): { readonly toolName: string; readonly input: ToolInput }[] {
  if (!isRecord(input)) return []
  const path = text(input.path)
  if (tool === "write" && path) {
    return [{ toolName: "write", input: { file_path: path, content: text(input.content) ?? "" } }]
  }
  if (tool === "edit" && path) {
    return [{ toolName: "edit", input: { file_path: path, old_string: text(input.oldString) ?? "", new_string: text(input.newString) ?? "" } }]
  }
  if (tool !== "patch") return []
  return parsePatchEdits(text(input.patchText) ?? "").map((edit) => edit.before === ""
    ? { toolName: "write", input: { file_path: edit.filePath, content: edit.after } }
    : { toolName: "edit", input: { file_path: edit.filePath, old_string: edit.before, new_string: edit.after } })
}

/**
 * 편집 뒤 주석 검사: `write`, `edit`, `patch`가 성공하면 편집한 각 파일을 comment-checker 바이너리로 검사한다.
 * 바이너리가 경고하면 그 텍스트를 도구 결과 뒤에 붙인다. 편집은 막지 않는다. 한 파일은 턴(assistant 메시지)마다
 * 한 번만 보고한다. 바이너리가 없거나 실행할 수 없으면 로그를 한 번 남기고 플러그인이 다시 로드될 때까지 검사하지 않는다.
 * 경고는 파일마다 별도 text 블록이다. Code Mode의 문자열 출력에는 각 경고 앞에 빈 줄을 넣어 붙인다.
 */
export function createCommentChecker(directory: string, options: CommentCheckerOptions) {
  const resolveBinary = options.resolveBinary ?? resolveCommentCheckerBinary
  const check = options.check ?? runCommentChecker
  const turns = new Map<string, { readonly messageID: string; readonly reported: Set<string> }>()
  let binary: Promise<string | null> | undefined
  let disabled = false

  const disable = (message: string, detail?: Readonly<Record<string, unknown>>) => {
    if (disabled) return
    disabled = true
    options.warn(detail ? `${message} ${JSON.stringify(detail)}` : message)
  }

  const reportedThisTurn = (sessionID: string, messageID: string) => {
    let turn = turns.get(sessionID)
    if (turn?.messageID !== messageID) {
      turn = { messageID, reported: new Set() }
      turns.set(sessionID, turn)
    }
    return turn.reported
  }

  return {
    async after(event: AfterEvent) {
      if (disabled || event.status !== "completed" || !MUTATION_TOOLS.has(event.tool)) return
      const reported = reportedThisTurn(event.sessionID, event.messageID)
      const seen = new Set<string>()
      const inputs = toolInputs(event.tool, event.input).flatMap((item) => {
        const filePath = isAbsolute(item.input.file_path) ? item.input.file_path : resolve(directory, item.input.file_path)
        if (seen.has(filePath) || reported.has(filePath)) return []
        seen.add(filePath)
        return [{ toolName: item.toolName, input: { ...item.input, file_path: filePath } }]
      })
      if (!inputs.length) return

      binary ??= Promise.resolve().then(() => resolveBinary()).catch((error: unknown) => {
        options.warn(`${COMMENT_CHECKER_LOOKUP_FAILED}: ${error instanceof Error ? error.message : String(error)}`)
        return null
      })
      const binaryPath = await binary
      if (binaryPath === null) return disable(COMMENT_CHECKER_UNAVAILABLE)

      const feedback: string[] = []
      for (const item of inputs) {
        // 다른 호출이 검사기를 껐으면 멈춘다. 이미 모은 경고는 아래에서 붙인다.
        if (disabled) break
        const result = await check(binaryPath, {
          session_id: event.sessionID,
          tool_name: item.toolName,
          transcript_path: "",
          cwd: directory,
          hook_event_name: "PostToolUse",
          tool_input: item.input,
        })
        if (result.failure) {
          // 시작할 수 없는 검사기는 모든 편집에서 같은 방법으로 실패한다. 그래서 다시 실행하지 않는다.
          // 앞 파일에서 모은 경고는 버리지 않는다(omo와 같다).
          disable(COMMENT_CHECKER_COULD_NOT_RUN, {
            binaryPath, exitCode: result.failure.exitCode, stderr: result.failure.stderr,
          })
          break
        }
        const message = result.message.replace(/\r\n?/g, "\n").trim()
        if (result.hasComments && message) {
          reported.add(item.input.file_path)
          feedback.push(`${COMMENT_CHECKER_FEEDBACK_HEADER} ${item.input.file_path}:\n${message}`)
        }
      }
      if (!feedback.length) return
      const outputText = feedback.map((block) => `\n\n${block}`).join("")
      event.result = appendTextBlocks(event.result, feedback, outputText, event.codemode)
    },
    /** 세션이 멈추면 그 세션의 턴 기록을 지운다. 다음 assistant 메시지는 어차피 새 턴이다. */
    reset(sessionID: string) {
      turns.delete(sessionID)
    },
  }
}
