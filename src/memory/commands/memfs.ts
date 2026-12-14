// senpi omo-senpi `components/memory/commands/memfs.ts`, `memfs-runtime.ts`, `memfs-extra.ts`, `backup.ts`
// (oh-my-openagent ceec5ecc4b)를 옮겼다. /memfs는 memory repo의 상태를 보고 관리한다. `reset`만 지우는 명령이고, 항상 먼저 백업한다.
// 바꾼 점:
// - 확인·선택 UI가 없으므로 senpi의 noninteractive 경로만 있다(오너 결정 B1-Q3). `reset`은 `--force`가 필요하고, `restore`는 백업
//   이름이 필요하다. 이름이 없으면 있는 백업 목록을 보인다.
// - `status`의 "Skills usage" 블록은 넣지 않았다. skills usage 기록 기능이 이 플러그인에 없어서 그 파일이 없고, senpi도 파일이
//   없으면 블록을 넣지 않는다.
import { join } from "node:path"
import { withRecallTermSavesExcluded } from "../core/recall/bm25-persist-gate"
import { cp, existsSync, readdir, rm } from "../core/fs/resilient"
import { installHooks } from "../core/memfs/hooks"
import { MirrorSync } from "../core/sync/mirror"
import { memoryHookChecker } from "../engine.ts"
import {
  CommandOutput,
  hasGitRepo,
  openRepo,
  parseCommandArgs,
  requireExistingRepo,
  requireIdentity,
  runGit,
  shortSha,
  type MemoryCommandDeps,
  type MemoryCommandIdentity,
  type ParsedCommandArgs,
} from "./shared.ts"
import { formatSkillNameFrontmatterRepairReport, repairMissingSkillNameFrontmatter } from "./skill-frontmatter.ts"
import { estimateSystemTokens } from "./tokens.ts"

export const MEMFS_DESCRIPTION = "Inspect and maintain the memory filesystem repository."

const SUBCOMMANDS = ["status", "init", "sync", "repair", "reset", "backup", "restore", "diff", "tokens"] as const
const BACKUP_PREFIX = "memory-backup-"

interface MemfsInput {
  readonly deps: MemoryCommandDeps
  readonly out: CommandOutput
  readonly parsed: ParsedCommandArgs
  readonly identity: MemoryCommandIdentity
}

const HANDLERS: Record<(typeof SUBCOMMANDS)[number], (input: MemfsInput) => Promise<void>> = {
  status: memfsStatus,
  init: memfsInit,
  sync: memfsSync,
  repair: memfsRepair,
  reset: memfsReset,
  backup: memfsBackup,
  restore: memfsRestore,
  diff: memfsDiff,
  tokens: memfsTokens,
}

export async function runMemfs(deps: MemoryCommandDeps, sessionID: string, args: string): Promise<void> {
  const out = new CommandOutput(deps, sessionID, "/memfs")
  const parsed = parseCommandArgs(args, { booleans: ["force"] })
  const [subcommand] = parsed.positionals
  if (subcommand === undefined) return out.fail(`usage: /memfs <${SUBCOMMANDS.join("|")}>`)
  if (!Object.hasOwn(HANDLERS, subcommand))
    return out.fail(`unknown /memfs subcommand: ${subcommand}; expected one of ${SUBCOMMANDS.join(", ")}`)
  const handler = HANDLERS[subcommand as keyof typeof HANDLERS]

  // senpi `identityForInit`: init은 바인딩이 없어도 설정에서 푼 identity로 repo를 만든다.
  const bound = await deps.sessions.get(sessionID)
  const identity =
    subcommand === "init"
      ? bound === undefined
        ? deps.resolveIdentity?.()
        : { identity: bound.identity, paths: bound.paths }
      : await requireIdentity(deps, out, sessionID)
  if (identity === undefined) return out.fail("no memory identity resolved; check the memory config for this project")
  return handler({ deps, out, parsed, identity })
}

async function memfsStatus({ out, identity }: MemfsInput): Promise<void> {
  const repo = requireExistingRepo(out, identity)
  const head = await repo.head()
  const porcelain = (await repo.status()).split(/\r?\n/).filter((line) => line.trim().length > 0)
  const mirror = await new MirrorSync({ repo }).status()
  const dirty = porcelain.length > 0
  const lines = [
    `# Memfs status: ${identity.identity}`,
    `Repository: ${identity.paths.repo}`,
    `HEAD: ${head === null ? "(no commits)" : shortSha(head)}`,
    `Working tree: ${dirty ? `dirty - ${porcelain.length} entr${porcelain.length === 1 ? "y" : "ies"}` : "clean"}`,
    `Mirror: ${mirror.redactedUrl ?? "not configured"}${mirror.url === undefined ? "" : ` (${mirror.aheadCount} ahead)`}`,
  ]
  if (dirty) lines.push("", ...porcelain, "", "uncommitted changes present; inspect with /memfs diff or commit through the memory tools")
  return out.respond(lines.join("\n"), dirty ? "warning" : "info")
}

async function memfsInit({ out, identity }: MemfsInput): Promise<void> {
  if (hasGitRepo(identity)) {
    const head = await openRepo(identity).head()
    return out.respond(`memory repository already initialized at ${identity.paths.repo}${head === null ? "" : ` (HEAD ${shortSha(head)})`}`)
  }
  const sha = await openRepo(identity).init()
  return out.respond(`initialized memory repository at ${identity.paths.repo} (HEAD ${shortSha(sha)})`)
}

async function memfsSync({ out, identity }: MemfsInput): Promise<void> {
  const mirror = new MirrorSync({ repo: requireExistingRepo(out, identity) })
  const status = await mirror.status()
  if (status.url === undefined) return out.fail("no memory repository mirror configured; set one with /memory-repository set <url>")
  const result = await mirror.pushNow()
  if (!result.pushed) return out.fail(`push to ${status.redactedUrl} failed: ${result.detail}`)
  return out.respond(`pushed main to ${status.redactedUrl}`)
}

async function memfsRepair({ out, identity }: MemfsInput): Promise<void> {
  const repo = requireExistingRepo(out, identity)
  const hooks = installHooks(repo.dir, { checker: memoryHookChecker() })
  const repaired = await repairMissingSkillNameFrontmatter(repo.dir)
  const report = formatSkillNameFrontmatterRepairReport(repaired)
  const owned = hooks.filter(({ status }) => status !== "foreign")
  const foreign = hooks.filter(({ status }) => status === "foreign")
  const lines = [
    `# Memfs repair: ${identity.identity}`,
    `- reinstalled ${owned.length} git hook${owned.length === 1 ? "" : "s"}`,
    ...foreign.map(
      ({ name, path }) => `- left ${name} as it is: ${path} was not installed by omo, so omo's memory checks for that stage do not run`,
    ),
    `- scanned ${repaired.scanned} skill file${repaired.scanned === 1 ? "" : "s"}`,
  ]
  if (report.length > 0) lines.push(...report.split("\n").map((line) => `- ${line}`))
  return out.respond(lines.join("\n"))
}

async function memfsReset({ deps, out, parsed, identity }: MemfsInput): Promise<void> {
  requireExistingRepo(out, identity)
  if (parsed.flags.get("force") !== true)
    return out.fail("reset requires --force in a noninteractive session (no confirmation UI available): /memfs reset --force")
  const backup = await createRepoBackup(deps, identity)
  await rm(identity.paths.repo, { recursive: true, force: true })
  const sha = await openRepo(identity).init()
  return out.respond(`reset complete; backup at ${backup}; new HEAD ${shortSha(sha)}`)
}

async function memfsBackup({ deps, out, identity }: MemfsInput): Promise<void> {
  requireExistingRepo(out, identity)
  return out.respond(`backup written to ${await createRepoBackup(deps, identity)}`)
}

async function memfsRestore({ deps, out, parsed, identity }: MemfsInput): Promise<void> {
  const backups = await listRepoBackups(identity)
  if (backups.length === 0) return out.fail(`no backups found for ${identity.identity} in ${identity.paths.root}`)
  const name = parsed.positionals[1]
  if (name === undefined) return out.fail(`specify a backup name: /memfs restore <name>; available: ${backups.join(", ")}`)
  if (!backups.includes(name)) return out.fail(`unknown backup: ${name}; available: ${backups.join(", ")}`)

  const repoDir = identity.paths.repo
  // recall 순위 계산이 `.git`에 term store를 백그라운드로 저장한다. 백업·삭제·복사 중에는 저장이 시작되거나 끝나지 않게 한다.
  const safetyBackup = await withRecallTermSavesExcluded(repoDir, async () => {
    const safety = existsSync(repoDir) ? await createRepoBackup(deps, identity) : undefined
    await rm(repoDir, { recursive: true, force: true })
    await cp(join(identity.paths.root, name), repoDir, { recursive: true })
    return safety
  })
  return out.respond(`restored ${name} into ${repoDir}${safetyBackup === undefined ? "" : `; safety backup at ${safetyBackup}`}`)
}

async function memfsDiff({ out, identity }: MemfsInput): Promise<void> {
  const repo = requireExistingRepo(out, identity)
  const result = await runGit(repo.dir, ["diff"])
  if (result.code !== 0) return out.fail(`git diff failed: ${result.stderr.trim() || `exit ${result.code}`}`)
  const diff = result.stdout.trim()
  if (diff.length === 0) return out.respond("No changes.")
  return out.respond(`# Memfs diff: ${identity.identity}\n\n${diff}`, "warning")
}

async function memfsTokens({ out, identity }: MemfsInput): Promise<void> {
  const repo = requireExistingRepo(out, identity)
  const estimate = await estimateSystemTokens(repo.dir)
  const lines = [`# System prompt token estimate (bytes/4): ${identity.identity}`, `Total: ~${estimate.totalTokens} tokens (${estimate.totalBytes} bytes)`]
  if (estimate.files.length > 0) {
    lines.push("", "  tokens  path")
    for (const file of estimate.files) lines.push(`  ${String(file.tokens).padStart(6)}  ${file.path}`)
  }
  return out.respond(lines.join("\n"))
}

function backupTimestamp(epochMs: number): string {
  const iso = new Date(epochMs).toISOString()
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 19).replace(/:/g, "")}`
}

/** repo를 identity 디렉터리 안의 새 형제 디렉터리 `memory-backup-<YYYYMMDD-HHMMSS>`로 복사한다. 있는 백업은 덮어쓰지 않는다. */
async function createRepoBackup(deps: MemoryCommandDeps, identity: MemoryCommandIdentity): Promise<string> {
  const stamp = backupTimestamp((deps.now ?? Date.now)())
  let candidate = join(identity.paths.root, `${BACKUP_PREFIX}${stamp}`)
  for (let suffix = 2; existsSync(candidate); suffix += 1) candidate = join(identity.paths.root, `${BACKUP_PREFIX}${stamp}-${suffix}`)
  await cp(identity.paths.repo, candidate, { recursive: true })
  return candidate
}

async function listRepoBackups(identity: MemoryCommandIdentity): Promise<string[]> {
  const entries = await readdir(identity.paths.root).catch(() => [] as string[])
  return entries.filter((entry) => entry.startsWith(BACKUP_PREFIX)).sort()
}
