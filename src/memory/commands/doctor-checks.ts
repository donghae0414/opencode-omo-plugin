// senpi `omo-senpi/src/components/memory/commands/doctor-checks.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - reflection 검사만 추가한다. 기존 검사와 git 실행은 플러그인의 구현을 사용한다.
import { join } from "node:path"
import { existsSync, readdir, readFile } from "../core/fs/resilient"
import { readReflectionParkFile } from "../core/reflection/park-file"
import { locateReflectionChildLog, readReflectionHealth, reflectionParkNextProbeAt, reflectionRemediation } from "../worker"
import { runGit, type MemoryCommandIdentity } from "./shared"

export type CheckLevel = "ok" | "warn" | "fail"

export interface DoctorCheck {
  readonly name: string
  readonly level: CheckLevel
  readonly detail: string
}

export async function checkWorktrees(identity: MemoryCommandIdentity): Promise<DoctorCheck> {
  const { repo, worktrees } = identity.paths
  if (!existsSync(join(repo, ".git"))) {
    return { name: "worktrees", level: "ok", detail: "no repository to inspect" }
  }

  const result = await runGit(repo, ["worktree", "list", "--porcelain"])
  if (result.code !== 0) {
    return {
      name: "worktrees",
      level: "warn",
      detail: `could not list worktrees: ${result.stderr.trim() || `exit ${result.code}`}`,
    }
  }

  const registered = new Set(
    result.stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith("worktree "))
      .map((line) => line.slice("worktree ".length).trim()),
  )

  let entries: string[]
  try {
    entries = await readdir(worktrees)
  } catch {
    return { name: "worktrees", level: "ok", detail: "no reflection worktrees" }
  }

  const orphans = entries.map((entry) => join(worktrees, entry)).filter((path) => !registered.has(path))
  const missing = [...registered].filter((path) => path.startsWith(`${worktrees}/`) && !existsSync(path))

  const problems = [
    ...orphans.map((path) => `${path} (not registered with git)`),
    ...missing.map((path) => `${path} (registered but missing; run git worktree prune)`),
  ]
  if (problems.length === 0) return { name: "worktrees", level: "ok", detail: "no orphaned worktrees" }
  return {
    name: "worktrees",
    level: "warn",
    detail: `${problems.length} orphan${problems.length === 1 ? "" : "s"}: ${problems.join("; ")}`,
  }
}

async function isInterruptedLaunch(sentinel: string): Promise<boolean> {
  try {
    return (JSON.parse(await readFile(sentinel, "utf8")) as { reason?: unknown }).reason === "launch_interrupted"
  } catch {
    return false
  }
}

export async function checkAbandonedRuns(reflectionDir: string): Promise<DoctorCheck> {
  const runsDir = join(reflectionDir, "runs")
  let entries
  try {
    entries = await readdir(runsDir, { withFileTypes: true })
  } catch {
    return { name: "abandoned-runs", level: "ok", detail: "no abandoned runs" }
  }
  const abandoned: string[] = []
  for (const entry of entries) {
    const sentinel = join(runsDir, entry.name, "abandoned.json")
    if (entry.isDirectory() && existsSync(sentinel) && !(await isInterruptedLaunch(sentinel)))
      abandoned.push(join(runsDir, entry.name))
  }
  abandoned.sort()
  if (abandoned.length === 0) return { name: "abandoned-runs", level: "ok", detail: "no abandoned runs" }
  return {
    name: "abandoned-runs",
    level: "warn",
    detail: `${abandoned.length} run${abandoned.length === 1 ? "" : "s"} need manual disposal: ${abandoned.join("; ")}`,
  }
}

export async function checkReflectionHealth(
  reflectionDir: string,
  options: { readonly now?: number } = {},
): Promise<DoctorCheck> {
  const health = await readReflectionHealth(join(reflectionDir, "completions"), {
    now: options.now ?? Date.now(),
  })
  const lastSuccess = health.lastSuccessAt ?? "never"
  if (health.streak === 0 && health.pendingCount === 0) {
    return {
      name: "reflection-health",
      level: "ok",
      detail: `streak 0; pending 0; last success ${lastSuccess}`,
    }
  }
  const failure = health.lastFailure
  const hint = reflectionRemediation(
    failure?.reason,
    failure?.detail,
    await locateReflectionChildLog(reflectionDir, failure?.runId),
  )
  const paused = await describeReflectionPark(reflectionDir)
  return {
    name: "reflection-health",
    level: health.streak >= 3 || paused !== "" ? "warn" : "ok",
    detail: `streak ${health.streak}; fingerprint ${health.fingerprint || "none"}; pending ${health.pendingCount}; last success ${lastSuccess}; ${hint}${paused}`,
  }
}

async function describeReflectionPark(reflectionDir: string): Promise<string> {
  try {
    const park = await readReflectionParkFile(reflectionDir)
    if (park.parkedAt === undefined) return ""
    return `; automatic reflection paused since ${park.parkedAt} (next probe ${reflectionParkNextProbeAt(park) ?? "unknown"}; run /reflect to retry now)`
  } catch (error) {
    return `; park state unreadable: ${error instanceof Error ? error.message : String(error)}`
  }
}

export function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

