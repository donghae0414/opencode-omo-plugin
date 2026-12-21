// omo packages/omo-senpi/src/components/task/commands.ts(`/tasks`, `/task-kill`)와
// packages/omo-senpi/src/components/side-panel/data/task-records.ts(task 기록 칸, oh-my-openagent 26b30fd7af)의 서버 부분이다.
// 바꾼 점:
// - omo는 senpi 확장 명령이고 `ctx.ui.notify`, `ctx.ui.select`, `ctx.ui.confirm`을 같은 프로세스에서 부른다. opencode에서 task 기록은
//   서버에 있고 dialog는 TUI에 있다. 그래서 `/tasks`는 `/dag`처럼 서버 명령(`command.transform`)이고 TUI 알림으로 보인다. 줄 목록은
//   `kind: "tasks"` 알림이고 TUI는 스크롤 패널로 연다. 빈 목록 문장은 한 줄이므로 toast이다.
// - `/task-kill`은 선택과 확인 dialog가 필요하다. 그래서 TUI 명령이다(`src/tui/tasks.tsx`). 서버는 선택지(`cancellable`)와 취소(`cancel`)를
//   `taskRpc`로 준다.
// - omo side panel은 task 저장소를 직접 읽는다. 여기서는 서버가 기록을 칸의 자식으로 바꾸어(`children`) TUI에 준다. 기록이 바뀌면
//   `changed` 사건을 보낸다(250ms debounce, omo `scheduleSync`와 같은 값).
// - opencode 명령은 언제나 세션 id를 받는다. 그래서 omo의 "세션 id 없음" 분기는 없다.
// - 이 어댑터의 기록은 omo 기록과 두 곳이 다르다(`statusRecord`). 줄은 omo 기록이 그릴 줄과 같게 만든다.
import type { Plugin } from "@opencode/plugin"
import type { Notice } from "../goal/notice"
import type { Warn } from "../hooks"
import { taskRpc } from "../rpc"
import type { TaskChild, TaskChildStatus, TaskKillOption } from "../rpc"
import { DEFAULT_MODEL_KEY } from "../workflow/adapter/admission"
import type { OpencodeTaskManager } from "../workflow/adapter/types"
import { isTerminalDagRunStatus } from "../workflow/engine/dag/types"
import { TERMINAL_STATUSES } from "../workflow/engine/lifecycle/context"
import type { TaskRecord } from "../workflow/engine/state"
import { renderTranscript, type TranscriptReader } from "./output"
import { formatTaskModel, formatTaskRow, recoveryPresentation, taskIdentityLabel } from "./status-line"

const TITLE = "/tasks"
const KILL_REASON = "/task-kill"
const DEBOUNCE_MS = 250
// 취소할 수 있는 것: 아직 살아 있거나 붙잡힌 자식이다. run이 멈춘 자식도 포함한다(omo #12249).
const CANCELLABLE_STATUSES: ReadonlySet<string> = new Set(["running", "pending", "interrupted", "paused"])

const CHILD_STATUS: Readonly<Record<string, TaskChildStatus>> = {
  pending: "queued",
  running: "running",
  completed: "finished",
  error: "failed",
  lost: "failed",
  cancelled: "cancelled",
  interrupted: "cancelled",
}

export type TaskSurfaceManager = Pick<OpencodeTaskManager, "list" | "cancelTask" | "get">

type Show = (message: string, panel: boolean) => Promise<void>

/**
 * 줄이 읽는 기록이다. 이 어댑터는 category를 같은 이름의 opencode 에이전트로 실행하고, 다시 실행하려고 그 이름을 `agent_type`에
 * 둔다(`src/workflow/adapter/executions.ts`). omo의 category 기록에는 `agent_type`이 없다. 모델을 정하지 않은 자식의 `model`은 slot 키
 * `default`이고 모델 이름이 아니다. 그래서 둘 다 줄에서 뺀다.
 */
function statusRecord(record: TaskRecord): TaskRecord {
  const { agent_type, model, ...rest } = record
  return {
    ...rest,
    model: model === DEFAULT_MODEL_KEY && record.resolved_model === undefined ? "" : model,
    ...(agent_type === undefined || agent_type === record.category ? {} : { agent_type }),
  }
}

export async function runTasksCommand(manager: Pick<TaskSurfaceManager, "list">, args: string, sessionId: string, show: Show) {
  const allScope = args.trim().split(/\s+/).includes("--all")
  const records = collect(manager, allScope ? undefined : sessionId)
  if (records.length > 0) return show(records.map(formatTaskRow).join("\n"), true)
  if (allScope) return show("No tasks in all sessions.", false)
  return show(emptySessionTasksText(collect(manager, undefined).length), false)
}

// 이 세션의 범위가 비어도 저장소가 빈 것은 아니다. 재시작, 다른 창, 다른 곳에서 시작한 run이 모두 여기에 온다.
// 그래서 --all과 그것이 보일 task 수를 말한다.
function emptySessionTasksText(otherSessionCount: number): string {
  const hint = "/tasks --all lists every session's tasks"
  if (otherSessionCount === 0) return `No tasks in this session. ${hint}.`
  return `No tasks in this session. ${hint} (${otherSessionCount} in other sessions).`
}

function collect(manager: Pick<TaskSurfaceManager, "list">, sessionId: string | undefined): readonly TaskRecord[] {
  const scope = sessionId === undefined ? { scope: "all" as const } : { scope: "parent-session" as const, session_id: sessionId }
  return manager.list(scope).map((entry) => statusRecord(entry.record))
}

/** omo `/task-kill`의 선택지이다. 이 세션의 취소할 수 있는 task마다 하나이다. */
export function cancellableTasks(manager: Pick<TaskSurfaceManager, "list">, sessionId: string): readonly TaskKillOption[] {
  return collect(manager, sessionId)
    .filter((record) => CANCELLABLE_STATUSES.has(record.status))
    .map((record) => ({ taskId: record.task_id, title: killOption(record) }))
}

function killOption(record: TaskRecord): string {
  const identity = taskIdentityLabel(record)
  const idSuffix = identity === record.task_id ? "" : ` (${record.task_id})`
  return `${identity}${idSuffix} ${record.status}`
}

/**
 * omo `/task-kill`의 취소이다. task를 찾으면 omo처럼 취소 결과와 관계없이 `Cancelled <id>.`를 알린다. task를 찾지 못하면(`not_found`)
 * 그 이유(`No task found for "<id>".`)를 돌려준다. 다른 세션의 task는 `task_cancel`과 같은 범위 규칙으로 찾지 못한다. TUI는 이 세션의
 * 선택지만 보이므로 이 경우는 RPC를 직접 부를 때만 생긴다.
 */
export async function cancelChosenTask(manager: Pick<TaskSurfaceManager, "cancelTask">, sessionId: string, taskId: string) {
  const outcome = await manager.cancelTask(taskId, KILL_REASON, { caller: { sessionId } })
  return outcome.kind === "not_found" ? outcome.reason : `Cancelled ${taskId}.`
}

/**
 * 이 세션의 자식 작업이 아직 끝나지 않았다. omo의 `wake_source_state` "children" 원천 두 개와 같은 범위이다.
 * - task 기록(omo `resumption-channel-emitter.ts`): `parent-session` 범위(부모나 루트가 이 세션, 그래서 손자도 포함)에서 끝나지 않은
 *   기록(`pending`, `running`, `paused`)이다. omo는 백그라운드로 시작한 기록(`notify_on_terminal`)만 센다. 이 어댑터는 그 값을 언제나
 *   false로 둔다(오너 결정 Q2). 부모 턴이 끝나면 foreground 자식은 취소된다(`src/task/execute.ts`). 그래서 부모가 쉬는 동안 남은 기록은
 *   모두 백그라운드 자식이나 workflow 노드이다.
 * - workflow run(omo `dag-wake-source.ts`): 이 세션의 run 중 `completed`, `failed`, `cancelled`가 아닌 run이다(멈춘 run도 센다).
 * opencode는 플러그인이 만든 자식을 `experimental.idle`의 `background`에 넣지 않는다(실측 S2: 자식이 도는 동안 `background: []`).
 * 그래서 ulw-loop 계속 진행(N6)과 goal 계속 진행·todo backstop(F1)은 이 판단으로 자식을 기다린다. `task` 자식이 끝나면 opencode
 * 코어가 부모를 `<background-result>`로 깨운다. workflow 노드는 parentID 없는 내부 세션이므로 코어가 깨우지 않는다. run이 끝나거나
 * 멈추면 DAG wake(`src/workflow/runtime/dag-wake.ts`)의 synthetic 메시지가 부모를 깨운다.
 */
export function hasLiveChildren(
  manager: Pick<TaskSurfaceManager, "list">,
  runs: { readonly list: (parentSessionId: string) => readonly { readonly status: string }[] },
  sessionId: string,
): boolean {
  return manager.list({ scope: "parent-session", session_id: sessionId }).some((entry) => !TERMINAL_STATUSES.has(entry.record.status))
    || runs.list(sessionId).some((run) => !isTerminalDagRunStatus(run.status))
}

/** 이 세션의 자식만이다(omo `panelChildrenFromRecords`). 루트 세션이 같은 손자는 넣지 않는다. */
export function taskChildren(manager: Pick<TaskSurfaceManager, "list">, sessionId: string): readonly TaskChild[] {
  return collect(manager, sessionId).filter((record) => record.parent_session_id === sessionId).map(taskChild)
}

function taskChild(record: TaskRecord): TaskChild {
  const stats = record.run_stats
  const model = formatTaskModel(record)
  const parked = recoveryPresentation(record)
  const host = childHost(record)
  const finishedAt = timestamp(record.terminal_at)
  return {
    id: record.task_id,
    name: label(record),
    ...(record.category === undefined ? {} : { category: record.category }),
    ...(model === undefined ? {} : { model }),
    status: childStatus(record),
    ...(parked === undefined ? {} : { parkedReason: parked.cause }),
    ...(host === undefined ? {} : { host }),
    startedAt: timestamp(record.started_at) ?? timestamp(record.created_at) ?? 0,
    ...(finishedAt === undefined ? {} : { finishedAt }),
    ...(stats?.turns === undefined ? {} : { turns: stats.turns }),
    ...(stats?.total_tokens === undefined ? {} : { tokens: stats.total_tokens }),
    // 없는 비용은 0이 아니다. 그래서 채우지 않는다.
    ...(stats?.cost_usd === undefined ? {} : { cost: stats.cost_usd }),
  }
}

// 붙잡힌 자식은 이전 상태를 그대로 가진다. 그래서 `status`만 읽으면 아직 일하는 것처럼 보인다. 살아 있는 자식만 붙잡힐 수 있다.
function childStatus(record: TaskRecord): TaskChildStatus {
  const mapped = CHILD_STATUS[record.status] ?? "queued"
  if (mapped !== "running" && mapped !== "queued") return mapped
  return recoveryPresentation(record)?.state ?? mapped
}

function childHost(record: TaskRecord): string | undefined {
  if (record.runner_kind === "host-session") return "daemon session"
  if (record.runner_kind === "child-process") return "child process"
  return record.execution_mode
}

// task 화면이 먼저 보이는 이름이다: 요약, 설명, 이름, 에이전트, id의 순서이다.
function label(record: TaskRecord): string {
  for (const candidate of [record.task_summary, record.description, record.name, record.agent_type]) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim()
  }
  return record.task_id
}

function timestamp(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * 자식 하나의 전체 기록이다(omo `createChildOutputReader`). `task_output` full과 같은 형식이고 같은 30,000자 상한이다. 이 세션의 자식이
 * 아니면 없다.
 */
export async function childTranscript(deps: { readonly manager: Pick<TaskSurfaceManager, "get">; readonly readTranscript: TranscriptReader },
  sessionId: string, taskId: string) {
  const record = /^st_[0-9a-f]{8}$/.test(taskId) ? deps.manager.get(taskId) : undefined
  if (record === undefined || record.parent_session_id !== sessionId || record.child_session_id === undefined) return { text: "", truncated: false }
  const entries = await deps.readTranscript(record.child_session_id)
  if (entries.length === 0) return { text: "", truncated: false }
  return renderTranscript(entries, { mode: "full", tailLines: 0 })
}

type Context = {
  readonly command: Pick<Plugin.Context["command"], "transform">
  readonly rpc: Pick<Plugin.Context["rpc"], "register">
}

/**
 * `/tasks` 명령과 `taskRpc`를 등록한다. 돌려주는 `changed`는 task 기록 store가 부른다. 부모 세션마다 250ms 안의 변경을 한 사건으로 모은다.
 */
export async function registerTaskSurfaces(ctx: Context, deps: {
  readonly manager: TaskSurfaceManager
  readonly readTranscript: TranscriptReader
  readonly notify: (sessionID: string, notice: Notice) => Promise<void>
  readonly warn: Warn
}) {
  const { manager } = deps
  await ctx.command.transform((editor) => editor.add({
    name: "tasks",
    description: "List session tasks (--all for every session).",
    execute: ({ sessionID, prompt }) => runTasksCommand(manager, prompt.text, sessionID, (message, panel) =>
      deps.notify(sessionID, { variant: "info", title: TITLE, message, ...(panel ? { kind: "tasks" as const } : {}) })),
  }))
  const rpc = await ctx.rpc.register(taskRpc, {
    // host는 핸들러를 부르기 전에 입력을 RPC 스키마로 검사한다.
    async children(input) {
      const { sessionID } = input as { readonly sessionID: string }
      return { children: [...taskChildren(manager, sessionID)] }
    },
    async cancellable(input) {
      const { sessionID } = input as { readonly sessionID: string }
      return { tasks: [...cancellableTasks(manager, sessionID)] }
    },
    async cancel(input) {
      const { sessionID, taskId } = input as { readonly sessionID: string; readonly taskId: string }
      return { text: await cancelChosenTask(manager, sessionID, taskId) }
    },
    async output(input) {
      const { sessionID, taskId } = input as { readonly sessionID: string; readonly taskId: string }
      return childTranscript(deps, sessionID, taskId)
    },
  })
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  let disposed = false
  return {
    changed(sessionID: string) {
      if (disposed || pending.has(sessionID)) return
      pending.set(sessionID, setTimeout(() => {
        pending.delete(sessionID)
        void rpc.events.emit("changed", { sessionID }).catch(deps.warn)
      }, DEBOUNCE_MS))
    },
    dispose() {
      disposed = true
      for (const handle of pending.values()) clearTimeout(handle)
      pending.clear()
    },
  }
}
