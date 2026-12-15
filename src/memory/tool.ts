// senpi omo-senpi `components/memory/tools.ts`, `tool-metadata.ts`, `memory-tool-provenance.ts`(oh-my-openagent ceec5ecc4b)를
// opencode 도구로 옮겼다. 이름, 설명, 매개변수 설명, promptSnippet, promptGuidelines는 senpi 원문 그대로이다.
// 바꾼 점:
// - 매개변수 스키마는 typebox 대신 같은 내용의 JSON Schema이다.
// - senpi는 `tool_call` 이벤트에서 provenance를 넣는다. 여기서는 실행할 때 넣는다. 모델이 보낸 provenance는 버린다.
// - 오류 결과는 opencode 도구 오류(Tool.Error)로 던진다. stale-read는 metadata `errorCode: "stale_read"`를 단다.
// - 사람에게 보이는 write notice와 렌더러는 넣지 않는다.
import type { Plugin } from "@opencode/plugin"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import { USER_QUOTE_RULE, resolveClaimReceipt } from "./core/provenance/claim"
import { runMemoryTool, type MemoryToolCommit, type MemoryToolProvenance } from "./core/tools/memory"
import { MemoryStaleReadError, MemoryToolError } from "./core/tools/tool-errors"
import { pendingConsentExchange } from "./consent.ts"
import { prepareMemoryEngineSession } from "./engine.ts"
import type { MemorySessions } from "./sessions.ts"
import { MEMORY_CALL_TIMEOUT_MS, boundMemoryCall, type MemoryCallStage } from "./tool-call-bound.ts"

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

export function registerMemoryTool(
  tool: Pick<Plugin.Context["tool"], "transform">,
  deps: {
    readonly sessions: MemorySessions
    readonly session: Pick<Plugin.Context["session"], "context">
    readonly warn: (error: unknown) => void
    readonly callTimeoutMs?: number
    /** 커밋한 쓰기마다 부른다(omo `MemoryToolsOptions.onCommit`). soul 파일 알림이 쓴다. */
    readonly onCommit?: (sessionID: string, identity: string, commit: MemoryToolCommit) => void
  },
) {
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
        return deps.sessions.serial(sessionID, async () => {
          let stage: MemoryCallStage = "prepare"
          // 세션 조회와 provenance 준비도 시간 제한과 취소 안에서 한다. 멈춘 요청이 이 세션의 queue를 계속 막지 않게 한다.
          const outcome = await boundMemoryCall(
            async () => {
              const session = await deps.sessions.get(sessionID)
              if (session === undefined) throw new MemoryToolError(`${MEMORY_TOOL_NAME}: ${UNBOUND_IDENTITY_MESSAGE}`)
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
              if (result.commit !== undefined) deps.onCommit?.(sessionID, session.identity, result.commit)
              return result.message
            },
            { command: params.command, stage: () => stage, timeoutMs: deps.callTimeoutMs ?? MEMORY_CALL_TIMEOUT_MS, signal },
          )
          if (outcome.kind === "stopped") throw new ToolError({ message: outcome.message })
          if (outcome.kind === "failed") {
            if (outcome.error instanceof MemoryStaleReadError)
              throw new ToolError({ message: outcome.error.message, metadata: { errorCode: "stale_read" } })
            if (outcome.error instanceof MemoryToolError) throw new ToolError({ message: outcome.error.message })
            throw outcome.error
          }
          return { content: outcome.value }
        })
      },
    })
  })
}
