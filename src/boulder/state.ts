// omo `packages/boulder-state/src/`(oh-my-openagent 573e7885f6)의 Boulder 상태 읽기 경로이다. `storage/read-state.ts`의 `readBoulderState`,
// `getBoulderWorks`, `getWorkForSession`, `storage/path.ts`, `storage/shared.ts`의 읽기 함수, `types.ts`의 읽기 타입을 옮겼다. 그리고
// omo-senpi `components/ulw-execute-continuation/boulder-eligibility.ts`의 `findContinuableBoulderWork`를 옮겼다.
// 바꾼 점:
// - Boulder 파일은 `.omo/boulder.json` 대신 `.opencode-omo/boulder.json`이다(오너 결정: 플러그인이 쓰는 파일은 모두 `.opencode-omo/` 아래).
// - 세션 키는 `senpi:<id>` 대신 `opencode:<id>`이다. boulder-state는 접두어 없는 id를 `opencode:`로 읽는다(`normalizeSessionId`).
// - omo는 읽을 때 `reconcileStaleWorks`로 죽은 세션의 작업을 `paused`로 바꾼다. 그 판단은 senpi 세션 기록 파일을 읽으므로 옮기지 않았다.
//   `findContinuableBoulderWork`는 `active`와 `paused`를 같게 보므로 결과는 같다.
// - 쓰기, 작업 목록, task 세션 함수는 쓰는 곳이 없어서 옮기지 않았다.
import { existsSync, readFileSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"
import { getPlanChecklist } from "./plan-checklist"

const BOULDER_DIR = ".opencode-omo"
const BOULDER_FILE = "boulder.json"

export type BoulderSessionOrigin = "direct" | "appended"
export type BoulderWorkStatus = "active" | "completed" | "paused" | "abandoned"
export type BoulderTaskStatus = "running" | "completed" | "cancelled"

export interface TaskSessionState {
  task_key: string
  task_label: string
  task_title: string
  session_id: string
  agent?: string
  category?: string
  started_at?: string
  ended_at?: string
  elapsed_ms?: number
  status?: BoulderTaskStatus
  updated_at: string
}

export interface BoulderState {
  schema_version?: 2
  active_work_id?: string
  works?: Record<string, BoulderWorkState>
  active_plan: string
  started_at: string
  ended_at?: string
  elapsed_ms?: number
  status?: BoulderWorkStatus
  updated_at?: string
  session_ids: string[]
  session_origins?: Record<string, BoulderSessionOrigin>
  plan_name: string
  agent?: string
  worktree_path?: string
  task_sessions?: Record<string, TaskSessionState>
}

export interface BoulderWorkState {
  work_id: string
  active_plan: string
  plan_name: string
  status?: BoulderWorkStatus
  started_at: string
  ended_at?: string
  elapsed_ms?: number
  updated_at?: string
  /** When a stale-work reconcile demoted this work to `paused`; cleared when a session resumes it. */
  stale_since?: string
  /** When the boulder-completion nudge was sent for this work; it is sent at most once per work. */
  completion_nudged_at?: string
  session_ids: string[]
  session_origins?: Record<string, BoulderSessionOrigin>
  agent?: string
  worktree_path?: string
  task_sessions?: Record<string, TaskSessionState>
}

export interface PlanChecklist {
  total: number
  completed: number
  remaining: number
  nextTaskLabel: string | null
}

export interface TopLevelTaskRef {
  key: string
  section: "todo" | "final-wave"
  label: string
  title: string
}

export interface ContinuableWork {
  readonly work: BoulderWorkState
  readonly planPath: string
  readonly checklist: PlanChecklist
}

/** 이 세션의 Boulder 작업이 아직 계속할 것이 있으면 그 작업이다. ulw-loop 계속 진행은 이때 넣지 않는다(omo C10). */
export function findContinuableBoulderWork(cwd: string, sessionId: string): ContinuableWork | null {
  const work = getWorkForSession(cwd, `opencode:${sessionId}`)
  if (!work) {
    return null
  }

  if (work.status !== "active" && work.status !== "paused") {
    return null
  }

  const planPath = resolveBoulderPlanPathForWork(cwd, work)
  const checklist = getPlanChecklist(planPath)
  if (checklist.total <= 0) {
    return null
  }

  return { work, planPath, checklist }
}

// storage/path.ts

function getBoulderFilePath(directory: string): string {
  return join(directory, BOULDER_DIR, BOULDER_FILE)
}

function resolveTrackedPath(baseDirectory: string, trackedPath: string): string {
  return isAbsolute(trackedPath) ? resolve(trackedPath) : resolve(baseDirectory, trackedPath)
}

function resolveBoulderPlanPath(
  directory: string,
  state: Pick<BoulderState, "active_plan" | "worktree_path">,
): string {
  const absolutePlanPath = resolveTrackedPath(directory, state.active_plan)
  const worktreePath = state.worktree_path?.trim()
  if (!worktreePath) {
    return absolutePlanPath
  }

  const absoluteDirectory = resolve(directory)
  const relativePlanPath = relative(absoluteDirectory, absolutePlanPath)
  if (relativePlanPath.length === 0 || relativePlanPath.startsWith("..") || isAbsolute(relativePlanPath)) {
    return absolutePlanPath
  }

  const absoluteWorktreePath = resolveTrackedPath(directory, worktreePath)
  const worktreePlanPath = resolve(absoluteWorktreePath, relativePlanPath)
  return existsSync(worktreePlanPath) ? worktreePlanPath : absolutePlanPath
}

function resolveBoulderPlanPathForWork(
  directory: string,
  work: Pick<BoulderWorkState, "active_plan" | "worktree_path">,
): string {
  return resolveBoulderPlanPath(directory, work)
}

// storage/shared.ts

// Bare session ids default to "opencode" for legacy compatibility.
// Senpi callers MUST pass pre-prefixed "senpi:<id>" to read APIs such as
// getWorkForSession, because the default platform remains "opencode".
type SessionPlatform = "codex" | "opencode" | "senpi"

const SESSION_ID_PREFIX_PATTERN = /^(codex|opencode|senpi):/

function normalizeSessionId(sessionId: string, platform: SessionPlatform = "opencode"): string {
  if (SESSION_ID_PREFIX_PATTERN.test(sessionId)) {
    return sessionId
  }

  return `${platform}:${sessionId}`
}

function parseIsoToMs(value: string | undefined): number | null {
  if (!value) {
    return null
  }

  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

function buildWorkFromMirror(state: BoulderState): BoulderWorkState {
  const planName = state.plan_name ?? state.active_plan
  const workId = `${planName}-legacy`
  return {
    work_id: workId,
    active_plan: state.active_plan,
    plan_name: planName,
    status: state.status,
    started_at: state.started_at,
    ended_at: state.ended_at,
    elapsed_ms: state.elapsed_ms,
    updated_at: state.updated_at,
    session_ids: Array.isArray(state.session_ids) ? [...state.session_ids] : [],
    session_origins: state.session_origins,
    agent: state.agent,
    worktree_path: state.worktree_path,
    task_sessions: state.task_sessions,
  }
}

function projectWorkToMirror(state: BoulderState, work: BoulderWorkState): void {
  state.active_plan = work.active_plan
  state.plan_name = work.plan_name
  state.status = work.status
  state.started_at = work.started_at
  state.ended_at = work.ended_at
  state.elapsed_ms = work.elapsed_ms
  state.updated_at = work.updated_at
  state.session_ids = [...work.session_ids]
  state.session_origins = work.session_origins ? { ...work.session_origins } : {}
  state.agent = work.agent
  state.worktree_path = work.worktree_path
  state.task_sessions = work.task_sessions ? { ...work.task_sessions } : {}
}

function selectMirrorWork(state: BoulderState): BoulderWorkState | null {
  const works = state.works ? Object.values(state.works) : []
  if (works.length === 0) {
    return null
  }

  if (state.active_work_id) {
    const matched = works.find((work) => work.work_id === state.active_work_id)
    if (matched) {
      return matched
    }
  }

  const sorted = [...works].sort((left, right) => {
    const leftMs = parseIsoToMs(left.updated_at ?? left.started_at) ?? 0
    const rightMs = parseIsoToMs(right.updated_at ?? right.started_at) ?? 0
    return rightMs - leftMs
  })
  return sorted[0] ?? null
}

// storage/read-state.ts

function readBoulderState(directory: string): BoulderState | null {
  const filePath = getBoulderFilePath(directory)
  if (!existsSync(filePath)) {
    return null
  }

  try {
    const content = readFileSync(filePath, "utf-8")
    const parsed = JSON.parse(content)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
      return null
    }

    normalizeState(parsed)
    const state = parsed as BoulderState
    const mirrorWork = selectMirrorWork(state)
    if (mirrorWork) {
      state.active_work_id = mirrorWork.work_id
      projectWorkToMirror(state, mirrorWork)
    }

    return state
  } catch {
    return null
  }
}

function normalizeState(state: Record<string, unknown>): void {
  normalizeSessionFields(state)

  const sessionIds = Array.isArray(state.session_ids) ? state.session_ids : []

  const sessionOrigins =
    state.session_origins && typeof state.session_origins === "object" && !Array.isArray(state.session_origins)
      ? (state.session_origins as Record<string, unknown>)
      : {}
  state.session_origins = sessionOrigins

  if (sessionIds.length === 1) {
    const soleSessionId = sessionIds[0]
    if (
      typeof soleSessionId === "string" &&
      sessionOrigins[soleSessionId] !== "appended" &&
      sessionOrigins[soleSessionId] !== "direct"
    ) {
      sessionOrigins[soleSessionId] = "direct"
    }
  }

  if (!state.task_sessions || typeof state.task_sessions !== "object" || Array.isArray(state.task_sessions)) {
    state.task_sessions = {}
  }

  normalizeWorkSessionFields(state.works)
}

function normalizeSessionFields(target: Record<string, unknown>): void {
  const sessionIds = Array.isArray(target.session_ids)
    ? target.session_ids
        .filter((sessionId): sessionId is string => typeof sessionId === "string")
        .map((sessionId) => normalizeSessionId(sessionId))
    : []
  target.session_ids = sessionIds

  const sessionOrigins =
    target.session_origins && typeof target.session_origins === "object" && !Array.isArray(target.session_origins)
      ? normalizeSessionOrigins(target.session_origins as Record<string, unknown>)
      : {}
  target.session_origins = sessionOrigins
}

function normalizeSessionOrigins(sessionOrigins: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(sessionOrigins).map(([sessionId, origin]) => [normalizeSessionId(sessionId), origin]),
  )
}

function normalizeWorkSessionFields(works: unknown): void {
  if (!works || typeof works !== "object" || Array.isArray(works)) {
    return
  }

  for (const work of Object.values(works)) {
    if (work && typeof work === "object" && !Array.isArray(work)) {
      normalizeSessionFields(work as Record<string, unknown>)
    }
  }
}

function getBoulderWorks(state: BoulderState): BoulderWorkState[] {
  if (state.works && typeof state.works === "object") {
    return Object.values(state.works).filter((work): work is BoulderWorkState => work != null)
  }

  if (!state.active_plan || !state.plan_name || !state.started_at) {
    return []
  }

  return [buildWorkFromMirror(state)]
}

function getWorkForSession(directory: string, sessionId: string): BoulderWorkState | null {
  const state = readBoulderState(directory)
  if (!state) {
    return null
  }

  const normalizedSessionId = normalizeSessionId(sessionId)
  let newestWork: BoulderWorkState | null = null
  let newestWorkMs = 0

  for (const work of getBoulderWorks(state)) {
    if (!work.session_ids.includes(normalizedSessionId)) {
      continue
    }

    const workMs = parseIsoToMs(work.updated_at ?? work.started_at) ?? 0
    if (!newestWork || workMs > newestWorkMs) {
      newestWork = work
      newestWorkMs = workMs
    }
  }

  if (newestWork) {
    return newestWork
  }

  return state.session_ids.includes(normalizedSessionId) ? buildWorkFromMirror(state) : null
}
