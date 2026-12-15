// omo 원본 omo-senpi `components/memory/commands/dream.ts`, `metadata.ts:42-45`(oh-my-openagent 4cda6c98f2)를 이식했다.
// /dream [--auto | --recent N | --conversation <ids> | --from transcript:<path>] [--to <doc>] [focus]
// 바꾼 점:
// - 결과는 다른 memory 명령처럼 TUI 알림이고, senpi가 error로 알리는 결과는 명령 오류이다(`shared.ts` `CommandOutput`).
// - senpi `ctx.sessionManager.getSessionId()`는 opencode 명령의 세션 id이고, `--from`의 상대 경로는 senpi 세션 cwd 대신 플러그인
//   디렉터리를 기준으로 한다.
import { isAbsolute, relative, sep } from "node:path"

import { validateMemoryPath } from "../core/memfs/paths"
import { selectRecentDreamConversations } from "../dream-selector"
import type { ManualDreamRequest } from "../dream-trigger"
import { resolveDreamTriggerSettings } from "../dream-trigger-gates"
import { stageDreamTranscript } from "./dream-staging"
import { CommandOutput, parseCommandArgs, requireIdentity, type MemoryCommandDeps } from "./shared.ts"

export const DREAM_DESCRIPTION = "Request a manual multi-conversation memory dream run."
export const DREAM_HINT = "[--auto | --recent N | --conversation <ids> | --from transcript:<path>] [--to <doc>] [focus]"

const MODE_FLAGS = ["auto", "recent", "conversation", "from"] as const

export async function runDream(deps: MemoryCommandDeps, sessionID: string, args: string): Promise<void> {
  const output = new CommandOutput(deps, sessionID, "/dream")
  const identity = await requireIdentity(deps, output, sessionID)
  const sink = deps.requestDream
  if (sink === undefined) return output.fail("dreaming is not available in this session; restart with memory enabled")

  const parsed = parseCommandArgs(args, { booleans: ["auto"] })
  const selectedModes = MODE_FLAGS.filter((flag) => parsed.flags.has(flag))
  if (selectedModes.length > 1) return output.fail("choose exactly one of --auto, --recent, --conversation, or --from")

  const focus = parsed.positionals.join(" ").trim()
  let targetDoc: string | undefined
  try {
    targetDoc = resolveTargetDoc(identity.paths.repo, parsed.flags.get("to"))
  } catch (error) {
    return output.fail(errorMessage(error))
  }

  let conversationIds: readonly string[] | undefined
  try {
    if (parsed.flags.has("recent")) {
      const recentN = positiveInteger(parsed.flags.get("recent"), "--recent")
      const settings = resolveDreamTriggerSettings(deps.settings, identity.identity)
      const selected = await selectRecentDreamConversations(
        {
          transcriptsDir: identity.paths.transcripts,
          currentConversationId: sessionID,
          autoSelectMax: settings.autoSelectMax,
          autoSelectMaxBytes: settings.autoSelectMaxChars,
          now: () => new Date(deps.now?.() ?? Date.now()),
        },
        recentN,
        { ...(focus.length === 0 ? {} : { focus }) },
      )
      if (selected.conversationIds.length === 0) throw new TypeError("--recent found no unreflected conversations")
      conversationIds = selected.conversationIds
    } else if (parsed.flags.has("conversation")) {
      conversationIds = conversationList(parsed.flags.get("conversation"))
    } else if (parsed.flags.has("from")) {
      const source = requiredValue(parsed.flags.get("from"), "--from")
      if (!source.startsWith("transcript:") || source.slice("transcript:".length).length === 0) {
        throw new TypeError("--from expects transcript:<path> to a senpi session JSONL file")
      }
      const staged = await stageDreamTranscript(
        source.slice("transcript:".length),
        identity.paths.transcripts,
        deps.directory ?? process.cwd(),
      )
      conversationIds = [staged.conversationId]
    }
  } catch (error) {
    return output.fail(errorMessage(error))
  }

  const request: ManualDreamRequest = {
    ...(focus.length === 0 ? {} : { focus }),
    ...(conversationIds === undefined ? {} : { conversationIds }),
    ...(targetDoc === undefined ? {} : { targetDoc }),
  }
  const outcome = await sink(sessionID, request)
  if (!outcome.fired) return output.fail(dreamRejection(outcome.rejection))
  await output.respond(
    outcome.status === "active"
      ? `dream run ${outcome.runId} reserved`
      : `dream request queued as ${outcome.runId}; another memory run is active`,
  )
}

function resolveTargetDoc(repoDir: string, value: string | true | undefined): string | undefined {
  if (value === undefined) return undefined
  const raw = requiredValue(value, "--to")
  if (isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw)) {
    throw new TypeError("--to must be a memory-repo-relative document path")
  }
  let absolute: string
  try {
    absolute = validateMemoryPath(repoDir, raw, { fieldName: "--to", toolPath: false })
  } catch {
    throw new TypeError("--to must be a memory-repo-relative document path without traversal")
  }
  const path = relative(repoDir, absolute).split(sep).join("/")
  if (!path.endsWith(".md")) throw new TypeError("--to must target a .md document in the memory repo")
  return path
}

function positiveInteger(value: string | true | undefined, flag: string): number {
  const raw = requiredValue(value, flag)
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed <= 0) throw new TypeError(`${flag} expects a positive integer`)
  return parsed
}

function conversationList(value: string | true | undefined): string[] {
  const ids = requiredValue(value, "--conversation")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
  if (ids.length === 0) throw new TypeError("--conversation expects one or more comma-separated ids")
  return [...new Set(ids)]
}

function requiredValue(value: string | true | undefined, flag: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new TypeError(`${flag} requires a value`)
  return value.trim()
}

function dreamRejection(rejection: string): string {
  if (rejection === "no_unreflected_content") return "dream found no unreflected content to process"
  if (rejection === "no_session") return "dreaming is not available without a bound memory session"
  if (rejection === "parked")
    return "automatic memory reflection is paused after repeated failures; run /reflect to retry now"
  return `dream request was not started: ${rejection}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
