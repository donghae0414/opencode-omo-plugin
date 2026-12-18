import { Rpc } from "@opencode/plugin"
import { GOAL_STATUS_VALUES } from "./goal/types.ts"
import type { GoalStatus } from "./goal/types.ts"
import type { TodoPhase } from "./todo/state.ts"

export type GoalSnapshot = {
  readonly id: string
  readonly objective: string
  readonly status: GoalStatus
  readonly reason?: string
}

export type TodoSnapshot = {
  readonly phases: TodoPhase[]
  readonly rev: number
  readonly goal: GoalSnapshot | null
  readonly builtinGoalEnabled: boolean
}

const text = { type: "string" } as const
const snapshot = {
  phases: {
    type: "array",
    items: {
      type: "object",
      required: ["name", "tasks"],
      properties: {
        name: text,
        tasks: {
          type: "array",
          items: {
            type: "object",
            required: ["content", "status"],
            properties: {
              content: text,
              status: { enum: ["pending", "in_progress", "completed", "abandoned"] },
            },
          },
        },
      },
    },
  },
  rev: { type: "integer", minimum: 0 },
  goal: {
    anyOf: [
      { type: "null" },
      {
        type: "object",
        required: ["id", "objective", "status"],
        properties: { id: text, objective: text, status: { enum: GOAL_STATUS_VALUES }, reason: text },
      },
    ],
  },
  builtinGoalEnabled: { type: "boolean" },
} as const

export const todoRpc = Rpc.define({
  id: "opencode-omo-plugin",
  methods: {
    get: {
      input: { type: "object", required: ["sessionID"], properties: { sessionID: text } },
      output: {
        type: "object",
        required: ["phases", "rev", "goal", "builtinGoalEnabled"],
        properties: snapshot,
      },
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        required: ["sessionID", "phases", "rev", "goal", "builtinGoalEnabled"],
        properties: { sessionID: text, ...snapshot },
      },
    },
    notice: {
      schema: {
        type: "object",
        required: ["sessionID", "variant", "title", "message"],
        properties: { sessionID: text, variant: { enum: ["info", "warning"] }, title: text, message: text, kind: { enum: ["search", "dag"] } },
      },
    },
  },
})

/** 세션의 살아 있는 workflow run마다 omo 머리 줄 하나이다(`src/workflow/status-rows.ts`). run이 없으면 비어 있다. */
export type WorkflowStatus = { readonly rows: string[] }

const rows = { type: "array", items: text } as const

/**
 * TUI가 세션을 따라가는 동안 `status`를 다시 부르는 간격이다. 서버는 최근에 `status`를 부른 세션에서만 1초 갱신을 한다
 * (`src/workflow/status-feed.ts`).
 */
export const WORKFLOW_FOLLOW_HEARTBEAT_MS = 5_000

/** TUI footer의 workflow 줄이 읽는 RPC이다. workflow runtime이 있는 서버만 등록한다. omo `omo.dag.*` RPC는 옮기지 않았다(결정 Q7). */
export const workflowRpc = Rpc.define({
  id: "opencode-omo-plugin-workflow",
  methods: {
    status: {
      input: { type: "object", required: ["sessionID"], properties: { sessionID: text } },
      output: { type: "object", required: ["rows"], properties: { rows } },
    },
  },
  events: {
    changed: {
      schema: { type: "object", required: ["sessionID", "rows"], properties: { sessionID: text, rows } },
    },
  },
})
