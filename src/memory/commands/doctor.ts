// senpi `omo-senpi/src/components/memory/commands/doctor-runtime.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 기존 3a 검사와 opencode 명령 알림 경계를 유지한다. persona 안내에는 `/memory-init`을 쓴다.
// - reflection과 dream 검사 및 세션 범위의 `--fix`를 추가한다.
import { auditMemoryRepo, type MemoryAuditReport } from "../core/audit"
import { redactSecretLikeMaterial } from "../core/sync/redact"
import { DEFAULT_RUNTIME_MAX_BYTES, DEFAULT_RUNTIME_RETENTION } from "../core/retention"
import { resolveRuntimeMaxBytes, resolveRuntimeRetentionPolicy } from "../memory-runtime-retention"
import { checkAbandonedRuns, checkReflectionHealth, checkWorktrees, type CheckLevel, type DoctorCheck } from "./doctor-checks"
import { checkFrontmatter, checkLocks, checkProjection, checkRepository, checkRepositoryIntegrity, checkSoulSeed, checkTokens } from "./doctor-repo-checks"
import { checkRuntimeSize, type RuntimeSizeReport } from "./doctor-runtime-size"
import { checkQuarantinedRuns, checkReceipts, type QuarantinedRun, type ReceiptSummaries } from "./doctor-receipts"
import { checkGhostReservation } from "./doctor-reservation"
import { factsParkedCauseSummary } from "./facts-failure-cause.ts"
import { factsRemediationHint, formatFactsAdvisory, readFactsOverview } from "./facts-status.ts"
import { CommandOutput, parseCommandArgs, requireIdentity, runGit, type MemoryCommandDeps, type MemoryCommandIdentity } from "./shared.ts"
import { formatSkillNameFrontmatterRepairReport, repairMissingSkillNameFrontmatter } from "./skill-frontmatter.ts"
import { estimateSystemTokens } from "./tokens.ts"

export const DOCTOR_DESCRIPTION = "Run deterministic memory health checks and repair skill frontmatter."

const LEVEL_ORDER: Record<CheckLevel, number> = { ok: 0, warn: 1, fail: 2 }

export async function runDoctor(deps: MemoryCommandDeps, out: CommandOutput, sessionID: string, args = ""): Promise<void> {
  const parsed = parseCommandArgs(args, { booleans: ["json", "fix", "dry-run"] })
  for (const flag of parsed.flags.keys())
    if (flag !== "json" && flag !== "fix" && flag !== "dry-run") return out.fail(`unknown flag --${flag}`)
  if (
    parsed.positionals.length > 0 ||
    [...parsed.flags.values()].some((value) => value !== true) ||
    (parsed.flags.has("dry-run") && !parsed.flags.has("fix"))
  ) return out.fail("usage: /doctor [--json] [--fix [--dry-run]]")
  const identity = await requireIdentity(deps, out, sessionID)
  const fixLines =
    parsed.flags.has("fix") && deps.reflectionLockFix !== undefined
      ? await deps.reflectionLockFix(sessionID, { dryRun: parsed.flags.has("dry-run") })
      : []

  const repoDir = identity.paths.repo
  const repository = await checkRepository(identity)
  const checks: DoctorCheck[] = [repository]
  const extra = fixLines.map((line) => `[fix] ${line}`)
  let audit: MemoryAuditReport | null = null
  let skills = { scanned: 0, repaired: 0 }
  let receipts: ReceiptSummaries | null = null
  let quarantinedRuns: readonly QuarantinedRun[] = []
  let runtimeSize: RuntimeSizeReport | null = null

  if (repository.level === "ok") {
    const integrity = await checkRepositoryIntegrity(repoDir)
    checks.push(integrity)
    const warnTokens = deps.settings.compileWarnTokens
    const systemTokens = await estimateSystemTokens(repoDir)
    audit = await auditMemoryRepo(repoDir, { systemTokens, budgetTokens: warnTokens })
    const now = deps.now?.() ?? Date.now()
    const receiptCheck = await checkReceipts(identity.paths.runtime, now)
    const quarantine = await checkQuarantinedRuns(identity.paths.reflection)
    receipts = receiptCheck.receipts
    quarantinedRuns = quarantine.runs
    const { runtime, agents, reflection } = deps.settings
    const settings = runtime === undefined ? undefined : { runtime, agents }
    const policy = settings === undefined ? DEFAULT_RUNTIME_RETENTION : resolveRuntimeRetentionPolicy(settings, identity.identity)
    const size = await checkRuntimeSize(identity.paths, {
      maxBytes: settings === undefined ? DEFAULT_RUNTIME_MAX_BYTES : resolveRuntimeMaxBytes(settings, identity.identity),
      policy,
      now,
      reflectionEnabled: agents[identity.identity]?.reflection?.enabled ?? reflection.enabled,
      discardUnreflectedJournals: policy.discardUnreflectedJournals ?? false,
      measureBudgetMs: policy.passBudgetMs ?? 60_000,
    })
    runtimeSize = size.report
    checks.push(
      ...(await checkFrontmatter(repoDir, audit)),
      await checkSoulSeed(repoDir),
      await checkLocks(deps, identity.paths.locks),
      await checkWorktrees(identity),
      await checkAbandonedRuns(identity.paths.reflection),
      quarantine.check,
      receiptCheck.check,
      await checkGhostReservation(identity.paths, deps),
      await checkReflectionHealth(identity.paths.reflection, { now }),
      checkTokens(warnTokens, systemTokens),
      size.check,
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
        redactReportStrings({ identity: identity.identity, level, checks, audit, skills, receipts, quarantinedRuns, runtimeSize }),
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
