// senpi omo-senpi `components/memory/tools.ts`의 write notice 수집(`MemoryWriteNotice`, `writeNoticeFor`, `gatherMemoryWriteNotice`,
// `parseNumstat`)(oh-my-openagent 7a8ffcb2d6)을 이식했다. 필드, 3초 상한, 필드마다 따로 실패를 삼키는 규칙은 원문과 같다.
// 바꾼 점: senpi는 결과를 도구 결과의 `details.writeNotice`에 넣고 렌더러가 그린다. opencode 도구 행은 플러그인이 그릴 수 없으므로
// 이 결과로 만든 spec을 TUI toast로 보낸다(`tool.ts`).
import type { MemoryIdentityContext } from "./context"
import { createNodeGitExec } from "./core/git/exec"
import type { MemoryToolCommit } from "./core/tools/memory"
import { buildMemorySnapshot, type MemorySnapshot } from "./memory-snapshot"

/** 커밋이 바꾼 경로 하나와 `git show --numstat`이 보고한 줄 수이다. */
export interface MemoryWriteAffectedFile {
  readonly path: string
  readonly insertions: number
  readonly deletions: number
}

/**
 * 알림에 쓰는 커밋 뒤의 원래 사실이다. 숫자와 식별자만 있고 문장과 톤은 없다. 모든 표현은 spec이 정한다. 모으기는 최선 노력이므로
 * 필드는 모두 없을 수 있다.
 */
export interface MemoryWriteNotice {
  readonly sha: string
  readonly subject: string
  readonly identity: string
  readonly affected: readonly MemoryWriteAffectedFile[]
  readonly size?: {
    readonly systemBytes: number
    readonly totalBytes: number
    readonly fileCount: number
  }
  readonly timeline: {
    readonly entriesToday?: number
    readonly previousEntryAtISO?: string
    readonly lastConsolidationAtISO?: string
    readonly unreflectedSteps?: number
  }
}

/** 전체 모으기 상한이다. 알림은 장식이므로 git보다 훨씬 먼저 결과에 자리를 내준다. */
const WRITE_NOTICE_BUDGET_MS = 3_000
const NUMSTAT_TIMEOUT_MS = 10_000

export interface MemoryWriteNoticeDeps {
  /** 바인딩된 세션 id이다. 없으면 journal에서 읽는 unreflected step 수가 없다. */
  readonly sessionId?: string
  /** 스냅샷 seam이다. 실제 실행은 `buildMemorySnapshot` 하나를 써서 숫자가 어긋나지 않는다. */
  readonly buildSnapshot?: (context: MemoryIdentityContext, sessionId: string) => Promise<MemorySnapshot>
  /** 테스트만 넘긴다. 기본값은 3초이다. */
  readonly budgetMs?: number
}

/**
 * 상한 안에서 모은다. git이나 파일 읽기가 멈추면 `undefined`를 돌려주고, 부르는 쪽은 숫자 줄 없는 notice를 보낸다.
 * 모으기 전체도 한 번 더 감싸서 도구 결과를 실패시키지 않는다.
 */
export async function writeNoticeFor(
  context: MemoryIdentityContext,
  commit: MemoryToolCommit,
  deps: MemoryWriteNoticeDeps = {},
): Promise<MemoryWriteNotice | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      gatherMemoryWriteNotice(context, commit, deps),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), deps.budgetMs ?? WRITE_NOTICE_BUDGET_MS)
      }),
    ])
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 알림 뒤의 커밋 사실을 모은다. 출처마다 따로 읽고 각 읽기가 자기 실패를 삼킨다. git, reflection 디렉터리, journal 상태 하나가
 * 깨지면 그 필드만 빠진다.
 */
export async function gatherMemoryWriteNotice(
  context: MemoryIdentityContext,
  commit: MemoryToolCommit,
  deps: MemoryWriteNoticeDeps = {},
): Promise<MemoryWriteNotice> {
  const [affected, snapshot] = await Promise.all([
    readAffectedFiles(context.identityPaths.repo, commit.sha),
    readSnapshot(context, deps),
  ])
  const repo = snapshot?.repo
  const size =
    repo === undefined || repo.systemBytes === undefined || repo.totalBytes === undefined || repo.fileCount === undefined
      ? undefined
      : { systemBytes: repo.systemBytes, totalBytes: repo.totalBytes, fileCount: repo.fileCount }
  const unreflectedSteps = snapshot?.reflection.backlogSteps
  return {
    sha: commit.sha,
    subject: commit.subject,
    identity: context.identity,
    affected,
    ...(size === undefined ? {} : { size }),
    timeline: {
      ...(repo?.entriesToday === undefined ? {} : { entriesToday: repo.entriesToday }),
      ...(repo?.previousEntryAtISO === undefined ? {} : { previousEntryAtISO: repo.previousEntryAtISO }),
      ...(snapshot?.reflection.lastConsolidationAtISO === undefined
        ? {}
        : { lastConsolidationAtISO: snapshot.reflection.lastConsolidationAtISO }),
      ...(unreflectedSteps === undefined || unreflectedSteps <= 0 ? {} : { unreflectedSteps }),
    },
  }
}

async function readSnapshot(context: MemoryIdentityContext, deps: MemoryWriteNoticeDeps): Promise<MemorySnapshot | undefined> {
  const sessionId = deps.sessionId
  if (sessionId === undefined || sessionId.length === 0) return undefined
  try {
    return await (deps.buildSnapshot ?? buildMemorySnapshot)(context, sessionId)
  } catch {
    return undefined
  }
}

/**
 * `git show --numstat -z <sha>`의 경로별 줄 수이다. memory 경로에 git이 따옴표로 감쌀 문자가 있을 수 있어서 NUL 구분 형식을 쓴다.
 * 바이너리 파일은 "-"를 보고하고, 빠지지 않고 0으로 보고한다.
 */
async function readAffectedFiles(repoPath: string, sha: string): Promise<readonly MemoryWriteAffectedFile[]> {
  try {
    const result = await createNodeGitExec().run(["show", "--numstat", "-z", "--format=", sha], {
      cwd: repoPath,
      timeoutMs: NUMSTAT_TIMEOUT_MS,
    })
    if (result.code !== 0) return []
    return parseNumstat(result.stdout)
  } catch {
    return []
  }
}

/**
 * `--numstat -z`는 파일마다 `<ins>\t<del>\t<path>\0`을 낸다. 이름 바꾸기는 `<ins>\t<del>\t\0<old>\0<new>\0`이고, notice는 새 경로를
 * 보고한다.
 */
export function parseNumstat(stdout: string): readonly MemoryWriteAffectedFile[] {
  const fields = stdout.split("\0")
  const affected: MemoryWriteAffectedFile[] = []
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]
    if (field === undefined || field.trim().length === 0) continue
    const parts = field.split("\t")
    if (parts.length < 3) continue
    const insertions = countOf(parts[0])
    const deletions = countOf(parts[1])
    let path = parts[2] ?? ""
    if (path.length === 0) {
      path = fields[index + 2] ?? fields[index + 1] ?? ""
      index += 2
    }
    if (path.length === 0) continue
    affected.push({ path, insertions, deletions })
  }
  return affected
}

function countOf(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "", 10)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
}
