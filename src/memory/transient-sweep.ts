// omo 원본 omo-senpi `components/memory/transient-sweep.ts`(oh-my-openagent ceec5ecc4b, omo #7765)를 그대로 옮겼다.
//
// 두 영역, 한 기준(`repo/`)이다.
// - `<memory>/transient-runs/<token>`: 주인이 정리 전에 죽었거나, `repo/`가 생겨서 실행 끝이 남긴 실행 루트이다.
//   TRANSIENT_RUN_MAX_AGE_MS보다 오래되고 주인 pid가 없으면 정리한다. memory를 가진 identity는 지우지 않고 durable 루트로 옮긴다.
// - `<memory>/agents/<id>`: `repo/` 없이 runtime 파일만 있는 identity이다. TRANSIENT_IDENTITY_MAX_AGE_MS보다 오래되면 지운다.
// `repo/`를 가진 identity는 두 영역 모두에서 제외되므로 sweep은 실제 memory를 지울 수 없다. sweep은 아무것도 만들지 않는다.
import { dirname, join } from "node:path"
import { existsSync, mkdir, readdir, rename } from "./core/fs/resilient"
import { AGENTS_DIRNAME } from "./core/identity/layout"
import { probeTreeActivity } from "./transient-age.ts"
import { TRANSIENT_DIRNAME, isDurableIdentityRoot, readRunTokenPid, removeMemoryTree, type TransientWarn } from "./transient-identity.ts"
import { clearStrandedReport, pruneStrandedReports, reportStrandedOnce, strandedReportPath } from "./transient-stranded.ts"

export const TRANSIENT_RUN_MAX_AGE_MS = 24 * 60 * 60 * 1000
export const TRANSIENT_IDENTITY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export interface TransientSweepResult {
  readonly removedRuns: number
  readonly removedIdentities: number
  readonly promoted: number
  readonly stranded: number
  readonly kept: number
}

export interface TransientSweepInput {
  readonly memoryRoot: string
  readonly now?: () => number
  readonly maxRunAgeMs?: number
  readonly maxIdentityAgeMs?: number
  readonly isProcessAlive?: (pid: number) => boolean
  readonly warn?: TransientWarn
}

type Totals = {
  removedRuns: number
  removedIdentities: number
  promoted: number
  stranded: number
  kept: number
}

export async function sweepTransientMemoryRuns(input: TransientSweepInput): Promise<TransientSweepResult> {
  const totals: Totals = { removedRuns: 0, removedIdentities: 0, promoted: 0, stranded: 0, kept: 0 }
  const now = input.now ?? Date.now
  const isProcessAlive = input.isProcessAlive ?? defaultIsProcessAlive
  await sweepRunRoots(input, totals, now, isProcessAlive)
  await sweepStrayIdentities(input, totals, now)
  return totals
}

async function sweepRunRoots(
  input: TransientSweepInput,
  totals: Totals,
  now: () => number,
  isProcessAlive: (pid: number) => boolean,
): Promise<void> {
  const area = join(input.memoryRoot, TRANSIENT_DIRNAME)
  const maxAgeMs = input.maxRunAgeMs ?? TRANSIENT_RUN_MAX_AGE_MS
  for (const token of await listDirNames(area)) {
    const runRoot = join(area, token)
    const pid = readRunTokenPid(token)
    if (pid !== undefined && isProcessAlive(pid)) {
      totals.kept += 1
      continue
    }
    if ((await probeTreeActivity(runRoot, now() - maxAgeMs)) !== "idle") {
      totals.kept += 1
      continue
    }
    if (await rescueRunMemory(input, totals, runRoot)) {
      totals.kept += 1
      continue
    }
    if (await removeMemoryTree(runRoot, input.warn)) totals.removedRuns += 1
    else totals.kept += 1
  }
  await pruneStrandedReports(area, input.warn)
}

/** 버려진 실행 안에서 memory를 가진 identity를 모두 옮긴다. 하나라도 옮기지 못하면 true이다. */
async function rescueRunMemory(input: TransientSweepInput, totals: Totals, runRoot: string): Promise<boolean> {
  const identitiesRoot = join(runRoot, AGENTS_DIRNAME)
  let stranded = false
  for (const identity of await listDirNames(identitiesRoot)) {
    const from = join(identitiesRoot, identity)
    if (!isDurableIdentityRoot(from)) continue
    const promotion = await promoteIdentityRoot({
      from,
      to: join(input.memoryRoot, AGENTS_DIRNAME, identity),
      record: strandedReportPath(runRoot, identity),
      ...(input.warn === undefined ? {} : { warn: input.warn }),
    })
    if (promotion === "promoted") totals.promoted += 1
    else {
      totals.stranded += 1
      stranded = true
    }
  }
  return stranded
}

/**
 * memory를 가진 transient identity를 durable agents 루트로 옮긴다. 대상이 이미 있으면 합치거나 덮어쓰지 않는다. transient 트리는
 * 디스크에 남고(`repo/`가 있어서 지워지지 않음) 한 번 경고한다.
 */
async function promoteIdentityRoot(input: {
  readonly from: string
  readonly to: string
  readonly record: string
  readonly warn?: TransientWarn
}): Promise<"promoted" | "stranded"> {
  if (existsSync(input.to)) {
    await reportStrandedOnce(input)
    return "stranded"
  }
  try {
    await mkdir(dirname(input.to), { recursive: true })
    await rename(input.from, input.to)
    await clearStrandedReport(input.record, input.warn)
    return "promoted"
  } catch (error) {
    input.warn?.("omo-senpi memory transient run promotion failed", {
      from: input.from,
      to: input.to,
      error: error instanceof Error ? error.message : String(error),
    })
    return "stranded"
  }
}

async function sweepStrayIdentities(input: TransientSweepInput, totals: Totals, now: () => number): Promise<void> {
  const agentsRoot = join(input.memoryRoot, AGENTS_DIRNAME)
  const maxAgeMs = input.maxIdentityAgeMs ?? TRANSIENT_IDENTITY_MAX_AGE_MS
  for (const identity of await listDirNames(agentsRoot)) {
    const root = join(agentsRoot, identity)
    if (isDurableIdentityRoot(root)) {
      totals.kept += 1
      continue
    }
    if ((await probeTreeActivity(root, now() - maxAgeMs)) !== "idle") {
      totals.kept += 1
      continue
    }
    if (await removeMemoryTree(root, input.warn)) totals.removedIdentities += 1
    else totals.kept += 1
  }
}

async function listDirNames(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name)
  } catch {
    return []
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
