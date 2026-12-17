// senpi omo-senpi `components/memory/memory-rpc-snapshot-state.ts`(`buildMemorySnapshot`, `createMemoryRpcGitRepo`)와
// `memory-rpc-journal-state.ts`(oh-my-openagent 7a8ffcb2d6)에서 memory 쓰기 알림이 읽는 값만 이식했다. 각 값을 읽는 규칙은 원문과 같다.
// 바꾼 점: omo는 같은 빌더로 데스크톱 앱용 RPC 스냅샷(`omo.memory.status`)도 만든다. 이 플러그인에는 그 RPC와 desktop sync가 없다
// (오너 결정 Q1·Q2). 그래서 알림이 쓰지 않는 필드(head, dirty 경로 수, token 추정, reflection health, 실행 중인 run, sync)는 읽지 않는다.
import { join } from "node:path"
import type { MemoryIdentityContext } from "./context"
import { readFile, readdir } from "./core/fs/resilient"
import { createNodeGitExec } from "./core/git/exec"
import { GitMemoryRepo } from "./core/git/repo"
import type { GitTreeSizedEntry } from "./core/git/repo-types"

const GIT_QUERY_TIMEOUT_MS = 30_000

/** 알림이 읽는 스냅샷 필드이다. omo `MemoryRpcSnapshot`의 같은 이름 필드와 같은 뜻이다. 읽지 못한 필드는 없다. */
export interface MemorySnapshot {
  readonly repo: {
    readonly totalBytes?: number
    readonly systemBytes?: number
    readonly fileCount?: number
    readonly entriesToday?: number
    readonly previousEntryAtISO?: string
  }
  readonly reflection: {
    readonly backlogSteps: number
    readonly lastConsolidationAtISO?: string
  }
}

export interface MemorySnapshotRepo {
  head(): Promise<string | null>
  lsTreeSized(revision?: string): Promise<readonly GitTreeSizedEntry[]>
  countCommitsSince(sinceISO: string): Promise<number>
  recentCommits(limit: number): Promise<readonly { readonly committedAt: string }[]>
}

/** 읽기마다 따로 실패를 삼킨다. git이나 파일 하나가 실패하면 그 필드만 빠진다. */
export async function buildMemorySnapshot(
  context: MemoryIdentityContext,
  sessionId: string,
  repo: MemorySnapshotRepo = createMemorySnapshotRepo(context.identityPaths.repo),
): Promise<MemorySnapshot> {
  const [size, entriesToday, previousEntryAtISO, backlogSteps, lastConsolidationAtISO] = await Promise.all([
    readTreeSize(repo),
    countEntriesToday(repo),
    readPreviousEntryAt(repo),
    readBacklogSteps(context, sessionId),
    readLastConsolidationAt(context),
  ])
  return {
    repo: {
      ...size,
      ...(entriesToday === undefined ? {} : { entriesToday }),
      ...(previousEntryAtISO === undefined ? {} : { previousEntryAtISO }),
    },
    reflection: {
      backlogSteps,
      ...(lastConsolidationAtISO === undefined ? {} : { lastConsolidationAtISO }),
    },
  }
}

async function readTreeSize(repo: MemorySnapshotRepo): Promise<Pick<MemorySnapshot["repo"], "totalBytes" | "systemBytes" | "fileCount">> {
  try {
    const head = await repo.head()
    if (head === null) return {}
    const entries = await repo.lsTreeSized(head)
    let totalBytes = 0
    let systemBytes = 0
    for (const entry of entries) {
      totalBytes += entry.bytes
      if (entry.path.startsWith("system/")) systemBytes += entry.bytes
    }
    return { totalBytes, systemBytes, fileCount: entries.length }
  } catch {
    return {}
  }
}

/** 로컬 자정 뒤의 커밋 수이다. "today"는 UTC가 아니라 사용자의 하루이다. */
async function countEntriesToday(repo: MemorySnapshotRepo): Promise<number | undefined> {
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  try {
    const count = await repo.countCommitsSince(midnight.toISOString())
    return Number.isFinite(count) && count >= 0 ? Math.floor(count) : undefined
  } catch {
    return undefined
  }
}

async function readPreviousEntryAt(repo: MemorySnapshotRepo): Promise<string | undefined> {
  try {
    const committedAt = (await repo.recentCommits(2))[1]?.committedAt
    return typeof committedAt === "string" && committedAt.length > 0 ? committedAt : undefined
  } catch {
    return undefined
  }
}

/** omo `readDurableJournalState`의 `steps_since_last_successful_reflection`이다. 파일이 없거나 깨졌으면 0이다. */
async function readBacklogSteps(context: MemoryIdentityContext, sessionId: string): Promise<number> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(context.identityPaths.transcripts, sessionId, "state.json"), "utf8"))
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return 0
    const value = (raw as Record<string, unknown>).steps_since_last_successful_reflection
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
  } catch {
    return 0
  }
}

/** 가장 새 `merged` reflection 완료이다. 커밋된 memory를 바꾼 결과는 이것뿐이다. */
async function readLastConsolidationAt(context: MemoryIdentityContext): Promise<string | undefined> {
  const dir = join(context.identityPaths.reflection, "completions")
  let names: string[]
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".json"))
  } catch {
    return undefined
  }
  const finishedAts = await Promise.all(names.map((name) => mergedFinishedAt(join(dir, name))))
  let newest: string | undefined
  for (const finishedAt of finishedAts) {
    if (finishedAt === undefined) continue
    if (newest === undefined || Date.parse(finishedAt) > Date.parse(newest)) newest = finishedAt
  }
  return newest
}

async function mergedFinishedAt(path: string): Promise<string | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"))
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    if (record.outcome !== "merged" || typeof record.finishedAt !== "string") return undefined
    return Number.isFinite(Date.parse(record.finishedAt)) ? record.finishedAt : undefined
  } catch {
    return undefined
  }
}

export function createMemorySnapshotRepo(repoPath: string): MemorySnapshotRepo {
  const repo = new GitMemoryRepo({ dir: repoPath, agentId: "omo-memory-rpc" })
  return {
    head: () => repo.head(),
    lsTreeSized: (revision) => repo.lsTreeSized(revision),
    countCommitsSince: (sinceISO) => countCommitsSince(repoPath, sinceISO),
    recentCommits: (limit) => repo.log({ limit }),
  }
}

/** `git rev-list --count --since=<iso> HEAD`이다. GitMemoryRepo에는 rev-list가 없어서 같은 exec로 직접 부른다. */
async function countCommitsSince(repoPath: string, sinceISO: string): Promise<number> {
  const result = await createNodeGitExec().run(["rev-list", "--count", `--since=${sinceISO}`, "HEAD"], {
    cwd: repoPath,
    timeoutMs: GIT_QUERY_TIMEOUT_MS,
  })
  if (result.code !== 0) throw new Error(`git rev-list failed: ${result.stderr.trim()}`)
  const count = Number.parseInt(result.stdout.trim(), 10)
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("git rev-list returned no count")
  return count
}
