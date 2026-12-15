// senpi `omo-senpi/src/components/memory/commands/doctor-checks.ts:54-219,344-362`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 기존 3a 저장소 검사와 projection 검사를 별도 모듈에 둔다. 검사 동작은 바꾸지 않는다.
import { createHash } from "node:crypto"
import { hostname } from "node:os"
import { join } from "node:path"
import { externalProjectionStatsAt } from "../core/compile/compile"
import type { ExternalProjectionLimits } from "../core/compile/external-projection-limits"
import { existsSync, readdir, readFile } from "../core/fs/resilient"
import { GitMemoryRepo, GitTimeoutError } from "../core/git"
import { parseLockRecord } from "../core/locks/lock-record"
import { isMemoryContentPath } from "../core/memfs/paths"
import { V1_PERSONA_SEED_SHA256 } from "../core/seeds/default-memory"
import type { MemoryAuditReport } from "../core/audit"
import { defaultIsProcessAlive, type DoctorCheck } from "./doctor-checks"
import { runGit, type MemoryCommandDeps, type MemoryCommandIdentity } from "./shared"
import type { SystemTokenEstimate } from "./tokens"

const PERSONA_PATH = "system/persona.md"
const INTEGRITY_TIMEOUT_MS = 5_000

export async function checkRepository(identity: MemoryCommandIdentity): Promise<DoctorCheck> {
  const repo = identity.paths.repo
  if (!existsSync(join(repo, ".git")))
    return { name: "repository", level: "fail", detail: `missing at ${repo}; run /memfs init to create it` }
  const counts = await runGit(repo, ["count-objects", "-v"])
  const packs = /^packs: (\d+)$/m.exec(counts.stdout)?.[1]
  return counts.code === 0 && packs !== undefined
    ? { name: "repository", level: "ok", detail: `${repo} (git packs: ${packs})` }
    : { name: "repository", level: "ok", detail: `${repo} (git pack count unavailable)` }
}

export async function checkRepositoryIntegrity(repoDir: string): Promise<DoctorCheck> {
  const name = "repository-integrity"
  const repairs =
    `Back up ${repoDir}, including .git and uncommitted files, before attempting repairs. ` +
    "Recover missing Git metadata or objects from a known-good backup if available. " +
    "Otherwise, verify the last good commit and run git reset --mixed <last-good-commit> in the repository " +
    "to keep the working tree. Do not use git reset --hard."
  const fail = (diagnostic: string): DoctorCheck => ({ name, level: "fail", detail: `${diagnostic}; ${repairs}` })
  const diagnostic = (result: Awaited<ReturnType<typeof runGit>>): string =>
    [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("; ").replace(/\r?\n/g, "; ").slice(0, 2_000) || `exit ${result.code}`
  const fsckArgs = ["fsck", "--full", "--no-dangling", "--no-progress"]
  try {
    const tree = await runGit(repoDir, ["ls-tree", "-r", "--name-only", "HEAD^{commit}"], INTEGRITY_TIMEOUT_MS)
    const fsck = await runGit(repoDir, fsckArgs, INTEGRITY_TIMEOUT_MS).catch((error: unknown) => {
      if (!(error instanceof GitTimeoutError)) throw error
      return undefined
    })
    if (tree.code !== 0) {
      const fsckDetail = fsck !== undefined && fsck.code !== 0 ? `; git fsck: ${diagnostic(fsck)}` : ""
      return fail(`HEAD or its tree is unreadable: ${diagnostic(tree)}${fsckDetail}`)
    }
    if (fsck !== undefined)
      return fsck.code === 0 ? { name, level: "ok", detail: "HEAD and its tree are readable; git fsck passed" } : fail(`git fsck: ${diagnostic(fsck)}`)
    const connectivity = await runGit(repoDir, [...fsckArgs, "--connectivity-only"], INTEGRITY_TIMEOUT_MS)
    return connectivity.code === 0
      ? { name, level: "warn", detail: "HEAD and its tree are readable; connectivity passed, but full git fsck timed out" }
      : fail(`git fsck --connectivity-only: ${diagnostic(connectivity)}`)
  } catch (error) {
    return { name, level: "warn", detail: `could not complete the Git integrity check: ${error instanceof Error ? error.message : String(error)}` }
  }
}

async function listMarkdown(root: string, prefix: string): Promise<string[]> {
  const entries = await readdir(prefix === "" ? root : join(root, prefix), { withFileTypes: true }).catch(() => undefined)
  if (entries === undefined) return []
  const files: string[] = []
  for (const entry of entries) {
    if (entry.name === ".git" || (prefix === "" && entry.name === "skills")) continue
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) files.push(...(await listMarkdown(root, relative)))
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(relative)
  }
  return files
}

/** pre-commit hook이 검사하는 frontmatter 범위만 본다. ARCHIVE.md, notes/ 같은 루트 파일은 범위 밖이다. */
export async function checkFrontmatter(repoDir: string, audit: MemoryAuditReport): Promise<DoctorCheck[]> {
  const paths = (await listMarkdown(repoDir, "")).filter(isMemoryContentPath)
  const failures = audit.issues.filter((issue) => issue.code === "frontmatter_invalid").map((issue) => `${issue.path} (${issue.detail})`)
  const frontmatter: DoctorCheck =
    failures.length === 0
      ? { name: "frontmatter", level: "ok", detail: `${paths.length} memory file${paths.length === 1 ? "" : "s"} valid` }
      : {
          name: "frontmatter",
          level: "fail",
          detail: `${failures.length} invalid file${failures.length === 1 ? "" : "s"}: ${failures.join("; ")}; fix the frontmatter or remove the file`,
        }
  const persona: DoctorCheck = paths.includes(PERSONA_PATH)
    ? { name: "persona", level: "ok", detail: `${PERSONA_PATH} present` }
    : { name: "persona", level: "warn", detail: `${PERSONA_PATH} is missing; create it with /memory-init or the memory tools` }
  return [frontmatter, persona]
}

/** system/persona.md가 v1 시드와 바이트까지 같으면 알린다. 고쳐 쓰지는 않는다. */
export async function checkSoulSeed(repoDir: string): Promise<DoctorCheck> {
  const content = await readFile(join(repoDir, PERSONA_PATH)).catch(() => undefined)
  if (content === undefined) return { name: "soul-seed", level: "ok", detail: "no persona file to compare" }
  if (createHash("sha256").update(content).digest("hex") === V1_PERSONA_SEED_SHA256)
    return {
      name: "soul-seed",
      level: "warn",
      detail: `${PERSONA_PATH} is still the v1 seed; review it against the v2 soul seed and rewrite it with the memory tools when ready`,
    }
  return { name: "soul-seed", level: "ok", detail: "persona differs from the v1 seed" }
}

export async function checkLocks(deps: MemoryCommandDeps, locksDir: string): Promise<DoctorCheck> {
  const entries = await readdir(locksDir).catch(() => undefined)
  if (entries === undefined) return { name: "locks", level: "ok", detail: "no lock directory yet" }
  const isAlive = deps.isProcessAlive ?? defaultIsProcessAlive
  const stale: string[] = []
  for (const entry of entries.filter((name) => name.endsWith(".lock"))) {
    const path = join(locksDir, entry)
    const record = parseLockRecord(await readFile(path, "utf8").catch(() => ""))
    if (record === null) {
      stale.push(`${path} (unreadable lock record)`)
      continue
    }
    if (record.hostname !== hostname() || isAlive(record.pid)) continue
    stale.push(`${path} (pid ${record.pid} is not running)`)
  }
  if (stale.length === 0) return { name: "locks", level: "ok", detail: "no stale locks" }
  return {
    name: "locks",
    level: "warn",
    detail: `${stale.length} stale lock${stale.length === 1 ? "" : "s"}: ${stale.join("; ")}; delete the file after confirming no run is active`,
  }
}

export function checkTokens(warnTokens: number, estimate: SystemTokenEstimate): DoctorCheck {
  if (estimate.totalTokens < warnTokens)
    return { name: "tokens", level: "ok", detail: `~${estimate.totalTokens} tokens in system/ (warn at ${warnTokens})` }
  return {
    name: "tokens",
    level: "warn",
    detail: `~${estimate.totalTokens} tokens in system/ reached the ${warnTokens} warning threshold; trim system/ and move detail into external memory`,
  }
}

export async function checkProjection(repoDir: string, agentId: string, limits: ExternalProjectionLimits): Promise<DoctorCheck | undefined> {
  const repo = new GitMemoryRepo({ dir: repoDir, agentId })
  const head = await repo.head()
  if (head === null) return undefined
  const stats = await externalProjectionStatsAt(repo, head, limits)
  const perDirectory = limits.maxEntriesPerDirectory > 0 ? `${limits.maxEntriesPerDirectory}/dir` : "no per-directory limit"
  const bytes = limits.maxBytes > 0 ? `${limits.maxBytes} bytes` : "no byte limit"
  const ordered = stats.recencyUnavailable ? "; commit times unreadable, names listed in name order" : ""
  const detail = `${stats.shown} entries shown, ${stats.omitted} omitted, ${stats.bytes} bytes (limits ${perDirectory}, ${bytes})${ordered}`
  if (stats.overflow)
    return { name: "projection", level: "warn", detail: `${detail}; no listing fits max_bytes, the smallest is ${stats.bytes - stats.maxBytes} bytes over` }
  return { name: "projection", level: stats.omitted > 0 || stats.recencyUnavailable ? "warn" : "ok", detail }
}
