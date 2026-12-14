// senpi omo-senpi `components/memory/commands/memory.ts`, `memory-unlock.ts`(oh-my-openagent ceec5ecc4b)를 옮겼다.
// /memory: 커밋된 HEAD의 system 본문, external·skills 이름, 커밋하지 않은 변경을 보인다. `adopt`는 다른 writer가 남긴 편집을
// 커밋하고, `doctor`는 /doctor와 같고, `unlock`은 남은 git lock을 다시 확인하고 지운다.
// 바꾼 점:
// - 확인 UI가 없으므로 `unlock`은 senpi의 noninteractive 경로이다. `--force` 없이는 찾은 내용과 `--force` 안내만 보인다(B1-Q3).
// - 안내 문구의 `/init`은 이 플러그인의 이름 `/memory-init`이다(B1-Q1). opencode `/init`은 AGENTS.md를 만드는 다른 명령이다.
import { isAbsolute, join } from "node:path"
import { GitMemoryRepo } from "../core/git"
import { inspectStrandedGitLock, unlockStrandedGitLock, type UnlockFindings } from "../core/git/repo-lock-unlock"
import { withLock } from "../core/locks/acquire"
import { memoryWriterLockPath } from "../core/locks/domains"
import { createLockRecord } from "../core/locks/lock-record"
import { parseMemoryFile } from "../core/memfs/frontmatter"
import { adoptExternalEdits } from "../core/tools/adopt-external"
import { runDoctor } from "./doctor.ts"
import {
  CommandOutput,
  hasGitRepo,
  openRepo,
  parseCommandArgs,
  requireIdentity,
  shortSha,
  type MemoryCommandDeps,
  type MemoryCommandIdentity,
} from "./shared.ts"

export const MEMORY_DESCRIPTION =
  "View committed memory: HEAD, system bodies, external names, and uncommitted changes; adopt commits edits another writer left behind as an external edit; doctor checks repository integrity; unlock re-checks and removes a stranded git lock."

export async function runMemory(deps: MemoryCommandDeps, sessionID: string, args: string): Promise<void> {
  const out = new CommandOutput(deps, sessionID, "/memory")
  const doctor = args.trimStart().match(/^doctor(?:\s+|$)(.*)$/s)
  if (doctor?.[1] !== undefined) return runDoctor(deps, out, sessionID, doctor[1])
  const identity = await requireIdentity(deps, out, sessionID)

  const parsed = parseCommandArgs(args, { booleans: ["force"] })
  if (parsed.positionals[0] === "unlock")
    return runMemoryUnlock(out, identity, parsed.positionals.slice(1).join(" "), parsed.flags.get("force") === true)
  if (parsed.positionals[0] === "adopt" && parsed.positionals.length === 1) return runMemoryAdopt(out, identity, sessionID)
  if (parsed.positionals.length > 0)
    return out.fail(`unknown /memory subcommand "${parsed.positionals[0]}"; use /memory, /memory adopt, /memory doctor, or /memory unlock <lock path>`)

  if (!hasGitRepo(identity))
    return out.fail(`no memory repository for ${identity.identity} at ${identity.paths.repo}; run /memfs init or /memory-init to create one`)

  const repo = openRepo(identity)
  const head = await repo.head()
  if (head === null) return out.fail(`memory repository at ${identity.paths.repo} has no commits yet; run /memory-init`)

  const porcelain = (await repo.status()).split(/\r?\n/).filter((line) => line.trim().length > 0)
  const paths = await repo.lsTree(head)
  const externalPaths = paths.filter((path) => !isSystemMarkdown(path) && !isSkillPath(path))
  const lines = [
    `# Memory: ${identity.identity}`,
    `HEAD: ${shortSha(head)} (${porcelain.length === 0 ? "clean" : `dirty - ${porcelain.length} entr${porcelain.length === 1 ? "y" : "ies"}`})`,
    `Repository: ${identity.paths.repo}`,
    "",
    ...(await renderSystemSection(repo, head, paths)),
    ...renderNameSection("External memory (committed)", externalPaths),
    ...renderNameSection("Skills (committed)", paths.filter(isSkillPath)),
  ]
  if (porcelain.length > 0) lines.push("", "## Uncommitted changes", ...porcelain)
  return out.respond(lines.join("\n"))
}

function isSystemMarkdown(path: string): boolean {
  return path.startsWith("system/") && path.endsWith(".md")
}

function isSkillPath(path: string): boolean {
  return path.startsWith("skills/")
}

async function renderSystemSection(repo: GitMemoryRepo, head: string, paths: readonly string[]): Promise<string[]> {
  const systemPaths = paths.filter(isSystemMarkdown).sort((left, right) => left.localeCompare(right))
  if (systemPaths.length === 0) return ["## System memory (committed)", "", "_no system memory files committed_"]
  const lines = ["## System memory (committed)"]
  for (const path of systemPaths) {
    const raw = await repo.show(head, path)
    const parsed = (() => {
      try {
        return parseMemoryFile(raw)
      } catch {
        return undefined
      }
    })()
    const heading = parsed === undefined ? `### ${path} - (invalid frontmatter)` : `### ${path} - ${parsed.frontmatter.description}`
    lines.push("", heading, "", (parsed?.body ?? raw).trimEnd())
  }
  return lines
}

function renderNameSection(title: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return []
  const sorted = [...paths].sort((left, right) => left.localeCompare(right))
  return ["", `## ${title}`, ...sorted.map((path) => `- ${path}`)]
}

async function runMemoryAdopt(out: CommandOutput, identity: MemoryCommandIdentity, sessionID: string): Promise<void> {
  if (!hasGitRepo(identity)) return out.fail(`no memory repository for ${identity.identity} at ${identity.paths.repo}`)
  const result = await adoptExternalEdits({
    repo: openRepo(identity),
    author: { agentId: identity.identity, authorName: "Human" },
    sessionId: sessionID,
    lock: async (domain, operation) => {
      if (domain !== "memory-write") throw new Error(`unsupported lock domain '${domain}'`)
      const record = await createLockRecord(`/memory adopt (${identity.identity})`)
      return withLock(memoryWriterLockPath(identity.paths.locks), record, operation, { waitTimeoutMs: 5_000 })
    },
  }).catch((error: unknown) => out.fail(error instanceof Error ? error.message : String(error)))
  if (result.status === "clean") return out.respond("memory repository is clean; nothing to adopt")
  return out.respond([`adopted the external edit as ${shortSha(result.sha)}:`, ...result.paths.map((path) => `- ${path}`)].join("\n"))
}

async function runMemoryUnlock(out: CommandOutput, identity: MemoryCommandIdentity, rawPath: string, force: boolean): Promise<void> {
  const repoDir = identity.paths.repo
  if (rawPath.length === 0) return out.fail("usage: /memory unlock <lock path> [--force]")
  const lockPath = isAbsolute(rawPath) ? rawPath : join(repoDir, rawPath)

  const inspection = await inspectStrandedGitLock(repoDir, lockPath)
  if (inspection.kind === "not-a-git-lock")
    return out.fail(`${lockPath} is not a git lock file of the memory repository at ${repoDir}; nothing was removed`)
  if (inspection.kind === "missing") return out.respond(`${lockPath} no longer exists; nothing to unlock`)
  if (inspection.verdict === "refuse") return out.fail(refusal(inspection))

  if (!force)
    return out.respond(
      `${describeFindings(inspection).join("\n")}\n\nNo live process was found using this lock. Run /memory unlock ${inspection.lockPath} --force to remove it.`,
    )

  const outcome = await unlockStrandedGitLock(repoDir, inspection)
  switch (outcome.kind) {
    case "removed":
      return out.respond(`Removed ${outcome.lockPath}. Retry the memory write.`)
    case "refused":
      return out.fail(refusal(outcome.inspection))
    case "changed":
      return out.fail(
        `${outcome.lockPath} changed after it was checked (a git process took it again); it was kept. Run /memory unlock again once that process is done.`,
      )
    case "missing":
      return out.respond(`${lockPath} no longer exists; nothing to unlock`)
    case "not-a-git-lock":
      return out.fail(`${lockPath} is no longer a git lock file of the memory repository; nothing was removed`)
    case "unlink-failed":
      return out.fail(`${outcome.lockPath} could not be removed: ${outcome.message}`)
  }
}

function pidList(pids: readonly number[] | null, unknown: string): string {
  if (pids === null) return unknown
  return pids.length === 0 ? "none" : pids.map(String).join(", ")
}

function describeWriter(writer: UnlockFindings["writer"]): string {
  switch (writer.kind) {
    case "none":
      return "none"
    case "alive":
      return `pid ${writer.pid}${writer.pid === process.pid ? " (this session's process)" : ""}`
    case "unknown":
      return "could not be determined on this system"
  }
}

function describeFindings(findings: UnlockFindings): string[] {
  return [
    `Lock: ${findings.lockPath}`,
    `- processes holding it open: ${pidList(findings.holders, "could not be determined on this system")}`,
    `- processes working in the repository: ${pidList(findings.repoUsers, "could not be determined on this system")}`,
    `- live memory writer: ${describeWriter(findings.writer)}`,
  ]
}

function refusal(findings: UnlockFindings): string {
  const reason =
    findings.writer.kind === "unknown"
      ? `Not removed: the memory writer could not be determined (its lock record ${findings.writerLockPath ?? ""} is unreadable, from another host, or its process cannot be checked). If no memory session is running, remove that record and run /memory unlock again.`
      : "Not removed: a live process is still using this lock. Let it finish (or stop it), then run /memory unlock again."
  return [...describeFindings(findings), "", reason].join("\n")
}
