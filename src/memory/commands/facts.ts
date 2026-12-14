// senpi omo-senpi `components/memory/commands/facts.ts`(oh-my-openagent ceec5ecc4b)를 옮겼다.
// /facts는 facts 추출의 큐와 실패 기록을 보이고, `retry`는 실패 기록을 지우고 추출을 한 번 시작하는 유일한 수동 unpark 경로이다.
// watermark는 바꾸지 않는다.
import { FactsFailureStore } from "../core/facts/failures-store"
import { formatFactsStatus, readFactsOverview } from "./facts-status.ts"
import { CommandOutput, parseCommandArgs, requireIdentity, type MemoryCommandDeps, type MemoryCommandIdentity } from "./shared.ts"

export const FACTS_DESCRIPTION = "Show facts-extraction queue/backoff state, or manually retry parked batches."

export async function runFacts(deps: MemoryCommandDeps, sessionID: string, args: string): Promise<void> {
  const out = new CommandOutput(deps, sessionID, "/facts")
  const identity = await requireIdentity(deps, out, sessionID)
  const parsed = parseCommandArgs(args)
  const conversationFlag = parsed.flags.get("conversation")
  const conversationId = typeof conversationFlag === "string" ? conversationFlag : undefined
  if (parsed.positionals[0] === "retry") return runRetry(deps, out, sessionID, identity.paths, conversationId)
  if (parsed.positionals.length > 0) return out.fail(`unknown /facts subcommand "${parsed.positionals[0]}"; use /facts or /facts retry`)
  const overview = await readFactsOverview({ identityPaths: identity.paths, now: new Date(deps.now?.() ?? Date.now()) })
  return out.respond(formatFactsStatus(identity.identity, overview))
}

async function runRetry(
  deps: MemoryCommandDeps,
  out: CommandOutput,
  sessionID: string,
  identityPaths: MemoryCommandIdentity["paths"],
  conversationId: string | undefined,
): Promise<void> {
  const store = new FactsFailureStore({ identityPaths })
  const before = await store
    .readFailures()
    .catch((error: unknown) =>
      out.fail(
        `cannot retry: the failure ledger is unreadable (${error instanceof Error ? error.message : String(error)}); repair or remove failures.json first`,
      ),
    )
  const matching = before.entries.filter((record) => conversationId === undefined || record.conversationId === conversationId)
  if (matching.length === 0) {
    const scope = conversationId === undefined ? "the facts ledger" : `conversation ${conversationId}`
    return out.respond(`no failure records to clear for ${scope}; nothing was retried`)
  }
  const removed = await store.clearForRetry(conversationId === undefined ? {} : { conversationId })
  // 한 번만 시작한다. 추출기는 결과를 기다리지 않으므로, 결과는 다음 /facts에서 본다.
  await deps.launchFacts?.(sessionID)
  const names = [...new Set(matching.map((record) => record.conversationId))].sort()
  const unparked = matching.filter((record) => record.state === "parked").length
  const unparkedNote = unparked === 0 ? "" : `; ${unparked} parked ${unparked === 1 ? "batch" : "batches"} unparked`
  return out.respond(
    `cleared ${removed} record${removed === 1 ? "" : "s"} for ${names.join(", ")}; one retry attempt was started${unparkedNote}; run /facts again to check whether any batch parked again`,
  )
}
