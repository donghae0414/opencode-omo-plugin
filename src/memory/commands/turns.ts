// senpi omo-senpi `components/memory/commands/remember.ts`, `init.ts`, `recompile.ts`(oh-my-openagent ceec5ecc4b)를 옮겼다.
// /remember와 /memory-init은 모델이 memory를 쓰게 하는 사용자 turn을 보내고, /recompile은 다음 turn이 HEAD로 다시 컴파일하게 한다.
// 바꾼 점:
// - senpi는 `ctx.waitForIdle()` 뒤에 `pi.sendUserMessage`로 보낸다. 여기는 opencode 기본 `/init`처럼 `session.prompt`로 보내고
//   `delivery: "queue"`로 지금 실행이 끝난 뒤에 들어가게 한다. senpi처럼 user turn 수에는 세지 않는다(`MEMORY_COMMAND_SOURCE`).
// - senpi `/init`은 `/memory-init`으로 등록한다(오너 결정 B1-Q1). opencode에 AGENTS.md를 만드는 기본 `/init`이 있다.
import { CommandOutput, hasGitRepo, MEMORY_COMMAND_SOURCE, openRepo, requireIdentity, shortSha, type MemoryCommandDeps } from "./shared.ts"

export const REMEMBER_DESCRIPTION = "Persist text to long-term memory via a memory-tool turn."
export const INIT_DESCRIPTION = "Initialize the memory repository and instruct the agent to create initial memory."
export const RECOMPILE_DESCRIPTION = "Recompile the memory block into the system prompt on the next agent run."

export const REMEMBER_INSTRUCTION =
  "[MEMORY REQUEST] Persist this as long-term memory if appropriate. Use your memory tools: " +
  "choose the most appropriate memory file (create one if no relevant file exists), avoid " +
  "duplicates, match the existing formatting of the file, then briefly confirm what you " +
  "remembered and where you stored it."

export async function runRemember(deps: MemoryCommandDeps, sessionID: string, args: string): Promise<void> {
  const out = new CommandOutput(deps, sessionID, "/remember")
  const identity = await requireIdentity(deps, out, sessionID)
  const text = args.trim()
  if (text.length === 0) return out.fail("usage: /remember <text>")
  await sendTurn(deps, sessionID, `${REMEMBER_INSTRUCTION}\n\n${text}`)
  return out.respond(`memory request sent for ${identity.identity}`)
}

export async function runMemoryInit(deps: MemoryCommandDeps, sessionID: string): Promise<void> {
  const out = new CommandOutput(deps, sessionID, "/memory-init")
  const identity = await requireIdentity(deps, out, sessionID)
  const repo = openRepo(identity)
  const head = hasGitRepo(identity) ? await repo.head() : null
  if (head !== null)
    return out.fail(`memory already initialized for ${identity.identity} (HEAD ${shortSha(head)}); use /memory to view or /doctor to audit`)
  await repo.init()
  await sendTurn(deps, sessionID, initInstruction(identity.paths.repo))
  return out.respond(`initialized memory repository at ${identity.paths.repo}; initialization turn sent`)
}

export async function runRecompile(deps: MemoryCommandDeps, sessionID: string): Promise<void> {
  const out = new CommandOutput(deps, sessionID, "/recompile")
  const identity = await requireIdentity(deps, out, sessionID)
  deps.bustPromptCache()
  return out.respond(
    `memory prompt cache cleared for ${identity.identity}; the next agent run recompiles from HEAD (the current run keeps its prompt)`,
  )
}

function sendTurn(deps: MemoryCommandDeps, sessionID: string, text: string) {
  return deps.session.prompt({ sessionID: sessionID as never, text, delivery: "queue", metadata: { source: MEMORY_COMMAND_SOURCE } })
}

function initInstruction(repoPath: string): string {
  return [
    "[MEMORY INITIALIZATION]",
    `The user invoked /memory-init. Your memory repository was just initialized at ${repoPath} and is projected on the local filesystem. Inspect it before writing.`,
    "",
    "Create your initial memory now:",
    "- system/persona.md: who you are (identity, communication style, durable behavioral rules). This file compiles into every future system prompt; keep it curated.",
    "- system/human.md: what you know about the user (goals, preferences, collaboration style).",
    "- Additional system/ index files when useful: compact summaries with [[path]] discovery links into external memory.",
    "",
    "Every memory file uses this format:",
    "---",
    "description: <single-line purpose>",
    "---",
    "<body>",
    "",
    "Store durable, generalizable knowledge, not transient session state. Do not overwrite existing files; extend them.",
  ].join("\n")
}
