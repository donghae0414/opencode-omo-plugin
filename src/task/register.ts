// omo packages/senpi-task/src/tools/task/tool.ts (oh-my-openagent 26b30fd7af)의 `task` 도구를 opencode 도구로 등록한다.
// 자식 실행은 workflow와 같은 어댑터(TaskManager)가 한다. 그래서 모델별 slot과 라우터를 workflow 노드와 같이 쓴다.
import type { Plugin } from "@opencode/plugin"
import type { SkillResolution } from "../workflow/engine/tools/task/types"
import { normalizeTaskToolArguments } from "./arguments"
import { TASK_TOOL_DESCRIPTION } from "./description"
import { runTaskTool, type TaskToolDeps } from "./execute"
import { TaskToolParams, type TaskToolInput } from "./params"

export const TASK_TOOL_NAME = "task"

type Context = Pick<Plugin.Context, "tool" | "permission">

export async function registerTaskTool(ctx: Context, deps: {
  readonly manager: TaskToolDeps["manager"]
  readonly loadSkills: (names: readonly string[]) => Promise<SkillResolution>
}) {
  await ctx.tool.transform((editor) => {
    editor.add({
      name: TASK_TOOL_NAME,
      description: TASK_TOOL_DESCRIPTION,
      input: TaskToolParams,
      output: { type: "object", additionalProperties: true },
      // omo `task`처럼 모델이 바로 부르는 도구이다. opencode 코어 `subagent`도 Code Mode 밖에 둔다.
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
        }, input as TaskToolInput, { sessionID: context.sessionID, signal: context.signal })
        return { content: text, output: details, metadata: details }
      },
    })
  })
  await ctx.tool.hook("execute.before", (event) => {
    if (event.tool === TASK_TOOL_NAME) event.input = normalizeTaskToolArguments(event.input)
  })
}
