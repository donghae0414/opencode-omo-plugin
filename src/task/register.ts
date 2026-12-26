// omo packages/senpi-task/src/tools/task/tool.ts (oh-my-openagent 26b30fd7af)의 `task` 도구를 opencode 도구로 등록한다.
// 자식 실행은 workflow와 같은 어댑터(TaskManager)가 한다. 그래서 모델별 slot과 라우터를 workflow 노드와 같이 쓴다.
import type { Plugin } from "@opencode/plugin"
import { safeHook, type Warn } from "../hooks"
import type { SkillResolution } from "../workflow/engine/tools/task/types"
import { normalizeTaskToolArguments } from "./arguments"
import { buildTaskToolDescription, TASK_TOOL_DESCRIPTION, taskAgentNames } from "./description"
import type { SessionContext } from "@opencode/plugin/promise/session"
import type { CategorySettings } from "../options"
import { runTaskTool, type TaskToolDeps } from "./execute"
import { TaskToolParams, type TaskToolInput } from "./params"
import type { OpencodeTaskManager } from "../workflow/adapter/types"
import type { TaskLookup } from "../workflow/engine/steering/scope-resolver"
import { runTaskSend, TASK_SEND_DESCRIPTION, TASK_SEND_TOOL_NAME, TaskSendParams, type TaskSendInput } from "./send"
import { forgetStatusReads, runTaskOutput, TASK_OUTPUT_DESCRIPTION, TASK_OUTPUT_TOOL_NAME, TaskOutputParams, type TaskOutputInput,
  type TranscriptReader } from "./output"
import { CORE_CANCEL_TOOL_NAME, coreCancelRefusal, runTaskCancel, TASK_CANCEL_DESCRIPTION, TASK_CANCEL_TOOL_NAME, TaskCancelParams,
  type TaskCancelInput } from "./cancel"

export const TASK_TOOL_NAME = "task"

type Context = {
  readonly tool: Pick<Plugin.Context["tool"], "transform" | "hook">
  readonly permission: Pick<Plugin.Context["permission"], "assert">
  readonly agent: Pick<Plugin.Context["agent"], "list">
  readonly session: Pick<Plugin.Context["session"], "hook">
  readonly location: { readonly directory: string }
}

export async function registerTaskTool(ctx: Context, deps: {
  readonly manager: TaskToolDeps["manager"]
  readonly loadSkills: (names: readonly string[]) => Promise<SkillResolution>
  readonly categories: Readonly<Record<string, CategorySettings>>
  readonly warn: Warn
}) {
  await ctx.tool.transform((editor) => {
    editor.add({
      name: TASK_TOOL_NAME,
      description: TASK_TOOL_DESCRIPTION,
      input: TaskToolParams,
      output: { type: "object", additionalProperties: true },
      // omo `task`처럼 모델이 바로 부르는 도구이다. 그래서 Code Mode 밖에 둔다.
      options: { codemode: false },
      async execute(input, context) {
        // opencode는 실행 전에 도구의 JSON Schema로 입력을 검사한다. 정규화는 아래 `execute.before` 훅이 그 전에 했다.
        const { text, details } = await runTaskTool({
          ...deps,
          // opencode 코어 `subagent` 도구의 `Permission.invocation(context)`와 같은 입력이다. 호출한 에이전트를 넘겨야 큐레이션 에이전트의
          // 거부가 적용된다(실측 M5).
          assertSpawn: (target) => ctx.permission.assert({
            sessionID: context.sessionID, agent: context.agent, action: "subagent", resources: [target], save: [target],
            source: { type: "tool", messageID: context.messageID, id: context.id },
          }),
        }, input as TaskToolInput, { sessionID: context.sessionID, signal: context.signal, progress: context.progress })
        // TUI는 `task`를 코어 `subagent` 줄로 그리고 metadata의 `sessionID`로 자식 세션을 연다. 웹 UI는 task를 일반 도구 카드로 그린다.
        return { content: text, output: details, metadata: details }
      },
    })
  })
  await ctx.tool.hook("execute.before", (event) => {
    if (event.tool === TASK_TOOL_NAME) event.input = normalizeTaskToolArguments(event.input)
  })
  // omo는 도구 설명 끝에 로드된 에이전트와 category 목록을 둔다. opencode의 에이전트 목록은 설정을 다시 읽으면 바뀌고, 목록은 호출한
  // 에이전트의 규칙에 따라 다르다. 그래서 모델 요청마다 그때의 목록으로 설명을 만든다(E2E E130).
  const describe = safeHook(deps.warn, async (event: Pick<SessionContext, "agent" | "tools">) => {
    const tool = event.tools[TASK_TOOL_NAME]
    if (tool === undefined) return
    const { data } = await ctx.agent.list({ location: { directory: ctx.location.directory } })
    tool.description = buildTaskToolDescription(taskAgentNames(data, event.agent), deps.categories)
  })
  await ctx.session.hook("context", describe)
  await ctx.session.hook("compaction", describe)
  await ctx.session.hook("generate", describe)
}

/**
 * omo `task_send`, `task_output`, `task_cancel`을 등록한다. 세 도구 모두 부르는 세션(`sessionID`)의 자식만 다룬다(omo의 caller scope).
 * 세 도구 모두 `task`처럼 모델이 바로 부른다. omo에서 `task_cancel`은 검색으로 찾는 드문 도구이지만, opencode Code Mode 안의 도구는
 * 스크립트에 `output`만 돌려주어 omo 결과 문장이 모델에 가지 않는다(실측 E126 첫 실행).
 */
export async function registerTaskControlTools(ctx: Pick<Plugin.Context, "tool" | "event">, deps: {
  readonly manager: Pick<OpencodeTaskManager, "sendToTask" | "cancelTask" | "list" | "get">
  readonly lookup: TaskLookup
  readonly readTranscript: TranscriptReader
  readonly disabled: ReadonlySet<string>
  readonly warn: Warn
}) {
  // omo `createTaskOutputTool`의 상태 읽기 기록이다. omo처럼 메모리에만 두고 1024개까지 오래된 것부터 지운다.
  // omo는 받아들인 압축 뒤에 그 세션의 기록을 지운다(omo-senpi event-bridge.ts `session_compact`). 압축 뒤의 모델은 앞서 읽은 상태 보기를
  // 모르기 때문이다. 그래서 성공한 압축(`session.compaction.ended`)과 세션 삭제 때 그 세션의 기록을 지운다. 실패한 압축은 지우지 않는다.
  const statusReads = new Map<string, string>()
  const events = ctx.event.subscribe({ types: ["session.compaction.ended", "session.deleted"] })
  void safeHook(deps.warn, async () => {
    for await (const event of events) forgetStatusReads(statusReads, event.data.sessionID)
  })()
  await ctx.tool.transform((editor) => {
    if (!deps.disabled.has(TASK_SEND_TOOL_NAME)) editor.add({
      name: TASK_SEND_TOOL_NAME, description: TASK_SEND_DESCRIPTION, input: TaskSendParams,
      output: { type: "object", additionalProperties: true }, options: { codemode: false },
      async execute(input, context) {
        const { text, details } = await runTaskSend(deps.manager, input as TaskSendInput, context.sessionID, context.signal)
        return { content: text, output: details, metadata: details }
      },
    })
    if (!deps.disabled.has(TASK_OUTPUT_TOOL_NAME)) editor.add({
      name: TASK_OUTPUT_TOOL_NAME, description: TASK_OUTPUT_DESCRIPTION, input: TaskOutputParams,
      output: { type: "object", additionalProperties: true }, options: { codemode: false },
      async execute(input, context) {
        const { text, details } = await runTaskOutput(deps, input as TaskOutputInput, context.sessionID, statusReads)
        return { content: text, output: details, metadata: details }
      },
    })
    if (!deps.disabled.has(TASK_CANCEL_TOOL_NAME)) editor.add({
      name: TASK_CANCEL_TOOL_NAME, description: TASK_CANCEL_DESCRIPTION, input: TaskCancelParams,
      output: { type: "object", additionalProperties: true }, options: { codemode: false },
      async execute(input, context) {
        const { text, details } = await runTaskCancel(deps.manager, input as TaskCancelInput, context.sessionID)
        return { content: text, output: details, metadata: details }
      },
    })
  })
  // task 자식은 task 기록을 거쳐서만 멈춘다. 훅이 던진 오류는 그 호출만 실패시키고 모델에 도구 오류로 보인다(E2E E137).
  await ctx.tool.hook("execute.before", (event) => {
    if (event.tool !== CORE_CANCEL_TOOL_NAME) return
    const refusal = coreCancelRefusal(deps.lookup, event.input)
    if (refusal !== undefined) throw new Error(refusal)
  })
}
