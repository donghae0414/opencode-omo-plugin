// omo 원본 omo-senpi `components/memory/project-memory-nudge.ts`(oh-my-openagent 12aa4f6e90)를 옮겼다. 손댄 파일에서 프로젝트
// identity를 찾고(project-scope resolver), 그 노트의 읽기를 허가하고(project-memory-grants), 도구 결과에 nudge를 붙이고, recall에
// 프로젝트 corpus를 준다. 판정, 상한, 문구는 원문 그대로이다.
// 바꾼 점:
// - senpi `tool_result` 대신 opencode `tool.hook("execute.after")`의 완료된 결과이다(`after`). 세션 cwd는 플러그인 인스턴스 디렉터리
//   (`ctx.location.directory`)이다(오너 결정 Q1).
// - Code Mode 안쪽 호출(`codemode: true`)도 손댐이다(resolver, grant, touched, recall 입력). 안쪽 결과는 스크립트가 받고 모델은 보지
//   못한다. 그래서 nudge는 바깥 결과에만 붙인다. 안쪽 호출에서 생긴 nudge는 그 호출을 담은 바깥 `execute` 결과에 붙인다(오너 결정
//   Q2, d50). `full_codemode`에서는 read/edit/write가 execute 안쪽에서만 불리기 때문이다. opencode 훅 입력에는 안쪽 호출의
//   부모 호출 id가 없다(안쪽 호출은 자기 id와 바깥 `execute`의 `messageID`를 가진다, opencode `core/src/tool.ts`의 `hookEvent`).
//   그래서 안쪽 손댐을 메시지와 경로로 모으고, 바깥 `execute`의 완료된 결과가 가진 안쪽 호출 목록(`metadata.toolCalls`, opencode
//   `core/src/codemode/tool.ts`)에 그 경로가 있을 때만 그 결과에 붙인다. 같은 메시지의 병렬 `execute`는 각자 자기 안쪽 손댐만 받는다.
//   스크립트가 실패한 `execute`도 완료된 결과(`error: true`)이므로 거기에 붙는다. 도구 오류로 끝나거나 중단된 `execute`(중단되면
//   `execute.after`가 오지 않는다, QA E64 실측)의 몫은 다른 결과에 붙이지 않고, 그 세션에 다른 메시지의 결과가 오면 버린다.
//   nudge를 예약하지 않았으므로 그 프로젝트의 다음 손댐이 nudge를 낸다. 바깥 read/edit/write 결과는 자기가 손댄 프로젝트의 nudge만 받는다.
//   `metadata.toolCalls`에서 찾지 못하는 안쪽 손댐도 같다: 그 결과에는 nudge가 없고 그 프로젝트의 다음 손댐이 nudge를 받는다. 배경으로
//   옮겨진 `execute`(`background: true`나 timeout 초과)의 결과는 `toolCalls: []`와 `metadata.jobID`이다(opencode
//   `core/src/codemode/job.ts`). 한 스크립트의 행이 입력 예산을 넘으면 그 뒤 행의 긴 경로는 미리보기로 잘려서(`capInput`) 원래 경로와
//   맞지 않는다.
// - nudge는 결과 `content`의 별도 text 블록이다. opencode에는 모델 전용(`audience: "model"`) 블록이 없어서 TUI에도 보인다(오너 결정 Q3).
// - senpi `session_compact`(accepted) 대신 opencode `session.compaction.ended`(`compacted`), `session_shutdown` 대신 세션 삭제와
//   서버 중지(`forget`)이다.
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

import type { ComponentLogger } from "./component-logger"
import type { MemoryIdentityContext, MemoryProjectScope } from "./context"
import { GitMemoryRepo } from "./core/git/repo"
import { createProjectIdentityResolver, type ProjectIdentity, type ProjectIdentityResolver, type ProjectScopeFs } from "./core/identity/project-scope"
import { parseProjectMemoryPath } from "./core/recall/project-corpus"
import type { RecallCorpusCache, RecallDocument } from "./core/recall/provider"
import { redactSecretLikeMaterial } from "./core/sync/redact"
import { grantProjectMemoryRead, revokeProjectMemoryReads } from "./project-memory-grants.ts"
import type { ProjectRecallCorpus } from "./project-recall-seats"

export const PROJECT_MEMORY_NUDGE_MAX_NOTES = 30
export const PROJECT_MEMORY_RECALL_MAX_PROJECTS = 3

const TOUCH_TOOL_NAMES = new Set(["read", "edit", "write"])
const PATH_ARGUMENT_NAMES = ["path", "file_path", "filePath"] as const

export interface ProjectMemorySwitches {
  readonly nudge: boolean
  readonly recall: boolean
}

type Content = string | ReadonlyArray<{ readonly type: string; readonly text?: string }>

/** opencode `execute.after` 훅 입력 중 이 모듈이 읽는 필드이다(`packages/plugin/src/promise/tool.ts`). */
export type ProjectMemoryToolEvent = {
  readonly tool: string
  readonly codemode: boolean
  readonly sessionID: string
  readonly messageID: string
  readonly input: unknown
} & (
  | { readonly status: "completed"; result: { content?: Content; readonly metadata?: { readonly [key: string]: unknown } } }
  | { readonly status: "error" }
)

export interface ProjectMemoryNudgeOptions {
  readonly resolveContext: (sessionId: string) => MemoryIdentityContext | undefined
  /** Read once per session: the tool-result path never reloads configuration. */
  readonly switches: () => ProjectMemorySwitches
  /** 세션 cwd이다. 플러그인 인스턴스 디렉터리이다(오너 결정 Q1). */
  readonly cwd: string
  readonly corpusCache: RecallCorpusCache
  readonly logger?: Pick<ComponentLogger, "warn">
  readonly fs?: ProjectScopeFs
}

interface SessionScope {
  readonly key: string
  readonly resolver: ProjectIdentityResolver
  readonly nudged: Map<string, symbol>
  readonly touched: ProjectIdentity[]
  readonly touchedPaths: Map<string, string>
  /** Code Mode 안쪽 호출이 손댄 프로젝트이다. 메시지 id → 안쪽 호출의 경로 인자 → 프로젝트. 그 호출을 담은 바깥 execute 결과에 붙인다. */
  readonly deferred: Map<string, Map<string, ProjectIdentity>>
  corpora?: { readonly key: string; readonly list: readonly ProjectRecallCorpus[] }
}

export interface ProjectMemoryScope {
  /** `execute.after`의 결과이다. 바깥 호출이면 nudge 블록을 결과 `content`에 붙인다. */
  after(event: ProjectMemoryToolEvent): Promise<void>
  /** 성공한 압축 뒤이다. nudge 기록만 지운다(omo `session_compact`). */
  compacted(sessionId: string): void
  /** 세션 삭제와 서버 중지이다(omo `session_shutdown`). `context`는 세션을 놓기 전의 문맥이다. */
  forget(sessionId: string, context: MemoryIdentityContext | undefined): void
  touchedMostRecentFirst(sessionId: string): readonly ProjectIdentity[]
  recallCorpora(sessionId: string): Promise<readonly ProjectRecallCorpus[]>
  sourceFor(sessionId: string, path: string): string | undefined
}

export function createProjectMemoryScope(options: ProjectMemoryNudgeOptions): ProjectMemoryScope {
  const sessions = new Map<string, SessionScope>()
  const switchesBySession = new Map<string, ProjectMemorySwitches>()

  function switchesFor(sessionId: string): ProjectMemorySwitches {
    let switches = switchesBySession.get(sessionId)
    if (switches === undefined) {
      switches = options.switches()
      switchesBySession.set(sessionId, switches)
    }
    return switches
  }

  function scopeFor(sessionId: string, cwd: string, context: MemoryIdentityContext, bound: MemoryProjectScope): SessionScope {
    const key = [cwd, context.identity, bound.memoryRoot, bound.autoIdentity].join("\0")
    const existing = sessions.get(sessionId)
    if (existing?.key === key) return existing
    const created: SessionScope = {
      key,
      resolver: createProjectIdentityResolver({
        sessionCwd: cwd,
        boundId: context.identity,
        memoryRoot: bound.memoryRoot,
        autoIdentity: bound.autoIdentity,
        ...(options.fs === undefined ? {} : { fs: options.fs }),
      }),
      nudged: new Map(),
      touched: [],
      touchedPaths: new Map(),
      deferred: new Map(),
    }
    sessions.set(sessionId, created)
    return created
  }

  async function corpusOf(project: ProjectIdentity) {
    const dir = project.identity.paths.repo
    return await options.corpusCache.load(new GitMemoryRepo({ dir, agentId: project.identity.id }))
  }

  async function notesOf(project: ProjectIdentity): Promise<readonly RecallDocument[]> {
    return (await corpusOf(project)).documents
  }

  // Rank the original cached arrays: persistence seeds and observes terms on these exact documents.
  async function recallCorpora(sessionId: string): Promise<readonly ProjectRecallCorpus[]> {
    const scope = sessions.get(sessionId)
    if (scope === undefined || !switchesFor(sessionId).recall) return []
    const projects = scope.touched.slice(0, PROJECT_MEMORY_RECALL_MAX_PROJECTS)
    const list = await Promise.all(
      projects.map(async (project) => {
        const corpus = await corpusOf(project)
        const touchedPath = scope.touchedPaths.get(project.identity.id)
        return {
          identityId: project.identity.id,
          revision: corpus.revision,
          documents: corpus.documents,
          ...(touchedPath === undefined ? {} : { touchedPath }),
        }
      }),
    )
    const key = projects
      .map((project, index) => `${project.identity.id}@${list[index]?.revision}:${list[index]?.touchedPath ?? ""}`)
      .join("\0")
    if (scope.corpora?.key !== key)
      scope.corpora = { key, list: list.map(({ revision: _revision, ...corpus }) => corpus) }
    return scope.corpora.list
  }

  function sourceFor(sessionId: string, path: string): string | undefined {
    const parsed = parseProjectMemoryPath(path)
    if (parsed === undefined) return undefined
    const project = sessions.get(sessionId)?.touched.find((entry) => entry.identity.id === parsed.identityId)
    return project === undefined ? undefined : join(project.identity.paths.repo, parsed.path)
  }

  // omo `onToolResult`의 nudge 부분이다. 프로젝트마다 한 번이고, I/O 전에 예약한다.
  async function nudgeText(scope: SessionScope, project: ProjectIdentity, live: () => boolean): Promise<string | undefined> {
    const projectId = project.identity.id
    const nudged = scope.nudged
    if (nudged.has(projectId)) return undefined
    // Reserve before I/O; the token distinguishes this read from one started after compaction.
    const reservation = Symbol()
    nudged.set(projectId, reservation)
    let notes: readonly RecallDocument[]
    try {
      notes = await notesOf(project)
    } catch (error) {
      if (nudged.get(projectId) === reservation) nudged.delete(projectId)
      // Advice only: a project repo that cannot be read leaves the tool result untouched and is retried on the next touch.
      options.logger?.warn("project memory nudge skipped", {
        project: project.projectDir,
        error: error instanceof Error ? error.message : String(error),
      })
      return undefined
    }
    if (!live() || nudged.get(projectId) !== reservation || notes.length === 0) return undefined
    return formatProjectMemoryNudge(project, notes)
  }

  // Every await below is asynchronous filesystem or git work: the tool-result path never blocks.
  async function after(event: ProjectMemoryToolEvent): Promise<void> {
    const current = sessions.get(event.sessionID)
    // 다른 메시지의 몫은 그 메시지의 execute가 도구 오류로 끝나서 남은 것이다. 관계없는 결과에 붙이지 않고 버린다.
    if (current !== undefined) for (const messageID of current.deferred.keys()) if (messageID !== event.messageID) current.deferred.delete(messageID)
    if (event.status !== "completed") return
    if (!event.codemode && event.tool.trim().toLowerCase() === "execute") return await attachDeferred(event)
    const touchedPath = touchedPathOf(event.tool, event.input)
    if (touchedPath === undefined) return
    const sessionId = event.sessionID
    const context = options.resolveContext(sessionId)
    // 플러그인의 바인딩은 늘 `projectScope`를 넣는다(`sessions.ts`). 그래서 없는 문맥은 바인딩되지 않은 세션이다.
    if (context?.projectScope === undefined) return
    const switches = switchesFor(sessionId)
    if (!switches.nudge && !switches.recall) {
      revokeProjectMemoryReads(context)
      return
    }

    const cwd = options.cwd
    const scope = scopeFor(sessionId, cwd, context, context.projectScope)
    const live = () => sessions.get(sessionId) === scope
    const resolver = scope.resolver
    const found = await resolver.forPath(touchedPath)
    const project = found === undefined || found.identity.id === context.identity ? undefined : found
    if (project !== undefined) {
      const projectId = project.identity.id
      await grantProjectMemoryRead(context, project.identity.paths.repo, { realPath: resolver.realPath, stillLive: live })
      if (!live()) return
      const touched = scope.touched
      const index = touched.findIndex((entry) => entry.identity.id === projectId)
      if (index >= 0) touched.splice(index, 1)
      touched.unshift(project)
      const within = await projectRelativePath(resolver, project.projectDir, resolve(cwd, touchedPath))
      if (within !== undefined) scope.touchedPaths.set(projectId, within)
    }

    if (!switches.nudge) return
    if (project === undefined) return
    if (event.codemode) {
      if (scope.nudged.has(project.identity.id)) return
      const bucket = scope.deferred.get(event.messageID) ?? new Map<string, ProjectIdentity>()
      bucket.set(touchedPath, project)
      scope.deferred.set(event.messageID, bucket)
      return
    }
    await appendNudges(event, scope, [project], live)
  }

  // 바깥 `execute` 결과이다. 이 execute의 안쪽 호출(`metadata.toolCalls`)이 손댄 프로젝트의 nudge를 이 결과에 붙인다. 모델이 보는 바깥 결과이다.
  async function attachDeferred(event: Extract<ProjectMemoryToolEvent, { readonly status: "completed" }>): Promise<void> {
    const scope = sessions.get(event.sessionID)
    const bucket = scope?.deferred.get(event.messageID)
    if (scope === undefined || bucket === undefined || !switchesFor(event.sessionID).nudge) return
    const pending = new Map<string, ProjectIdentity>()
    for (const path of innerTouchedPaths(event.result.metadata)) {
      const project = bucket.get(path)
      if (project === undefined) continue
      bucket.delete(path)
      pending.set(project.identity.id, project)
    }
    if (bucket.size === 0) scope.deferred.delete(event.messageID)
    await appendNudges(event, scope, [...pending.values()], () => sessions.get(event.sessionID) === scope)
  }

  async function appendNudges(
    event: Extract<ProjectMemoryToolEvent, { readonly status: "completed" }>,
    scope: SessionScope,
    pending: readonly ProjectIdentity[],
    live: () => boolean,
  ): Promise<void> {
    const texts: string[] = []
    for (const entry of pending) {
      const text = await nudgeText(scope, entry, live)
      if (text !== undefined) texts.push(text)
    }
    if (texts.length === 0 || !live()) return
    const content = event.result.content
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : (content ?? [])
    event.result.content = [...blocks, ...texts.map((text) => ({ type: "text", text }))]
  }

  return {
    after,
    compacted(sessionId) {
      sessions.get(sessionId)?.nudged.clear()
    },
    forget(sessionId, context) {
      sessions.delete(sessionId)
      switchesBySession.delete(sessionId)
      if (context !== undefined) revokeProjectMemoryReads(context)
    },
    touchedMostRecentFirst: (sessionId) => sessions.get(sessionId)?.touched ?? [],
    recallCorpora,
    sourceFor,
  }
}

export function formatProjectMemoryNudge(project: ProjectIdentity, notes: readonly RecallDocument[]): string {
  const shown = notes.slice(0, PROJECT_MEMORY_NUDGE_MAX_NOTES)
  const lines = [
    "",
    `[Project memory: ${project.projectDir}]`,
    "This project keeps its own memory from earlier sessions. Consult it actively: read any note below that bears on the work before relying on assumptions.",
    `Notes live under ${project.identity.paths.repo}; open one with the read tool at that directory plus the path shown.`,
    ...shown.map((note) => `- ${note.path}: ${redactSecretLikeMaterial(note.description)}`),
    ...(notes.length > shown.length ? [`- +${notes.length - shown.length} more`] : []),
  ]
  return lines.join("\n")
}

// The touched file named from its project's root, so a note about that file can match it. A path
// mapped onto a main checkout (git mode) does not sit under it lexically and keeps no relative form.
async function projectRelativePath(
  resolver: ProjectIdentityResolver,
  projectDir: string,
  filePath: string,
): Promise<string | undefined> {
  const realDir = await resolver.realPath(dirname(filePath))
  // A file whose directory vanished after the tool ran has no position to rank by.
  if (realDir === undefined) return undefined
  const rel = relative(projectDir, join(realDir, filePath.slice(dirname(filePath).length + 1)))
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
  return rel
}

/** 바깥 `execute` 결과의 `metadata.toolCalls`(안쪽 호출마다 `{ tool, status, input }`)에서 손댄 경로 인자를 읽는다. */
function innerTouchedPaths(metadata: { readonly [key: string]: unknown } | undefined): string[] {
  const calls = metadata?.["toolCalls"]
  if (!Array.isArray(calls)) return []
  return calls.flatMap((call: unknown) => {
    if (call === null || typeof call !== "object") return []
    const entry = call as { readonly tool?: unknown; readonly input?: unknown }
    const path = typeof entry.tool === "string" ? touchedPathOf(entry.tool, entry.input) : undefined
    return path === undefined ? [] : [path]
  })
}

function touchedPathOf(toolName: string, input: unknown): string | undefined {
  if (!TOUCH_TOOL_NAMES.has(toolName.trim().toLowerCase())) return undefined
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined
  for (const name of PATH_ARGUMENT_NAMES) {
    const value = (input as Record<string, unknown>)[name]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

const mergedCorpora = new WeakMap<
  readonly RecallDocument[],
  WeakMap<readonly RecallDocument[], readonly RecallDocument[]>
>()

/** The session's own notes plus its touched projects', as one stable array per pair of inputs (the recall memos are keyed on it). */
export function withProjectDocuments(
  own: readonly RecallDocument[],
  projects: readonly RecallDocument[],
): readonly RecallDocument[] {
  if (projects.length === 0) return own
  let byProjects = mergedCorpora.get(own)
  if (byProjects === undefined) {
    byProjects = new WeakMap()
    mergedCorpora.set(own, byProjects)
  }
  const cached = byProjects.get(projects)
  if (cached !== undefined) return cached
  const merged = [...own, ...projects]
  byProjects.set(projects, merged)
  return merged
}
