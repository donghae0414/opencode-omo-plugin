// senpi omo-senpi `components/memory/tools.ts`, `tool-metadata.ts`, `memory-tool-provenance.ts`(oh-my-openagent ceec5ecc4b)를
// opencode 도구로 옮겼다. 이름, 설명, 매개변수 설명, promptSnippet, promptGuidelines는 senpi 원문 그대로이다.
// 바꾼 점:
// - 매개변수 스키마는 typebox 대신 같은 내용의 JSON Schema이다.
// - senpi는 `tool_call` 이벤트에서 provenance를 넣는다. 여기서는 실행할 때 넣는다. 모델이 보낸 provenance는 버린다.
// - 오류 결과는 opencode 도구 오류(Tool.Error)로 던진다. stale-read는 metadata `errorCode: "stale_read"`를 단다.
// - senpi는 write notice(`memory-write-render.ts`)를 도구 행 자리에 그린다. opencode 도구 행은 플러그인이 그릴 수 없어서 같은 spec을 TUI toast로
//   보낸다(오너 결정 B3-Q6). 모델이 받는 결과는 바뀜지 않는다. 실행 중의 "◌ Remembering" 줄은 옮기지 않았다.
import type { Plugin } from "@opencode/plugin"
import { identityContext } from "./context"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import { USER_QUOTE_RULE, resolveClaimReceipt } from "./core/provenance/claim"
import { runMemoryTool, type MemoryToolCommit, type MemoryToolProvenance } from "./core/tools/memory"
import { MemoryStaleReadError, MemoryToolError } from "./core/tools/tool-errors"
import { pendingConsentExchange } from "./consent.ts"
import { prepareMemoryEngineSession } from "./engine.ts"
import type { MemorySessions } from "./sessions.ts"
import { MEMORY_CALL_TIMEOUT_MS, boundMemoryCall, type MemoryCallStage } from "./tool-call-bound.ts"
import {
  memoryDegradedNoticeSpec,
  memoryFailureNoticeSpec,
  memoryWriteNoticeSpec,
  type MemoryNoticeArgs,
} from "./memory-notice-spec"
import type { NoticeSpec } from "./worker/notice-box"
import { writeNoticeFor, type MemoryWriteNotice } from "./write-notice"

export const MEMORY_TOOL_NAME = "memory"

export const MEMORY_TOOL_DESCRIPTION = [
  "A convenience tool for memories stored in the omo memory repo that automatically commits changes.",
  "",
  "Supported operations: create, str_replace, insert, delete, rename, update_description, and apply_patch.",
  "apply_patch accepts Codex-style multi-file or multi-hunk patches through the input field.",
  "",
  "Memory files are markdown documents with YAML frontmatter. Paths must remain inside the memory repo.",
  "Time-boxed content: its own system/ file with frontmatter expires: <UTC date or ISO instant with Z/offset>, written via apply_patch; it stops being projected then.",
  "read_only blocks cannot be modified. Commits are authored with the bound omo memory identity; the harness will sync after the turn.",
].join("\n")

export const MEMORY_PROMPT_SNIPPET =
  "memory - edit omo memory blocks (create/str_replace/insert/delete/rename/update_description/apply_patch); auto-commits each change"

export const MEMORY_PROMPT_GUIDELINES = [
  "memory tool: record durable facts/preferences/decisions as learned. source on every write: user decision -> source user + whole user message verbatim in user_quote; own recommendation -> source agent, never 'the user agreed'.",
  "Keep each block's description accurate (the memory index shows it). Create/rename/delete -> update [[path]] refs in other memory files.",
] as const

const UNBOUND_IDENTITY_MESSAGE =
  "no memory identity bound to this session yet; the binding is re-established on the next user turn, or start a new session if this persists"

const COMMANDS = ["create", "str_replace", "insert", "delete", "rename", "update_description", "apply_patch"] as const

const MEMORY_TOOL_INPUT = {
  type: "object",
  required: ["command", "reason"],
  properties: {
    command: { type: "string", enum: COMMANDS, description: "The memory operation to perform." },
    reason: { type: "string", description: "Git commit message recorded for this memory change." },
    file_path: {
      type: "string",
      description:
        "Target memory file: relative to the memory repo, or absolute inside it. Required by create, str_replace, insert, delete, and update_description.",
    },
    old_path: { type: "string", description: "Current path of the memory file. Required by rename." },
    new_path: { type: "string", description: "Destination path of the memory file. Required by rename." },
    old_string: { type: "string", description: "Exact text to replace. Required by str_replace." },
    new_string: { type: "string", description: "Replacement text. Required by str_replace." },
    insert_line: { type: "number", description: "1-based line number at which to insert text. Required by insert." },
    insert_text: { type: "string", description: "Text to insert. Required by insert." },
    description: {
      type: "string",
      description: "Frontmatter description of the memory block. Required by create and update_description.",
    },
    file_text: { type: "string", description: "Initial body text for create." },
    input: { type: "string", description: "Codex-style patch text for apply_patch." },
    source: {
      type: "string",
      enum: ["user", "agent", "inferred"],
      description:
        "Who the saved content came from: user (the user said it), agent (your own suggestion or statement), inferred (your conclusion). Omitted means inferred. Saved as the note's provenance receipt.",
    },
    user_quote: { type: "string", description: USER_QUOTE_RULE },
  },
} as const

type MemoryToolParams = Record<string, unknown> & { readonly command: (typeof COMMANDS)[number]; readonly reason: string }

function noticeArgs(params: MemoryToolParams): MemoryNoticeArgs {
  const text = (value: unknown) => (typeof value === "string" ? value : undefined)
  const args = { command: params.command, file_path: text(params.file_path), old_path: text(params.old_path), new_path: text(params.new_path) }
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined))
}

export function registerMemoryTool(
  tool: Pick<Plugin.Context["tool"], "transform">,
  deps: {
    readonly sessions: MemorySessions
    readonly session: Pick<Plugin.Context["session"], "context">
    readonly warn: (error: unknown) => void
    readonly callTimeoutMs?: number
    /** 커밋한 쓰기마다 부른다(omo `MemoryToolsOptions.onCommit`). soul 파일 알림이 쓴다. */
    readonly onCommit?: (sessionID: string, identity: string, commit: MemoryToolCommit) => void
    /**
     * 커밋한 쓰기와 거부된 쓰기마다 사람에게만 보이는 알림 하나를 보낸다(omo `memory-write-render.ts`). `enabled`는 호출마다
     * 읽는다(omo `resolveWriteNoticeEnabled`). identity는 바인딩되지 않은 세션이면 없다.
     */
    readonly writeNotice?: {
      readonly enabled: (identity: string | undefined) => boolean
      readonly notify: (sessionID: string, spec: NoticeSpec) => void
      readonly now?: () => number
    }
  },
) {
  const notice = deps.writeNotice
  const announce = (sessionID: string, identity: string | undefined, spec: () => NoticeSpec) => {
    if (notice === undefined || !notice.enabled(identity)) return
    notice.notify(sessionID, spec())
  }
  /** 동의 교환은 `source: "user"`일 때만 읽는다. 대화를 읽지 못하면 교환이 없는 것으로 보고 claim을 `agent`로 낮춘다. */
  const consentExchanges = async (params: MemoryToolParams, sessionID: string, call: { readonly toolCallId: string; readonly messageID: string }) => {
    if (params.source !== "user") return []
    try {
      return pendingConsentExchange(await deps.session.context({ sessionID }), call)
    } catch (error) {
      deps.warn(error)
      return []
    }
  }
  return tool.transform((editor) => {
    editor.add({
      name: MEMORY_TOOL_NAME,
      description: MEMORY_TOOL_DESCRIPTION,
      input: MEMORY_TOOL_INPUT,
      async execute(input, context) {
        // opencode는 execute 전에 JSON Schema를 검사한다. Promise 바인딩은 입력을 unknown으로 준다.
        const { provenance: _ignored, ...params } = input as MemoryToolParams
        const { sessionID, messageID, id, signal } = context
        const args = noticeArgs(params)
        return deps.sessions.serial(sessionID, async () => {
          let stage: MemoryCallStage = "prepare"
          let identity: string | undefined
          // 세션 조회와 provenance 준비도 시간 제한과 취소 안에서 한다. 멈춘 요청이 이 세션의 queue를 계속 막지 않게 한다.
          const outcome = await boundMemoryCall(
            async (call): Promise<{ readonly message: string; readonly committed: boolean; readonly writeNotice?: MemoryWriteNotice }> => {
              const session = await deps.sessions.get(sessionID)
              if (session === undefined) throw new MemoryToolError(`${MEMORY_TOOL_NAME}: ${UNBOUND_IDENTITY_MESSAGE}`)
              identity = session.identity
              // 호출 시점에 이 세션이 읽은 버전을 복사한다. 그 뒤에 바뀐 블록에 대한 쓰기는 거부된다.
              const expectedVersions = new Map(session.observedVersions)
              const observedAliases = session.observedAliases.size > 0 ? new Map(session.observedAliases) : undefined
              const provenance: MemoryToolProvenance = {
                sessionId: sessionID,
                userTurns: await deps.sessions.userTurns(sessionID),
                claim: resolveClaimReceipt(
                  { source: params.source, userQuote: params.user_quote },
                  await consentExchanges(params, sessionID, { toolCallId: id, messageID }),
                ),
              }
              const { repo, lock, author } = await prepareMemoryEngineSession(session.identity, session.paths)
              const result = await runMemoryTool({
                repo,
                lock,
                expectedVersions,
                ...(observedAliases === undefined ? {} : { observedAliases }),
                params: { ...params, author, provenance } as Parameters<typeof runMemoryTool>[0]["params"],
                onStage: (next) => {
                  stage = next
                },
              })
              stage = "report"
              // 시간 초과나 취소로 이미 답한 호출의 늦은 쓰기는 알림을 내지 않는다(omo `tools.ts`).
              if (call.stopped || result.commit === undefined) return { message: result.message, committed: false }
              deps.onCommit?.(sessionID, session.identity, result.commit)
              if (call.stopped || notice === undefined || !notice.enabled(session.identity)) return { message: result.message, committed: false }
              const writeNotice = await writeNoticeFor(identityContext(session), result.commit, { sessionId: sessionID })
              return { message: result.message, committed: true, ...(writeNotice === undefined ? {} : { writeNotice }) }
            },
            { command: params.command, stage: () => stage, timeoutMs: deps.callTimeoutMs ?? MEMORY_CALL_TIMEOUT_MS, signal },
          )
          const refuse = (message: string, metadata?: Record<string, string>): never => {
            announce(sessionID, identity, () => memoryFailureNoticeSpec(message, args))
            throw new ToolError({ message, ...(metadata === undefined ? {} : { metadata }) })
          }
          if (outcome.kind === "stopped") return refuse(outcome.message)
          if (outcome.kind === "failed") {
            if (outcome.error instanceof MemoryStaleReadError) return refuse(outcome.error.message, { errorCode: "stale_read" })
            if (outcome.error instanceof MemoryToolError) return refuse(outcome.error.message)
            throw outcome.error
          }
          const { message, committed, writeNotice } = outcome.value
          if (committed && notice !== undefined) {
            const now = (notice.now ?? Date.now)()
            notice.notify(sessionID, writeNotice === undefined ? memoryDegradedNoticeSpec(args) : memoryWriteNoticeSpec(writeNotice, now, args))
          }
          return { content: message }
        })
      },
    })
  })
}
