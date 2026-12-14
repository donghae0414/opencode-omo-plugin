// senpi omo-senpi `components/memory/commands/memory-repository.ts`(oh-my-openagent ceec5ecc4b)를 옮겼다.
// /memory-repository set|unset|status|push는 memory repo의 push 전용 mirror를 설정한다. 사용자에게 보이는 URL은 MirrorSync가 가린다.
// 바꾼 점: 이 플러그인에는 커밋마다 push하는 post-commit hook이 없다(오너 결정 B1-Q2). mirror에는 `push`와 `/memfs sync`만 올린다.
// `set`의 첫 push 실패 문구는 senpi 원문 그대로 둔다(오너 결정 B1-Q2b).
import { MirrorSync } from "../core/sync/mirror"
import { CommandOutput, parseCommandArgs, requireExistingRepo, requireIdentity, type MemoryCommandDeps } from "./shared.ts"

export const MEMORY_REPOSITORY_SUBCOMMANDS = ["set", "unset", "status", "push"] as const
export const MEMORY_REPOSITORY_DESCRIPTION = "Configure the push-only mirror remote for the memory repository."

const NOT_CONFIGURED = "no memory repository configured; set one with /memory-repository set <url>"

export async function runMemoryRepository(deps: MemoryCommandDeps, sessionID: string, args: string): Promise<void> {
  const out = new CommandOutput(deps, sessionID, "/memory-repository")
  const identity = await requireIdentity(deps, out, sessionID)
  const [subcommand, value] = parseCommandArgs(args).positionals
  if (subcommand === undefined) return out.fail(`usage: /memory-repository <${MEMORY_REPOSITORY_SUBCOMMANDS.join("|")}> [url]`)
  const mirror = new MirrorSync({ repo: requireExistingRepo(out, identity) })

  if (subcommand === "set") {
    if (value === undefined) return out.fail("usage: /memory-repository set <url>")
    const result = await mirror.set(value)
    const target = (await mirror.status()).redactedUrl ?? "the configured mirror"
    return result.pushed
      ? out.respond(`memory repository set to ${target}; initial push succeeded`)
      : out.respond(
          `memory repository set to ${target}; initial push failed: ${result.detail}. Local commits are unaffected and every future commit retries the push.`,
          "warning",
        )
  }
  if (subcommand === "unset") {
    await mirror.unset()
    return out.respond("memory repository unset; commits stay local from now on")
  }
  if (subcommand === "status") {
    const status = await mirror.status()
    if (status.url === undefined) return out.respond(NOT_CONFIGURED)
    const lines = [`# Memory repository: ${identity.identity}`, `Mirror: ${status.redactedUrl}`, `Commits ahead of mirror: ${status.aheadCount}`]
    if (status.lastLogLines.length > 0) lines.push("", "## Recent push log", ...status.lastLogLines)
    return out.respond(lines.join("\n"))
  }
  if (subcommand === "push") {
    const status = await mirror.status()
    if (status.url === undefined) return out.fail(NOT_CONFIGURED)
    const result = await mirror.pushNow()
    return result.pushed ? out.respond(`pushed main to ${status.redactedUrl}`) : out.fail(`push failed: ${result.detail}`)
  }
  return out.fail(`unknown /memory-repository subcommand: ${subcommand}; expected one of ${MEMORY_REPOSITORY_SUBCOMMANDS.join(", ")}`)
}
