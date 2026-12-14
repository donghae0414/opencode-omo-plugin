// senpi omo-senpi `components/memory/commands/doctor.ts`, `doctor-runtime.ts`, `doctor-checks.ts`, `doctor-projection.ts`
// (oh-my-openagent ceec5ecc4b)를 옮겼다. /doctor는 memory 상태를 검사하고 skill frontmatter의 빠진 `name:`을 고친다.
// 바꾼 점:
// - 이 플러그인에 있는 기능의 검사만 넣었다(오너 결정 B1-Q4): repository, repository-integrity, frontmatter, persona, soul-seed,
//   locks, tokens, projection, audit, facts, skill frontmatter 수리. reflection·dream 검사(worktrees, abandoned-runs,
//   quarantined-runs, receipts, ghost reservation, reflection-health, runtime-size)와 `--fix`는 그 기능과 같이 넣는다.
//   `--json`의 receipts, quarantinedRuns, runtimeSize는 senpi가 계산하지 않을 때의 값(null, [], null)이다.
// - persona 안내의 `/init`은 `/memory-init`이다(B1-Q1).
import { createHash } from "node:crypto"
import { hostname } from "node:os"
import { join } from "node:path"
import { auditMemoryRepo, type MemoryAuditReport } from "../core/audit"
import { externalProjectionStatsAt } from "../core/compile/compile"
import type { ExternalProjectionLimits } from "../core/compile/external-projection-limits"
import { existsSync, readdir, readFile } from "../core/fs/resilient"
import { GitMemoryRepo, GitTimeoutError } from "../core/git"
import { parseLockRecord } from "../core/locks/lock-record"
import { isMemoryContentPath } from "../core/memfs/paths"
import { V1_PERSONA_SEED_SHA256 } from "../core/seeds/default-memory"
import { redactSecretLikeMaterial } from "../core/sync/redact"
import { factsParkedCauseSummary } from "./facts-failure-cause.ts"
import { factsRemediationHint, formatFactsAdvisory, readFactsOverview } from "./facts-status.ts"
import { CommandOutput, parseCommandArgs, requireIdentity, runGit, type MemoryCommandDeps, type MemoryCommandIdentity } from "./shared.ts"
import { formatSkillNameFrontmatterRepairReport, repairMissingSkillNameFrontmatter } from "./skill-frontmatter.ts"
import { estimateSystemTokens, type SystemTokenEstimate } from "./tokens.ts"

export const DOCTOR_DESCRIPTION = "Run deterministic memory health checks and repair skill frontmatter."

type CheckLevel = "ok" | "warn" | "fail"

interface DoctorCheck {
  readonly name: string
  readonly level: CheckLevel
  readonly detail: string
}

const LEVEL_ORDER: Record<CheckLevel, number> = { ok: 0, warn: 1, fail: 2 }
const PERSONA_PATH = "system/persona.md"
const INTEGRITY_TIMEOUT_MS = 5_000

export async function runDoctor(deps: MemoryCommandDeps, out: CommandOutput, sessionID: string, args = ""): Promise<void> {
  const parsed = parseCommandArgs(args, { booleans: ["json"] })
  for (const flag of parsed.flags.keys()) if (flag !== "json") return out.fail(`unknown flag --${flag}`)
  if (parsed.positionals.length > 0 || [...parsed.flags.values()].some((value) => value !== true))
    return out.fail("usage: /doctor [--json]")
  const identity = await requireIdentity(deps, out, sessionID)

  const repoDir = identity.paths.repo
  const repository = await checkRepository(identity)
  const checks: DoctorCheck[] = [repository]
  const extra: string[] = []
  let audit: MemoryAuditReport | null = null
  let skills = { scanned: 0, repaired: 0 }

  if (repository.level === "ok") {
    const integrity = await checkRepositoryIntegrity(repoDir)
    checks.push(integrity)
    const warnTokens = deps.settings.compileWarnTokens
    const systemTokens = await estimateSystemTokens(repoDir)
    audit = await auditMemoryRepo(repoDir, { systemTokens, budgetTokens: warnTokens })
    checks.push(
      ...(await checkFrontmatter(repoDir, audit)),
      await checkSoulSeed(repoDir),
      await checkLocks(deps, identity.paths.locks),
      checkTokens(warnTokens, systemTokens),
    )
    if (integrity.level === "ok") {
      const projection = await checkProjection(repoDir, identity.identity, deps.settings.projection)
      if (projection !== undefined) checks.push(projection)
    }
    if (audit.issues.length === 0) {
      checks.push({ name: "audit", level: "ok", detail: "no structural issues" })
    } else {
      for (const [code, count] of Object.entries(audit.counts)) {
        if (code === "frontmatter_invalid" || count === 0) continue
        const issues = audit.issues.filter((issue) => issue.code === code)
        checks.push({
          name: `audit:${code}`,
          level: code === "file_unreadable" ? "fail" : "warn",
          detail: `${issues.length} issue${issues.length === 1 ? "" : "s"}: ${issues.map((issue) => `${issue.path} -> ${issue.detail}`).join("; ")}`,
        })
      }
    }

    const facts = await checkFacts(deps, identity.paths)
    if (facts !== undefined) checks.push(facts)

    if (integrity.level !== "fail") {
      const repaired = await repairMissingSkillNameFrontmatter(repoDir)
      skills = { scanned: repaired.scanned, repaired: repaired.repaired.length }
      const report = formatSkillNameFrontmatterRepairReport(repaired)
      extra.push(
        `[info] skills: scanned ${repaired.scanned} skill file${repaired.scanned === 1 ? "" : "s"}`,
        ...report
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => `[info] skills: ${line}`),
      )
    }
  }

  const level = worstLevel(checks)
  const text = parsed.flags.has("json")
    ? JSON.stringify(
        redactReportStrings({ identity: identity.identity, level, checks, audit, skills, receipts: null, quarantinedRuns: [], runtimeSize: null }),
        null,
        2,
      )
    : [
        `# Memory doctor: ${identity.identity}`,
        "",
        ...checks.map((check) => `[${check.level}] ${check.name}: ${check.detail}`),
        ...extra,
        ...(level === "fail"
          ? ["", "fix the failing checks above, then re-run /doctor"]
          : level === "warn"
            ? ["", "warnings do not block memory; re-run /doctor after addressing them"]
            : []),
      ].join("\n")
  if (level === "fail") return out.fail(text)
  return out.respond(text, level === "warn" ? "warning" : "info")
}

function worstLevel(checks: readonly DoctorCheck[]): CheckLevel {
  return checks.reduce<CheckLevel>((worst, check) => (LEVEL_ORDER[check.level] > LEVEL_ORDER[worst] ? check.level : worst), "ok")
}

function redactReportStrings(value: unknown): unknown {
  if (typeof value === "string") return redactSecretLikeMaterial(value)
  if (Array.isArray(value)) return value.map(redactReportStrings)
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, redactReportStrings(field)]))
  return value
}

/** 알릴 것이 있을 때만 나온다. 읽을 수 없는 원장은 추출을 막으므로 `fail`이다. */
async function checkFacts(deps: MemoryCommandDeps, identityPaths: MemoryCommandIdentity["paths"]): Promise<DoctorCheck | undefined> {
  const overview = await readFactsOverview({ identityPaths, now: new Date(deps.now?.() ?? Date.now()) })
  const advisory = formatFactsAdvisory(overview)
  if (advisory === undefined) return undefined
  const hint = factsRemediationHint(overview)
  const causes = factsParkedCauseSummary(overview.records, overview.factsDir)
  return {
    name: "facts",
    level: overview.corrupt === undefined ? "warn" : "fail",
    detail: `${advisory.replace(/^facts: /, "")}${hint === undefined ? "" : `; ${hint}`}${causes === undefined ? "" : ` (${causes})`}`,
  }
}

async function checkRepository(identity: MemoryCommandIdentity): Promise<DoctorCheck> {
  const repo = identity.paths.repo
  if (!existsSync(join(repo, ".git")))
    return { name: "repository", level: "fail", detail: `missing at ${repo}; run /memfs init to create it` }
  const counts = await runGit(repo, ["count-objects", "-v"])
  const packs = /^packs: (\d+)$/m.exec(counts.stdout)?.[1]
  return counts.code === 0 && packs !== undefined
    ? { name: "repository", level: "ok", detail: `${repo} (git packs: ${packs})` }
    : { name: "repository", level: "ok", detail: `${repo} (git pack count unavailable)` }
}

async function checkRepositoryIntegrity(repoDir: string): Promise<DoctorCheck> {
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
async function checkFrontmatter(repoDir: string, audit: MemoryAuditReport): Promise<DoctorCheck[]> {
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
async function checkSoulSeed(repoDir: string): Promise<DoctorCheck> {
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

async function checkLocks(deps: MemoryCommandDeps, locksDir: string): Promise<DoctorCheck> {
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

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function checkTokens(warnTokens: number, estimate: SystemTokenEstimate): DoctorCheck {
  if (estimate.totalTokens < warnTokens)
    return { name: "tokens", level: "ok", detail: `~${estimate.totalTokens} tokens in system/ (warn at ${warnTokens})` }
  return {
    name: "tokens",
    level: "warn",
    detail: `~${estimate.totalTokens} tokens in system/ reached the ${warnTokens} warning threshold; trim system/ and move detail into external memory`,
  }
}

async function checkProjection(repoDir: string, agentId: string, limits: ExternalProjectionLimits): Promise<DoctorCheck | undefined> {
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
