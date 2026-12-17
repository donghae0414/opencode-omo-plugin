import type { Plugin } from "@opencode/plugin"
import { safeHook, type Log, type Warn } from "../hooks"
import type { Settings } from "../options"
import type { SkillInvocationState } from "../plan-gate/guard"
import { BUNDLED_SKILLS, readBundledSkill } from "../skills/register"
import { createWorkflowRoute } from "./runtime/opencode-route"
import { createWorkflowSessionPort } from "./adapter/opencode-sessions"
import { createOpencodeTaskManager } from "./adapter/task-manager"
import { resolveStateDir } from "./engine/store/state-dir"
import { createFsSkillLoader } from "./engine/tools/task/skills"
import { createDagRuntime } from "./runtime/dag-runtime"
import { createDagWake, DAG_WAKE_MESSAGE_TYPE } from "./runtime/dag-wake"
import { registerDagTool } from "./tool/register-workflow-tool"
import { WORKFLOW_TOOL_NAME } from "./tool/dag-tool"

type Dependencies = {
  readonly planStateFor: (sessionID: string) => Promise<SkillInvocationState>
  readonly warn: Warn
  readonly log: Log
}

export async function registerWorkflow(ctx: Plugin.Context, settings: Settings, deps: Dependencies) {
  const projectDir = ctx.location.directory
  const wake = createDagWake({
    warn: deps.warn,
    modelFor: async (sessionID) => (await ctx.session.get({ sessionID })).model?.id,
    async send({ sessionID, text, runId, seq, resume }) {
      try {
        await ctx.session.synthetic({ sessionID, id: `msg_workflow_${runId}_${seq}`, text, resume,
          metadata: { source: DAG_WAKE_MESSAGE_TYPE, runId, seq } })
      } catch (error) {
        if (error instanceof Error && "_tag" in error && error._tag === "Session.SyntheticConflictError") return
        throw error
      }
    },
  })
  const bundled = BUNDLED_SKILLS.map(readBundledSkill)
  let loadSkills = createFsSkillLoader({ catalog: bundled })
  // 스킬을 요청한 시작과 수정만 호스트 목록을 읽는다. 복구는 이전에 보관한 스냅샷을 쓴다.
  const refreshSkills = async () => {
    const listed = await ctx.skill.list({ location: ctx.location })
    loadSkills = createFsSkillLoader({ catalog: [...listed.data, ...bundled] })
  }
  const taskManager = createOpencodeTaskManager({
    sessions: createWorkflowSessionPort(ctx, deps.warn),
    stateDir: resolveStateDir({ project_dir: projectDir, task: settings.task }),
    route: createWorkflowRoute(ctx, { categories: settings.categories, planStateFor: deps.planStateFor }),
    defaultConcurrency: settings.task.default_concurrency,
    warn: deps.warn,
  })
  const logMessage = (message: string, context?: Readonly<Record<string, unknown>>) =>
    context === undefined ? message : `${message} ${JSON.stringify(context)}`
  const runtime = createDagRuntime({
    projectDir,
    settings: settings.task,
    taskManager,
    loadSkills: (names, cwd) => loadSkills(names, cwd),
    wake: wake.onRunEvent,
    logger: {
      info: (message, context) => deps.log(logMessage(message, context)),
      warn: (message, context) => { void deps.warn(new Error(logMessage(message, context))) },
      error: (message, context) => { void deps.warn(new Error(logMessage(message, context))) },
    },
  })
  try {
    await safeHook(deps.warn, async () => {
      await taskManager.recoverDropped()
      await runtime.recover()
    })()
    if (!settings.disabledTools.has(WORKFLOW_TOOL_NAME)) await registerDagTool(ctx.tool, runtime, refreshSkills)
  } catch (error) {
    runtime.dispose()
    taskManager.dispose()
    throw error
  }
  return async () => {
    try {
      await runtime.pauseForShutdown()
      await wake.drain()
    } finally {
      runtime.dispose()
      taskManager.dispose()
    }
  }
}
