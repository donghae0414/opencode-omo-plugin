// senpi omo-senpi `components/memory/commands/reflect.ts`, `metadata.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// /reflect [--recent N | --conversation <ids>] [focus text]
//
// Manual reflection request routed through the trigger-wiring sink, which either
// reserves a run immediately or writes the single pending request slot. There is
// deliberately no --auto selector.
// 바꾼 점: 결과는 다른 memory 명령처럼 TUI 알림이고, senpi가 error로 알리는 결과는 명령 오류이다(`shared.ts` `CommandOutput`).
import { resolveReflectionTriggerConfig } from "../trigger-wiring"
import type { ManualReflectionRequest } from "../reflection-wiring"
import { CommandOutput, NOT_BOUND, parseCommandArgs, type MemoryCommandDeps } from "./shared.ts"

export const REFLECT_DESCRIPTION = "Request a memory reflection run now, optionally scoped and focused."
export const REFLECT_HINT = "[--recent N | --conversation <ids>] [focus]"

function parseConversationIds(value: string | true | undefined): string[] | undefined {
  if (value === undefined || value === true) return undefined
  const ids = value
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
  return ids.length > 0 ? ids : undefined
}

export async function runReflect(deps: MemoryCommandDeps, sessionID: string, args: string): Promise<void> {
  const output = new CommandOutput(deps, sessionID, "/reflect")
  const identity = await deps.sessions.get(sessionID)
  if (identity === undefined) return output.fail(NOT_BOUND)

  const triggerConfig = resolveReflectionTriggerConfig(deps.settings, identity.identity)
  if (!triggerConfig.enabled) {
    return output.fail("reflection is disabled; set reflection.enabled to true in your omo config to enable it")
  }

  const sink = deps.requestReflection
  if (sink === undefined) {
    return output.fail("reflection is not available in this session; enable memory reflection in the omo config")
  }

  const parsed = parseCommandArgs(args)
  const recentRaw = parsed.flags.get("recent")
  let recentN: number | undefined
  if (recentRaw !== undefined) {
    const value = recentRaw === true ? Number.NaN : Number.parseInt(recentRaw, 10)
    if (!Number.isInteger(value) || value <= 0) {
      return output.fail("--recent expects a positive integer, for example /reflect --recent 5")
    }
    recentN = value
  }

  const conversationIds = parseConversationIds(parsed.flags.get("conversation"))
  const focus = parsed.positionals.join(" ").trim()
  const request: ManualReflectionRequest = {
    ...(focus.length > 0 ? { focus } : {}),
    ...(recentN === undefined ? {} : { recentN }),
    ...(conversationIds === undefined ? {} : { conversationIds }),
  }

  const receipt = await sink(sessionID, request)
  const scope = [
    recentN === undefined ? undefined : `recent ${recentN}`,
    conversationIds === undefined ? undefined : `conversations ${conversationIds.join(", ")}`,
    focus.length > 0 ? `focus "${focus}"` : undefined,
  ].filter((part): part is string => part !== undefined)
  const suffix = scope.length > 0 ? ` (${scope.join("; ")})` : ""

  if (receipt.disposition === "reserved") {
    await output.respond(`reflection run ${receipt.runId} reserved${suffix}; it starts at the next idle boundary`)
    return
  }
  if (receipt.recoveredRunId !== undefined) {
    await output.respond(
      `reflection request queued as ${receipt.runId}${suffix}; the previous run ${receipt.recoveredRunId} had stopped without releasing its lock, so it was settled and this request runs next`,
    )
    return
  }
  const queued = `reflection request queued as ${receipt.runId}${suffix}; a run is already active and this request runs next`
  await (receipt.stuck === undefined ? output.respond(queued) : output.respond(`${queued}. ${receipt.stuck}`, "warning"))
}
