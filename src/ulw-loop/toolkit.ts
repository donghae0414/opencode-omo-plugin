// omo `packages/omo-senpi/src/components/ulw-loop/sdk/session-toolkit.ts`, `sdk/driver-goal.ts`, `sdk/driver-relation.ts`
// (oh-my-openagent 573e7885f6)를 옮겼다. 바꾼 점:
// - senpi는 env(`PI_SESSION_ID`, `PI_SESSION_CWD`, `PI_SESSION_FILE`, `PI_GOAL_STORE_FILE`)로 세션을 묶는다. 이 플러그인은 도구를 부른
//   opencode 세션의 id와 그 세션의 디렉터리로 묶는다. 그래서 env 대체 경고(`session-binding.ts`)는 없다.
// - driver goal은 goal 파일 대신 플러그인 goal 저장소(`goal:<sessionID>`)에서 읽는다. 스냅샷은 `get_goal` 결과의 goal이다.
// - `help`의 `usage`는 SDK import 대신 `ulw_loop` 도구 호출을 알린다. `status`의 `binding`은 goal 파일 경로 대신 저장소 키를 알린다.
import { goalToolSnapshot } from "../goal/tools.ts"
import type { Goal } from "../goal/types.ts"
import { parseCodexGoalSnapshot, type CodexGoalSnapshotStatus } from "./engine/codex-goal-snapshot.js"
import { acknowledgedDriverObjectives, normalizeDriverObjective } from "./engine/driver-objective-ack.js"
import { codexGoalMode, compatibleCodexObjectives } from "./engine/goal-status.js"
import { UlwLoopError } from "./engine/runtime.js"
import {
  createAgentToolkit,
  type AgentToolkit,
  type ToolkitDispatchRequest,
  type ToolkitDispatchResponse,
  type ToolkitFailure,
} from "./engine/sdk.js"
import type { UlwLoopPlan } from "./engine/types.js"

export const ULW_LOOP_TOOL_NAME = "ulw_loop"

/** 도구를 부른 세션이다. `cwd`는 그 세션의 디렉터리이고 `goal`은 그 세션의 플러그인 goal이다. */
export type UlwLoopSession = {
  readonly cwd: string
  readonly sessionID: string
  readonly goal: Goal | undefined
}

export type UlwLoopRequest = { readonly operation: string; readonly args?: unknown }

export type SessionDriverRelation =
  | { readonly available: false }
  | {
      readonly available: true
      readonly status: CodexGoalSnapshotStatus
      readonly objectiveMatchesPlan: boolean
      readonly objectiveAcknowledged: boolean
    }

export const SESSION_HELP_USAGE = {
  tool: ULW_LOOP_TOOL_NAME,
  example:
    'ulw_loop({ operation: "status" }); ulw_loop({ operation: "record-evidence", args: { goalId: "G001", criterionId: "C001", status: "pass", evidence: "<observable proof>", artifacts: ["<existing path>"] } })',
} as const

function failure<Operation extends string>(operation: Operation, error: unknown): ToolkitFailure<Operation> {
  return {
    ok: false,
    operation,
    error: {
      code: error instanceof UlwLoopError ? error.code : "ULW_LOOP_ERROR",
      message: error instanceof Error ? error.message : String(error),
    },
  }
}

/** omo `readDriverGoalJson`과 같이 goal이 없으면 스냅샷이 없다. */
function driverGoalJson(goal: Goal | undefined): string | undefined {
  return goal === undefined ? undefined : JSON.stringify({ goal: goalToolSnapshot(goal) })
}

function expectedObjectives(plan: UlwLoopPlan): ReadonlySet<string> {
  const active = plan.goals.find((goal) => goal.id === plan.activeGoalId)
  const candidates =
    codexGoalMode(plan) === "aggregate"
      ? compatibleCodexObjectives(plan)
      : active === undefined
        ? []
        : [active.objective]
  return new Set(candidates.map(normalizeDriverObjective).filter(Boolean))
}

function driverRelationOf(plan: UlwLoopPlan, goalJson: string | undefined): SessionDriverRelation {
  if (goalJson === undefined) return { available: false }
  const snapshot = parseCodexGoalSnapshot(JSON.parse(goalJson))
  if (!snapshot.available) return { available: false }
  const actual = normalizeDriverObjective(snapshot.objective ?? "")
  return {
    available: true,
    status: snapshot.status ?? "unknown",
    objectiveMatchesPlan: actual === "" || expectedObjectives(plan).has(actual),
    objectiveAcknowledged: acknowledgedDriverObjectives(plan).includes(actual),
  }
}

async function run(toolkit: AgentToolkit, session: UlwLoopSession, request: ToolkitDispatchRequest) {
  const goalJson = driverGoalJson(session.goal)
  switch (request.operation) {
    case "help": {
      const response = await toolkit.help()
      return response.ok ? { ...response, result: { ...response.result, usage: SESSION_HELP_USAGE } } : response
    }
    case "status": {
      const response = await toolkit.status()
      if (!response.ok) return response
      const binding = { cwd: session.cwd, sessionId: session.sessionID, goalStoreKey: `goal:${session.sessionID}` }
      const driver = driverRelationOf(response.result.plan, goalJson)
      return { ...response, result: { ...response.result, binding, driver } }
    }
    case "checkpoint": {
      const args = request.args
      if (args.printTemplate === true) return toolkit.checkpoint(args)
      // omo `snapshot()`처럼 주어진 값은 null이어도 그대로 엔진에 넘긴다. 값이 없을 때만 세션 goal을 쓴다.
      const codexGoalJson = args.codexGoalJson !== undefined ? args.codexGoalJson : goalJson
      return toolkit.checkpoint({ ...args, ...(codexGoalJson === undefined ? {} : { codexGoalJson }) })
    }
    case "record-review-blockers": {
      const codexGoalJson = request.args.codexGoalJson !== undefined ? request.args.codexGoalJson : goalJson
      if (codexGoalJson === undefined)
        throw new UlwLoopError("A driver goal snapshot is required.", "ULW_LOOP_ARGUMENT_MISSING")
      return toolkit.recordReviewBlockers({ ...request.args, codexGoalJson })
    }
    default:
      return toolkit.dispatch(request)
  }
}

/**
 * ulw-loop 작업 하나를 이 세션의 계획에 실행한다. 결과는 omo SDK와 같은 envelope(`ok`, `operation`, `result`, `nextActions`, `warnings?`)이다.
 * 실패도 envelope로 돌려준다(omo SDK처럼 던지지 않는다). omo `invoke`처럼 세션 묶기(`bind`)가 실패해도 실패 envelope이다.
 */
export async function runUlwLoop(
  bind: () => Promise<UlwLoopSession>,
  request: UlwLoopRequest,
): Promise<ToolkitDispatchResponse> {
  try {
    const session = await bind()
    const toolkit = createAgentToolkit({ cwd: session.cwd, sessionId: session.sessionID, surface: "omo-senpi" })
    // OpenCode는 도구 JSON Schema(operation enum, args object)를 execute 전에 검사한다. 각 작업의 인자는 엔진이 검사한다.
    const dispatch = { operation: request.operation, args: request.args ?? {} } as ToolkitDispatchRequest
    return await run(toolkit, session, dispatch)
  } catch (error) {
    return failure(request.operation, error) as ToolkitDispatchResponse
  }
}
