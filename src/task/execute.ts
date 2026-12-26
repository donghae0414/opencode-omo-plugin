// omo packages/senpi-task/src/tools/task/{execute,execute-single,execute-batch,execute-spec,start-presentation,skill-result,
// batch-item-details}.ts (oh-my-openagent 26b30fd7af)에서 옮겼다. 모델이 읽는 결과 문장은 원문 그대로이다.
// 수정:
// - 자식은 workflow 어댑터(`src/workflow/adapter/`)의 opencode 세션이다. 실행 방식(in-process, process)과 daemon 판정은 없다.
// - 자식을 만들기 전에 항목마다 opencode 권한 동작 `subagent`를 호출한 에이전트로 확인한다(`assertSpawn`). 거부는 도구 오류로 끝나고
//   어떤 자식도 만들지 않는다. opencode 코어 `subagent` 도구와 같은 확인이다. plan 게이트도 이 확인에서 거부한다(`src/plan-gate/register.ts`).
// - plan 게이트와 plan-reviewer 프롬프트 계약은 workflow와 같은 라우터(`src/workflow/runtime/opencode-route.ts`)가 본다. omo처럼
//   plan-reviewer 자식에는 `load_skills`를 싣지 않는다.
// - 부르는 세션이 이 어댑터의 자식(`task` 자식이나 workflow 노드)이면 omo처럼 foreground 기다림 동안 그 자식의 모델 slot을 내놓고(park) 끝나면
//   다시 잡는다(unpark). 그래서 같은 모델의 손자가 slot을 기다리는 교착이 없다.
// - 기다림(run_in_background false)에는 prompt-cache 예산이 없다. omo도 예산이 없으면 끝까지 기다린다.
// - 진행 표시: opencode TUI와 웹 UI는 플러그인 도구의 렌더러를 받지 않는다. TUI는 task 줄을 코어 `subagent` 줄로 그리고 입력, 도구 상태,
//   metadata의 `sessionID`만 쓴다. 그래서 omo partial의 상태 문장 대신 코어 `subagent`처럼 자식 세션 id를 보낸다. foreground에서는 자식
//   세션이 생기면 바로 `progress`로 보내고, 결과 metadata에도 넣는다. TUI 줄은 자식이 도는 동안 스피너를 보이고, 누르면 자식 세션을 연다.
//   웹 UI는 도구 이름이 `subagent`일 때만 자식 줄을 그리므로 task는 일반 도구 카드로 그린다. 배치는 줄이 하나이므로 omo
//   `details.task_id`처럼 첫 자식을 따른다. background 자식은 대기열에 있으면 세션이 아직 없어서 넣지 않는다. `progress`가 거부되어도
//   omo의 동기 `onUpdate`처럼 결과에 영향이 없다. 오류는 `warn`으로 로그에 쓰고 자식의 결과를 그대로 돌려준다.
import { CATEGORIES, LEGACY_CATEGORY_ALIASES } from "../category/definitions"
import type { Warn } from "../hooks"
import { PLAN_REVIEWER } from "../plan-gate/review-contract"
import type { PlanResolutionError } from "../workflow/engine/manager/types"
import type { TaskRecord } from "../workflow/engine/state"
import type { SkillResolution } from "../workflow/engine/tools/task/types"
import type { OpencodeTaskManager, TaskStartResult } from "../workflow/adapter/types"
import type { TaskToolInput } from "./params"
import { validateTaskTarget } from "../workflow/tool/dag-tool-target"
import { resolveRunInBackground, resolveSpawnItems, validateBatchShape, type ResolvedSpawnItem } from "./validation"

export type TaskSkillSummary = {
  readonly requested: readonly string[]
  readonly resolved: readonly string[]
  readonly missing: readonly string[]
  readonly rejected?: readonly { readonly name: string; readonly reason: string }[]
}

export type TaskToolItemDetail = {
  readonly task_id: string
  readonly status: string
  readonly name?: string
  readonly run_epoch?: number
  readonly task_summary?: string
  readonly category?: string
  readonly subagent_type?: string
  readonly model?: string
  readonly queue_position?: number
  readonly error_message?: string
  readonly skills?: TaskSkillSummary
}

export type TaskToolDetails = TaskToolItemDetail & {
  /** 줄이 따르는 자식의 opencode 세션 id이다. TUI는 이 키로 자식 세션을 연다. 웹 UI는 task 줄에서 이 키를 쓰지 않는다. */
  readonly sessionID?: string
  readonly mode: "spawn"
  readonly reason?: string
  readonly run_in_background?: boolean
  readonly items?: readonly TaskToolItemDetail[]
}

export type TaskToolResult = { readonly text: string; readonly details: TaskToolDetails }

export type TaskToolDeps = {
  readonly manager: Pick<OpencodeTaskManager, "start" | "ancestry" | "waitFor" | "cancelTask" | "findTaskByChildSession" | "concurrency"
    | "get" | "subscribeChild">
  /** 호출 세션의 작업 디렉터리 기준으로 스킬을 해석한다. */
  readonly loadSkills: (names: readonly string[]) => Promise<SkillResolution>
  /** 호출한 에이전트로 권한 동작 `subagent`를 확인한다. 거부되면 던진다. */
  readonly assertSpawn: (target: string) => Promise<void>
  /** 진행 표시(`progress`)의 실패를 받는다. 실패는 도구 결과에 영향이 없다. */
  readonly warn: Warn
}

export type TaskCall = {
  readonly sessionID: string
  readonly signal: AbortSignal
  /** opencode 도구 context의 `progress`이다. 실행 중인 도구 호출의 metadata를 바꾼다. */
  readonly progress?: (metadata: TaskToolDetails) => Promise<void>
}

type Started = Extract<TaskStartResult, { kind: "started" }>
/** omo execute-batch.ts `startAll`에서 항목의 시작이 던진 예외이다. 그 항목만 `(error)` 줄이 된다. */
type Thrown = { readonly kind: "thrown"; readonly message: string }
type Spawned = { readonly item: ResolvedSpawnItem; readonly start: TaskStartResult | Thrown; readonly skills?: TaskSkillSummary }

function result(text: string, details: TaskToolDetails): TaskToolResult {
  return { text, details }
}

function invalidArguments(message: string): TaskToolResult {
  return result(message, { task_id: "", status: "invalid_arguments", mode: "spawn", reason: message })
}

function continuationFooter(taskId: string): string {
  return `\n\n[task_id: ${taskId} - continue with task_send(to="${taskId}", message="...")]`
}

function taskSkillSummary(requested: readonly string[], resolution: SkillResolution): TaskSkillSummary | undefined {
  if (requested.length === 0) return undefined
  return {
    requested: [...requested],
    resolved: [...resolution.resolved],
    missing: [...resolution.missing],
    ...(resolution.rejected?.length ? { rejected: resolution.rejected } : {}),
  }
}

function appendMissingSkills(text: string, summaries: readonly (TaskSkillSummary | undefined)[]): string {
  const missing = [...new Set(summaries.flatMap((summary) => summary?.missing ?? []))]
  const rejected = [...new Set(summaries.flatMap((summary) => summary?.rejected?.map((entry) => entry.reason) ?? []))]
  const withMissing =
    missing.length === 0 ? text : `${text}\n\nMissing skills: ${missing.join(", ")}. Child started without them.`
  return rejected.length === 0 ? withMissing : `${withMissing}\n\n${rejected.join("\n")}`
}

function backgroundStartText(started: Started, item: ResolvedSpawnItem): string {
  const queue = started.queue_position !== undefined ? ` queued at position ${started.queue_position}` : ""
  const label = item.task_summary ?? item.description ?? started.name
  return label === started.task_id
    ? `Started task ${started.task_id} (${started.status})${queue}. Completion is automatically delivered. End your turn if no independent work remains; otherwise keep working. Use task_send only to steer it.`
    : `Started task ${label} (${started.task_id}, ${started.status})${queue}. Completion is automatically delivered. End your turn if no independent work remains; otherwise keep working. Use task_send only to steer it.`
}

function target(item: ResolvedSpawnItem) {
  return item.kind === "category" ? { category: item.category } : { subagent_type: item.subagentType }
}

function startedDetail(item: ResolvedSpawnItem, start: Started, skills?: TaskSkillSummary): TaskToolItemDetail {
  return {
    task_id: start.task_id,
    ...(start.run_epoch === undefined ? {} : { run_epoch: start.run_epoch }),
    name: start.name,
    ...(item.task_summary === undefined ? {} : { task_summary: item.task_summary }),
    ...target(item),
    ...(item.model === undefined ? {} : { model: item.model }),
    status: start.status,
    ...(start.queue_position !== undefined && { queue_position: start.queue_position }),
    ...(skills === undefined ? {} : { skills }),
  }
}

const CATEGORY_NAMES = new Set<string>(CATEGORIES.map((entry) => entry.name))
const canonicalCategory = (name: string) => Object.hasOwn(LEGACY_CATEGORY_ALIASES, name) ? LEGACY_CATEGORY_ALIASES[name] ?? name : name
const isCategoryName = (name: string) => CATEGORY_NAMES.has(canonicalCategory(name))

// omo omo-senpi planner.ts `unresolvableAgentTarget`과 senpi-task category/resolver.ts의 문장이다. 라우터는 workflow와 같아서 그 message는
// workflow 문장이다. 없는 대상은 `task` 경로에서 omo 문장으로 바꾼다. 꺼진 category는 라우터의 `availableCategories`에 없다.
function planErrorMessage(item: ResolvedSpawnItem, error: PlanResolutionError): string {
  if (error.code !== "unknown_target") return error.message
  if (item.kind === "subagent_type") {
    const agent = item.subagentType
    const hint = isCategoryName(agent) ? ` "${agent}" is a category, not an agent: use category="${agent}" instead.` : ""
    return `Subagent type "${agent}" is not an available agent.${hint}`
  }
  const category = canonicalCategory(item.category)
  return CATEGORY_NAMES.has(category) && !error.availableCategories?.includes(category)
    ? `Category "${category}" is disabled by omo.json`
    : `Category "${category}" not found.`
}

/** omo batch-item-details.ts `categoryListSuffix`이다. */
function categoryListSuffix(error: PlanResolutionError): string {
  const available = error.availableCategories
  if (available === undefined || available.length === 0) return ""
  if (error.code === "model_unavailable") {
    return ` Valid category names: ${available.join(", ")}. Retry one of these, or configure categories.<name>.models in omo.json: model overrides cannot be combined with category.`
  }
  return ` Available categories: ${available.join(", ")}.`
}

/** omo `failedStartDetail`과 단일 경로의 실패 결과이다. 문장과 상태는 원문 그대로이다. `text`는 단일 경로의 결과 문장이다. */
function failedStart(spawned: Spawned & { readonly start: Exclude<TaskStartResult, Started> | Thrown }): {
  readonly status: string; readonly message: string; readonly text: string; readonly detail: TaskToolItemDetail
} {
  const { item, start, skills } = spawned
  const named = item.name === undefined ? {} : { name: item.name }
  const withSkills = skills === undefined ? {} : { skills }
  switch (start.kind) {
    case "thrown":
      return { status: "error", message: start.message, text: start.message, detail: { task_id: "", ...named, status: "error", error_message: start.message } }
    case "plan_unresolved": {
      const message = planErrorMessage(item, start.error)
      const agents = start.error.availableAgents
      const agentSuffix = agents && agents.length > 0 ? ` Available agents: ${agents.join(", ")}.` : ""
      return {
        status: "plan_error", message, text: message + agentSuffix + categoryListSuffix(start.error),
        detail: { task_id: "", ...named, status: "error", error_message: message + categoryListSuffix(start.error), ...withSkills },
      }
    }
    case "depth_denied":
      return { status: "denied", message: start.reason, text: start.reason, detail: { task_id: "", ...named, status: "error", error_message: start.reason, ...withSkills } }
    case "start_failed":
      return {
        status: "error", message: start.error_message, text: start.error_message,
        detail: { task_id: start.task_id, name: start.name, status: "error", error_message: start.error_message, ...withSkills },
      }
  }
}

/** omo execute-single.ts·execute-batch.ts의 park/unpark이다. 부르는 세션이 자식이 아니면 내놓을 slot이 없다. */
async function whileParked<T>(deps: TaskToolDeps, call: TaskCall, wait: () => Promise<T>): Promise<T> {
  const parent = deps.manager.findTaskByChildSession(call.sessionID)
  const parked = parent === undefined ? undefined : deps.manager.concurrency.park(parent.task_id)
  try {
    return await wait()
  } finally {
    await deps.manager.concurrency.unpark(parked, call.signal)
  }
}

function withChildSession(deps: TaskToolDeps, taskId: string, details: TaskToolDetails): TaskToolDetails {
  const sessionID = deps.manager.get(taskId)?.child_session_id
  return sessionID === undefined ? details : { ...details, sessionID }
}

/**
 * 자식 세션이 생기면 `progress`로 `sessionID`를 한 번 보낸다(코어 `subagent`의 `context.progress({ sessionID, status })`). 어댑터는 세션 id를
 * 기록에 적은 뒤 `session.execution.started`를 보낸다. 보내기가 실패하면 `warn`으로 로그에 쓰고 결과는 그대로 둔다(omo의 동기 `onUpdate`처럼).
 * 돌려준 함수는 구독을 끝낸다.
 */
function followChildSession(deps: TaskToolDeps, call: TaskCall, taskId: string, details: TaskToolDetails): () => void {
  const progress = call.progress
  if (progress === undefined) return () => {}
  const send = (): boolean => {
    const followed = withChildSession(deps, taskId, details)
    if (followed.sessionID === undefined) return false
    void progress({ ...followed, status: "running" }).catch(deps.warn)
    return true
  }
  const off = send() ? () => {} : deps.manager.subscribeChild(taskId, (event) => {
    if (event.type === "session.execution.started" && send()) off()
  })
  return off
}

function recordBody(record: TaskRecord): string {
  return record.final_response ?? record.error_message ?? `Task ${record.status}`
}

export async function runTaskTool(deps: TaskToolDeps, params: TaskToolInput, call: TaskCall): Promise<TaskToolResult> {
  const shape = validateBatchShape(params)
  if (shape.kind === "error") return invalidArguments(shape.error.message)

  const background = resolveRunInBackground(params)
  if (background.kind === "error") return invalidArguments(background.error.message)
  const runInBackground = background.runInBackground

  const resolved = resolveSpawnItems(params)
  if (resolved.kind === "error") {
    if (shape.kind === "single" && resolved.error.code === "item_target") {
      const selection = validateTaskTarget(params)
      if (selection.kind === "error") return invalidArguments(selection.error.message)
    }
    return invalidArguments(resolved.error.message)
  }
  if (call.signal.aborted) {
    const reason = "Parent aborted before spawn"
    return result(reason, { task_id: "", status: "cancelled", mode: "spawn", reason })
  }

  // 권한 거부는 어떤 자식도 만들기 전에 끝나야 한다(omo는 같은 자리에서 부모 커널 도구를 먼저 정한다).
  for (const item of resolved.items) await deps.assertSpawn(item.kind === "category" ? item.category : item.subagentType)
  const ancestry = await deps.manager.ancestry(call.sessionID)

  const spawn = async (item: ResolvedSpawnItem): Promise<Spawned> => {
    const names = item.kind === "subagent_type" && item.subagentType === PLAN_REVIEWER ? [] : item.load_skills
    const resolution = await deps.loadSkills(names)
    const skills = taskSkillSummary(names, resolution)
    const start = await deps.manager.start({
      prompt: resolution.prepend + item.prompt,
      ...(item.task_summary !== undefined && { task_summary: item.task_summary }),
      parent_session_id: call.sessionID,
      root_session_id: ancestry.rootSessionId,
      depth: ancestry.depth + 1,
      ...target(item),
      ...(item.model !== undefined && { model: item.model }),
      ...(item.name !== undefined && { name: item.name }),
      ...(item.description !== undefined && { description: item.description }),
      ...(runInBackground !== undefined && { run_in_background: runInBackground }),
    })
    return { item, start, ...(skills === undefined ? {} : { skills }) }
  }

  const [first] = resolved.items
  if (resolved.items.length === 1 && first !== undefined) return single(deps, await spawn(first), runInBackground === true, call)
  const spawned: Spawned[] = []
  for (const item of resolved.items) {
    try {
      spawned.push(await spawn(item))
    } catch (error) {
      spawned.push({ item, start: { kind: "thrown", message: error instanceof Error ? error.message : String(error) } })
    }
  }
  return runInBackground === true ? backgroundBatch(deps, spawned) : whileParked(deps, call, () => foregroundBatch(deps, spawned, call))
}

async function single(deps: TaskToolDeps, spawned: Spawned, runInBackground: boolean, call: TaskCall): Promise<TaskToolResult> {
  const { item, start, skills } = spawned
  const summaries = [skills]
  if (start.kind !== "started") {
    const failure = failedStart({ ...spawned, start })
    const text = start.kind === "start_failed" ? appendMissingSkills(failure.text, summaries) : failure.text
    return result(text, { ...failure.detail, status: failure.status, mode: "spawn", reason: failure.message })
  }
  const details = { ...startedDetail(item, start, skills), mode: "spawn" as const, run_in_background: runInBackground }
  if (runInBackground) {
    return result(appendMissingSkills(backgroundStartText(start, item), summaries), withChildSession(deps, start.task_id, details))
  }
  return whileParked(deps, call, () => foregroundSingle(deps, start, details, summaries, call))
}

async function foregroundSingle(deps: TaskToolDeps, start: Started, details: TaskToolDetails, summaries: readonly (TaskSkillSummary | undefined)[],
  call: TaskCall): Promise<TaskToolResult> {
  const followed = followChildSession(deps, call, start.task_id, details)
  const settled = await waitSingle(deps, start, details, summaries, call).finally(followed)
  return { ...settled, details: withChildSession(deps, start.task_id, settled.details) }
}

async function waitSingle(deps: TaskToolDeps, start: Started, details: TaskToolDetails, summaries: readonly (TaskSkillSummary | undefined)[],
  call: TaskCall): Promise<TaskToolResult> {
  try {
    const record = await deps.manager.waitFor(start.task_id, { signal: call.signal })
    return result(appendMissingSkills(recordBody(record) + continuationFooter(record.task_id), summaries), {
      ...details, status: record.status, run_epoch: record.notification.run_epoch,
    })
  } catch (error) {
    if (!call.signal.aborted || error !== call.signal.reason) throw error
    const reason = "parent turn aborted"
    await deps.manager.cancelTask(start.task_id, reason)
    return result(`Task ${start.task_id} cancelled: ${reason}.${continuationFooter(start.task_id)}`, { ...details, status: "cancelled", reason })
  }
}

function batchLines(spawned: readonly Spawned[]): TaskToolItemDetail[] {
  return spawned.map((entry) => entry.start.kind === "started"
    ? startedDetail(entry.item, entry.start, entry.skills)
    : failedStart({ ...entry, start: entry.start }).detail)
}

function backgroundBatch(deps: TaskToolDeps, spawned: readonly Spawned[]): TaskToolResult {
  const live = spawned.flatMap((entry) => entry.start.kind === "started" ? [entry.start] : [])
  const status = live.length > 0 ? "running" : "error"
  const items = batchLines(spawned)
  const lines = spawned.map((entry, index) => {
    if (entry.start.kind !== "started") {
      const detail = items[index]
      return `${index + 1}. ${detail?.name ?? "task"} (error): ${detail?.error_message ?? "start failed"}`
    }
    const queue = entry.start.queue_position === undefined ? "" : ` queue:${entry.start.queue_position}`
    return `${index + 1}. ${entry.start.name} ${entry.start.task_id} (${entry.start.status})${queue}${continuationFooter(entry.start.task_id)}`
  })
  const details: TaskToolDetails = {
    task_id: live[0]?.task_id ?? "",
    ...(live[0]?.run_epoch === undefined ? {} : { run_epoch: live[0].run_epoch }),
    status, mode: "spawn", run_in_background: true, items,
  }
  return result(appendMissingSkills([`Batch ${status}.`, ...lines].join("\n"), spawned.map((entry) => entry.skills)),
    live[0] === undefined ? details : withChildSession(deps, live[0].task_id, details))
}

function aggregateStatus(items: readonly TaskToolItemDetail[], aborted: boolean): "running" | "error" | "cancelled" | "completed" {
  if (items.some((item) => item.status === "running" || item.status === "pending")) return "running"
  if (items.some((item) => item.status === "error" || item.status === "lost")) return "error"
  if (aborted || items.some((item) => item.status === "cancelled" || item.status === "interrupted")) return "cancelled"
  return "completed"
}

async function foregroundBatch(deps: TaskToolDeps, spawned: readonly Spawned[], call: TaskCall): Promise<TaskToolResult> {
  const live = spawned.flatMap((entry) => entry.start.kind === "started" ? [entry.start] : [])
  const [first] = live
  if (first === undefined) return foregroundBatchResult(deps, spawned, live, call)
  const followed = followChildSession(deps, call, first.task_id, {
    task_id: first.task_id, ...(first.run_epoch === undefined ? {} : { run_epoch: first.run_epoch }),
    status: "running", mode: "spawn", run_in_background: false, items: batchLines(spawned),
  })
  const settled = await foregroundBatchResult(deps, spawned, live, call).finally(followed)
  return { ...settled, details: withChildSession(deps, first.task_id, settled.details) }
}

async function foregroundBatchResult(deps: TaskToolDeps, spawned: readonly Spawned[], live: readonly Started[], call: TaskCall): Promise<TaskToolResult> {
  const settled = await Promise.allSettled(live.map((start) => deps.manager.waitFor(start.task_id, { signal: call.signal })))
  const isAbort = (entry: PromiseSettledResult<TaskRecord>) =>
    entry.status === "rejected" && call.signal.aborted && entry.reason === call.signal.reason
  const batchAborted = settled.some(isAbort)
  if (batchAborted) {
    await Promise.allSettled(settled.flatMap((entry, index) => {
      const start = live[index]
      return entry.status === "rejected" && start !== undefined ? [deps.manager.cancelTask(start.task_id, "parent turn aborted")] : []
    }))
  }
  let liveIndex = 0
  const outputs = spawned.map((entry): { readonly detail: TaskToolItemDetail; readonly body: string; readonly continuation: boolean } => {
    if (entry.start.kind !== "started") {
      const detail = failedStart({ ...entry, start: entry.start }).detail
      return { detail, body: detail.error_message ?? "start failed", continuation: false }
    }
    const waited = settled[liveIndex]
    liveIndex += 1
    const withSkills = entry.skills === undefined ? {} : { skills: entry.skills }
    if (waited?.status === "fulfilled") {
      const record = waited.value
      return {
        detail: {
          task_id: record.task_id, run_epoch: record.notification.run_epoch, name: record.name ?? entry.start.name, status: record.status,
          ...(record.error_message !== undefined && { error_message: record.error_message }), ...withSkills,
        },
        body: recordBody(record), continuation: true,
      }
    }
    const aborted = waited !== undefined && isAbort(waited)
    const message = aborted ? "parent turn aborted" : waited?.reason instanceof Error ? waited.reason.message : String(waited?.reason ?? "missing wait result")
    return {
      detail: { task_id: entry.start.task_id, name: entry.start.name, status: aborted ? "cancelled" : "error", error_message: message, ...withSkills },
      body: message, continuation: true,
    }
  })
  const items = outputs.map((output) => output.detail)
  const status = aggregateStatus(items, batchAborted)
  const lines = outputs.map((output, index) => {
    const label = output.detail.name ?? (output.detail.task_id || "task")
    const footer = output.continuation ? continuationFooter(output.detail.task_id) : ""
    return `${index + 1}. ${label} (${output.detail.status}): ${output.body}${footer}`
  })
  const taskId = live[0]?.task_id ?? ""
  const runEpoch = items.find((item) => item.task_id === taskId)?.run_epoch
  return result(appendMissingSkills([`Batch ${status}.`, ...lines].join("\n"), spawned.map((entry) => entry.skills)), {
    task_id: taskId, ...(runEpoch === undefined ? {} : { run_epoch: runEpoch }), status, mode: "spawn", run_in_background: false, items,
  })
}
