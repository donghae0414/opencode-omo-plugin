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
        properties: { sessionID: text, variant: { enum: ["info", "warning"] }, title: text, message: text, kind: { enum: ["search", "dag", "tasks"] } },
      },
    },
  },
})

/** omo side panel `PanelChildStatus`이다(`src/task/surfaces.ts`). */
export const TASK_CHILD_STATUSES = ["queued", "running", "resuming", "ending", "finished", "failed", "cancelled"] as const
export type TaskChildStatus = (typeof TASK_CHILD_STATUSES)[number]

/** sidebar task 기록 칸의 자식 하나이다(omo side panel `PanelChild`). 시각은 epoch 밀리초이다. */
export type TaskChild = {
  readonly id: string
  readonly name: string
  readonly category?: string
  readonly model?: string
  readonly status: TaskChildStatus
  readonly parkedReason?: string
  readonly host?: string
  readonly startedAt: number
  readonly finishedAt?: number
  readonly turns?: number
  readonly tokens?: number
  readonly cost?: number
}

/** `/task-kill` 선택지 하나이다. `title`은 omo `killOption`의 문장이다. */
export type TaskKillOption = { readonly taskId: string; readonly title: string }

const number = { type: "number" } as const
const sessionInput = { type: "object", required: ["sessionID"], properties: { sessionID: text } } as const
const taskInput = { type: "object", required: ["sessionID", "taskId"], properties: { sessionID: text, taskId: text } } as const

/**
 * `/task-kill`과 sidebar의 task 기록 칸이 쓰는 RPC이다. 모든 메서드는 `sessionID` 세션의 자식만 다룬다.
 * - `children`: 기록 칸의 자식(omo `panelChildrenFromRecords`).
 * - `cancellable`, `cancel`: omo `/task-kill`의 선택지와 취소이다. `cancel`의 `text`는 TUI가 보이는 알림이다.
 * - `output`: 자식 하나의 전체 기록(omo `readChildOutput`, `task_output` full과 같은 형식).
 * - 사건 `changed`: 그 세션의 자식 기록이 바뀌었다. TUI는 `children`을 다시 부른다.
 */
export const taskRpc = Rpc.define({
  id: "opencode-omo-plugin-task",
  methods: {
    children: {
      input: sessionInput,
      output: {
        type: "object",
        required: ["children"],
        properties: {
          children: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "name", "status", "startedAt"],
              properties: {
                id: text, name: text, category: text, model: text, status: { enum: TASK_CHILD_STATUSES }, parkedReason: text,
                host: text, startedAt: number, finishedAt: number, turns: number, tokens: number, cost: number,
              },
            },
          },
        },
      },
    },
    cancellable: {
      input: sessionInput,
      output: {
        type: "object",
        required: ["tasks"],
        properties: {
          tasks: { type: "array", items: { type: "object", required: ["taskId", "title"], properties: { taskId: text, title: text } } },
        },
      },
    },
    cancel: {
      input: taskInput,
      output: { type: "object", required: ["text"], properties: { text } },
    },
    output: {
      input: taskInput,
      output: { type: "object", required: ["text", "truncated"], properties: { text, truncated: { type: "boolean" } } },
    },
  },
  events: {
    changed: { schema: sessionInput },
  },
})

/** TUI footer의 ulw-loop 줄이다. `active`이면 omo처럼 `⚡ <spinner> ultraworking`을 보인다(계획이 활성이고 goal이 active). */
export type UlwLoopStatus = { readonly active: boolean }

/**
 * TUI footer의 ulw-loop 줄이 읽는 RPC이다. `ulw_loop` 옵션이 false이면 등록하지 않는다(omo `omo-senpi-ulw-loop-disabled`).
 * - `status`: 지금 상태를 읽는다(omo `session_start`의 상태 읽기).
 * - 사건 `changed`: 그 세션의 `active`가 바뀌었다.
 */
export const ulwLoopRpc = Rpc.define({
  id: "opencode-omo-plugin-ulw-loop",
  methods: {
    status: {
      input: sessionInput,
      output: { type: "object", required: ["active"], properties: { active: { type: "boolean" } } },
    },
  },
  events: {
    changed: {
      schema: { type: "object", required: ["sessionID", "active"], properties: { sessionID: text, active: { type: "boolean" } } },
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
