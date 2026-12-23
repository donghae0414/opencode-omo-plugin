// omo `packages/omo-senpi/src/components/ulw-loop/index.ts`, `status-source.ts`, `session-scope.ts`, `footer-status.ts`
// (oh-my-openagent 573e7885f6)를 옮겼다. 바꾼 점(자세한 내용은 docs/senpi-parity.md의 "ulw-loop 계속 진행·상태 표시"):
// - senpi `agent_end`·`agent_settled` 대신 opencode `experimental.idle` 훅에서 계속 진행을 판단한다. opencode는 중단·실패 뒤에 이 훅을
//   부르지 않는다. 그래서 omo의 종료 결과 검사(`readAgentEndOutcome`)는 없다. 넣는 방법은 omo의 hidden followUp 대신 synthetic 메시지이다.
//   goal 계속 진행과 따로 넣는다(오너 결정 Q1).
// - senpi는 백그라운드 task 완료와 계속 진행을 idle-injection coordinator로 합친다. opencode는 플러그인의 `task` 자식을 idle 훅의
//   `background`에 넣지 않는다(실측 S2). 그래서 끝나지 않은 자식 작업이 있으면 넣지 않는다(N6, `hasLiveChildren`). `task` 자식이 끝나면
//   opencode 코어가 `<background-result>`로 부모를 깨운다. workflow 노드는 parentID 없는 내부 세션이다. run이 끝나거나 멈추면
//   DAG wake의 synthetic 메시지가 부모를 깨운다. 그 다음 idle에서 다시 판단한다.
// - 계속 진행 메시지는 대화에 보인다. omo는 `display: false`로 숨기지만 opencode synthetic 메시지에는 숨김 옵션이 없다.
// - senpi `input` 이벤트의 `streamingBehavior` 대신 세션의 `time.busy`·`time.idle`로 실행 중을 판단한다(실측 S3, N3).
// - omo dev `317a82c6de`의 세대 검사(`stale-epoch`)는 `src/session-epoch.ts`이다. idle 처리기의 `await` 사이에 사용자 프롬프트나
//   중단이 오면 그 idle의 계속 진행을 넣지 않는다. omo의 `pendingRun`(agent_end에서 기록, agent_settled에서 판단)은 없다. 판단은 idle 한 곳이다.
// - senpi `ctx.ui.setStatus` 대신 서버가 `ulwLoopRpc`로 `active`를 보내고 TUI가 footer 줄을 그린다(N4, `src/tui/ulw-loop-status.tsx`).
//   omo는 spinner 한 칸(90ms)마다 goal 파일을 읽는다. 여기서는 goal 저장소가 바뀔 때 다시 계산한다.
// - 모델이 부르는 방법은 SDK 대신 `ulw_loop` 도구이다(오너 결정 L1). 계획 위치는 `.opencode-omo/ulw-loop/<sessionID>/`이다.
// - 실행 완료 기록(`run-completion.ts`, `markRunCompleted`)은 옮기지 않았다(오너 결정 Q2).
// 상태 저장(AGENTS.md 규칙 3): omo는 연속 횟수와 마지막 상태를 메모리에 둔다. 여기서도 세션별 메모리 Map이고 세션을 지우면 지운다.
// 항목은 계속 진행을 넣을 때만 만든다. 계획이 없는 세션과 자식·노드 세션은 항목이 없다.
import { existsSync } from "node:fs"
import type { Plugin } from "@opencode/plugin"
import { findContinuableBoulderWork } from "../boulder/state.ts"
import type { GoalStore } from "../goal/store.ts"
import { safeHook, type Log, type Warn } from "../hooks.ts"
import { ulwLoopRpc } from "../rpc.ts"
import { registerSessionEpochs } from "../session-epoch.ts"
import { normalizeUlwLoopSessionId, ulwLoopGoalsPath } from "./engine/paths.js"
import { createAgentToolkit } from "./engine/sdk.js"
import { ULW_LOOP_TOOL_NAME } from "./toolkit.ts"

const CONTINUATION_LIMIT = 8
export const STEERING_REMINDER = [
  "<omo-senpi-ulw-loop>",
  "An active ulw-loop run is present in this working directory.",
  `Before continuing, read it with the ${ULW_LOOP_TOOL_NAME} tool: ${ULW_LOOP_TOOL_NAME}({ operation: "status" }). The plan is bound to this session, so pass no session id or plan path.`,
  "Use the returned plan plus its structured nextActions, and the existing .opencode-omo/ulw-loop ledger, as the source of truth.",
  "Continue the current ulw-loop story with evidence-bound execution; do not start unrelated work until the active run is complete or checkpointed.",
  "</omo-senpi-ulw-loop>",
].join("\n")
export const CONTINUATION_PROMPT = [
  "Continue the active ulw-loop run.",
  `Call ${ULW_LOOP_TOOL_NAME}({ operation: "status" }). Inspect the active incomplete goals and the structured nextActions, and keep working until the run is complete or safely checkpointed.`,
].join("\n")
/** synthetic 메시지의 `metadata.kind`이다. QA와 테스트가 goal 계속 진행과 구별한다. */
export const CONTINUATION_KIND = "ulw-loop-continuation"
// omo `shouldRefreshFooterAfterToolResult`의 도구이다. senpi `bash`·`interactive_bash`는 opencode `shell`, `eval`은 Code Mode `execute`이고,
// SDK 호출은 `ulw_loop` 도구이다.
const FOOTER_REFRESH_TOOLS: ReadonlySet<string> = new Set(["create_goal", "update_goal", ULW_LOOP_TOOL_NAME, "shell", "execute"])

export type ReadStatus = (cwd: string, sessionId: string) => Promise<{ readonly code: number; readonly stdout: string }>

type Context = Pick<Plugin.Context, "event" | "tool"> & {
  readonly rpc: Pick<Plugin.Context["rpc"], "register">
  readonly session: Pick<Plugin.Context["session"], "get" | "hook" | "synthetic">
}

export type UlwLoopContinuationDeps = {
  readonly store: Pick<GoalStore, "get">
  /** 이 세션의 자식 작업이 아직 끝나지 않았다(N6, `src/task/surfaces.ts` `hasLiveChildren`). */
  readonly liveTasks: (sessionID: string) => boolean
  readonly warn: Warn
  readonly log: Log
  readonly readStatus?: ReadStatus
  readonly planExists?: (cwd: string, sessionId: string) => boolean
}

type ActiveStatus = {
  readonly raw: string
  readonly active: boolean
  // false는 이 세션의 계획을 가릴 세션 id가 없어서 읽지 않은 것이다.
  readonly sessionScoped?: boolean
}

type SessionState = { consecutiveContinuations: number; previousStatusRaw: string | undefined }

export async function registerUlwLoopContinuation(ctx: Context, deps: UlwLoopContinuationDeps) {
  const readStatus = deps.readStatus ?? readUlwLoopStatusInProcess
  const planExists = deps.planExists ?? ulwLoopPlanExists
  const epochs = await registerSessionEpochs(ctx, deps.warn)
  const states = new Map<string, SessionState>()
  const stateOf = (sessionID: string) => {
    const existing = states.get(sessionID)
    if (existing !== undefined) return existing
    const created: SessionState = { consecutiveContinuations: 0, previousStatusRaw: undefined }
    states.set(sessionID, created)
    return created
  }
  const consecutiveContinuations = (sessionID: string) => states.get(sessionID)?.consecutiveContinuations ?? 0
  const skipped = (reason: string, details: Readonly<Record<string, unknown>> = {}) =>
    deps.log(`omo-senpi ulw-loop continuation skipped ${JSON.stringify({ reason, ...details })}`)
  const ignored = (details: Readonly<Record<string, unknown>>) =>
    void deps.warn(new Error(`omo-senpi ulw-loop status ignored ${JSON.stringify(details)}`))

  const rpc = await ctx.rpc.register(ulwLoopRpc, {
    async status(input) {
      // host는 핸들러를 부르기 전에 입력을 RPC 스키마로 검사한다.
      const { sessionID } = input as { readonly sessionID: string }
      return { active: await refresh(sessionID) }
    },
  })
  const footer = createUlwLoopFooter({
    goalActive: async (sessionID) => (await deps.store.get(sessionID))?.status === "active",
    publish: (sessionID, active) => rpc.events.emit("changed", { sessionID, active }),
  })

  async function sessionStatus(sessionID: string) {
    const cwd = (await ctx.session.get({ sessionID })).location.directory
    return { cwd, status: await readActiveStatus(readStatus, planExists, cwd, sessionID, ignored) }
  }

  /** 이 세션의 상태를 다시 읽어 footer를 맞춘다. footer가 보이는지를 돌려준다. */
  async function refresh(sessionID: string) {
    const { status } = await sessionStatus(sessionID)
    return footer.sync(sessionID, status?.active ?? false)
  }

  await ctx.session.hook("experimental.idle", safeHook(deps.warn, async ({ sessionID }) => {
    const count = consecutiveContinuations(sessionID)
    if (count >= CONTINUATION_LIMIT) {
      skipped("continuation-cap-reached", { count })
      return
    }
    const stale = epochs.begin(sessionID)
    const cwd = (await ctx.session.get({ sessionID })).location.directory
    if (findContinuableBoulderWork(cwd, sessionID) !== null) {
      skipped("boulder-continuation-active")
      return
    }
    const status = await readActiveStatus(readStatus, planExists, cwd, sessionID, ignored)
    await footer.sync(sessionID, status?.active ?? false)
    if (status === null) return
    // 위의 `await` 사이에 사용자 프롬프트나 중단이 왔다. 그러면 이 idle의 판단은 낡았다. 뒤에는 `await`가 없다.
    if (stale()) {
      skipped("stale-epoch")
      return
    }
    if (status.sessionScoped === false) {
      skipped("session-id-unavailable")
      return
    }
    if (!status.active) {
      const existing = states.get(sessionID)
      if (existing !== undefined) existing.previousStatusRaw = undefined
      skipped("inactive")
      return
    }
    // 이 확인은 상한과 같은 상태 기록을 쓰기 전에 한다. 자식을 기다리는 idle은 계속 진행 한 번으로 세지 않는다.
    if (deps.liveTasks(sessionID)) {
      skipped("task-children-running")
      return
    }
    if (states.get(sessionID)?.previousStatusRaw === status.raw) {
      skipped("stale-status")
      return
    }
    const state = stateOf(sessionID)
    state.previousStatusRaw = status.raw
    state.consecutiveContinuations += 1
    await ctx.session.synthetic({ sessionID, text: CONTINUATION_PROMPT,
      metadata: { source: "opencode-omo-plugin", kind: CONTINUATION_KIND } })
  }))

  // omo `input`(사용자 입력)이다. opencode `prompt` 훅은 사용자 프롬프트에서만 돈다. synthetic 메시지는 이 훅을 지나지 않는다.
  await ctx.session.hook("prompt", safeHook(deps.warn, async ({ sessionID, prompt }) => {
    states.delete(sessionID)
    const info = await ctx.session.get({ sessionID })
    if (!running(info.time)) return
    const status = await readActiveStatus(readStatus, planExists, info.location.directory, sessionID, ignored)
    await footer.sync(sessionID, status?.active ?? false)
    if (status === null || !status.active) return
    prompt.text = `${prompt.text}\n\n${STEERING_REMINDER}`
  }))

  await ctx.tool.hook("execute.after", safeHook(deps.warn, async ({ tool, sessionID }) => {
    if (FOOTER_REFRESH_TOOLS.has(tool)) await refresh(sessionID)
  }))

  const events = ctx.event.subscribe({ types: ["session.deleted"] })
  void safeHook(deps.warn, async () => {
    for await (const event of events) {
      states.delete(event.data.sessionID)
      footer.forget(event.data.sessionID)
    }
  })()

  return {
    /** goal이 바뀌었다. footer는 goal이 active일 때만 보인다(omo `isGoalActive`). */
    goalChanged: (sessionID: string) => footer.goalChanged(sessionID),
  }
}

/**
 * omo `footer-status.ts`의 판단이다. 계획이 활성이고 goal이 active이면 보인다. 세션마다 마지막으로 읽은 계획 상태를 두고, 보인 값이 바뀔
 * 때만 보낸다. 같은 세션의 갱신은 차례로 한다. 그래서 늦게 끝난 앞의 갱신이 새 값을 덮지 않는다. 세션을 잊으면(`forget`) 그때
 * 진행 중이던 갱신은 그 세션을 다시 기록하거나 보내지 않는다.
 */
export function createUlwLoopFooter(deps: {
  readonly goalActive: (sessionID: string) => Promise<boolean>
  readonly publish: (sessionID: string, active: boolean) => Promise<void>
}) {
  const plans = new Set<string>()
  const shown = new Set<string>()
  const queues = new Map<string, { tail: Promise<boolean>; forgotten: boolean }>()

  const update = (sessionID: string) => {
    const queue = queues.get(sessionID) ?? { tail: Promise.resolve(false), forgotten: false }
    queues.set(sessionID, queue)
    const next = queue.tail.catch(() => false).then(async () => {
      const active = plans.has(sessionID) && await deps.goalActive(sessionID)
      if (queue.forgotten) return false
      if (shown.has(sessionID) === active) return active
      if (active) shown.add(sessionID)
      else shown.delete(sessionID)
      await deps.publish(sessionID, active)
      return active
    })
    queue.tail = next
    void next.finally(() => {
      if (queue.tail === next && queues.get(sessionID) === queue) queues.delete(sessionID)
    }).catch(() => undefined)
    return next
  }

  return {
    sync(sessionID: string, ulwActive: boolean) {
      if (ulwActive) plans.add(sessionID)
      else plans.delete(sessionID)
      return update(sessionID)
    },
    async goalChanged(sessionID: string) {
      if (plans.has(sessionID) || shown.has(sessionID)) await update(sessionID)
    },
    forget(sessionID: string) {
      const queue = queues.get(sessionID)
      if (queue !== undefined) queue.forgotten = true
      queues.delete(sessionID)
      plans.delete(sessionID)
      shown.delete(sessionID)
    },
  }
}

/** 세션이 실행 중이다. 실행을 시작하면 `time.busy`, 끝나면 `time.idle`을 기록한다(`src/memory/session-input-watch.ts`의 `idleProbe`와 같은 규칙). */
export function running(time: { readonly busy?: number; readonly idle?: number }) {
  return time.busy !== undefined && (time.idle === undefined || time.busy > time.idle)
}

/** omo `readUlwLoopStatusInProcess`이다. 엔진을 같은 프로세스에서 불러 status envelope를 읽는다. */
async function readUlwLoopStatusInProcess(cwd: string, sessionId: string) {
  const response = await createAgentToolkit({ cwd, sessionId, surface: "omo-senpi" }).status()
  if (!response.ok) return { code: 1, stdout: JSON.stringify(response) }
  return { code: 0, stdout: JSON.stringify({ ok: true, ...response.result }) }
}

function ulwLoopPlanExists(cwd: string, sessionId: string): boolean {
  return existsSync(ulwLoopGoalsPath(cwd, { sessionId }))
}

async function readActiveStatus(
  readStatus: ReadStatus,
  planExists: (cwd: string, sessionId: string) => boolean,
  cwd: string,
  rawSessionId: string,
  ignored: (details: Readonly<Record<string, unknown>>) => void,
): Promise<ActiveStatus | null> {
  // Fail closed: 세션 id가 없으면 엔진은 모든 세션이 보는 `.opencode-omo/ulw-loop/goals.json`을 읽는다. 이 세션의 계획인지
  // 알 수 없는 계획은 계속 진행하지 않는다.
  const sessionId = normalizeUlwLoopSessionId(rawSessionId)
  if (sessionId === null) return { raw: "", active: false, sessionScoped: false }

  if (!planExists(cwd, sessionId)) return { raw: "", active: false }

  let result: { readonly code: number; readonly stdout: string }
  try {
    result = await readStatus(cwd, sessionId)
  } catch (error) {
    ignored({ reason: "read-status-failed", error: error instanceof Error ? error.message : String(error) })
    return null
  }
  if (result.code !== 0) {
    const errorCode = toolkitErrorCode(result.stdout)
    if (errorCode !== "ULW_LOOP_PLAN_MISSING") ignored({ reason: "non-zero-exit", code: result.code, errorCode })
    return { raw: result.stdout, active: false }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    ignored({ reason: "malformed-json" })
    return { raw: result.stdout, active: false }
  }

  return { raw: result.stdout, active: statusHasActiveIncompleteRun(parsed) }
}

function toolkitErrorCode(stdout: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout)
    if (!isRecord(parsed) || !isRecord(parsed["error"])) return undefined
    const code = parsed["error"]["code"]
    return typeof code === "string" ? code : undefined
  } catch {
    return undefined
  }
}

function statusHasActiveIncompleteRun(value: unknown): boolean {
  if (!isRecord(value) || value["ok"] !== true || !isRecord(value["plan"])) return false
  const plan = value["plan"]
  if (isRecord(plan["aggregateCompletion"]) && plan["aggregateCompletion"]["status"] === "complete") return false
  const goals = plan["goals"]
  if (!Array.isArray(goals)) return false
  return goals.some(isIncompleteGoal)
}

function isIncompleteGoal(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (value["steeringStatus"] === "superseded" || value["steeringStatus"] === "blocked") return false
  if (value["status"] !== "pending" && value["status"] !== "in_progress") return false
  const criteria = value["successCriteria"]
  if (!Array.isArray(criteria) || criteria.length === 0) return true
  return criteria.some((criterion) => !isRecord(criterion) || criterion["status"] !== "pass")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
