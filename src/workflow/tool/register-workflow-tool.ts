// omo packages/omo-senpi/src/components/task/register-workflow-tool.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
import type { Plugin } from "@opencode/plugin"
import { PLAN_REVIEWER } from "../../plan-gate/review-contract"
import { AGENT_INTERACTION_POLICIES } from "../engine/agents/interaction-policy"
import { DagNodeControlError } from "../engine/dag/node-control-context"
import type { DagRuntime } from "../runtime/dag-runtime"
import { DAG_TOOL_DESCRIPTION, DagToolParams, runDagTool, WORKFLOW_TOOL_NAME, type DagToolInput } from "./dag-tool"

export async function registerDagTool(tool: Plugin.Context["tool"], runtime: DagRuntime, refreshSkills: () => Promise<void>) {
  await tool.transform((editor) => {
    editor.add({
      name: WORKFLOW_TOOL_NAME,
      description: DAG_TOOL_DESCRIPTION,
      input: DagToolParams,
      output: { type: "object", additionalProperties: true },
      async execute(input, { sessionID }) {
        // opencode는 실행 전에 도구의 JSON Schema로 입력을 검사한다.
        const params = input as DagToolInput
        if ((params.action === "start" || params.action === "amend") && params.definition?.nodes.some((node) => node.load_skills?.length)) {
          await refreshSkills()
        }
        const { content, details } = await runDagTool({
          manager: runtime.manager,
          parentSessionId: () => sessionID,
          rootSessionId: () => sessionID,
          wait: runtime.wait,
          cancel: (runId, reason) => runtime.cancel(sessionID, runId, reason),
          cancelNode: (runId, nodeId) => runtime.cancelNode(sessionID, runId, nodeId),
          retry: (runId, nodeIds, options) => runtime.retry(sessionID, runId, nodeIds, options),
          send: (runId, nodeId, message) => {
            const node = runtime.manager.snapshot(runId, sessionID).nodes.find((entry) => entry.id === nodeId)
            if (node?.route.kind === "agent" && node.route.agent === PLAN_REVIEWER) {
              throw new DagNodeControlError({ code: "node_not_continuable", message: AGENT_INTERACTION_POLICIES[PLAN_REVIEWER].sendDenialReminder, runId, nodeIds: [node.id] })
            }
            return runtime.send(sessionID, runId, nodeId, message)
          },
          amend: (runId, definition) => runtime.amend(sessionID, runId, definition),
          guide: (runId, command) => runtime.guide(sessionID, runId, command),
          childRecord: runtime.taskRecord,
        }, params)
        return { content, output: details, metadata: details }
      },
    })
  })
}
