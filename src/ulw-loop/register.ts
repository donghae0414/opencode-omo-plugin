import type { Plugin } from "@opencode/plugin"
import type { GoalStore } from "../goal/store.ts"
import type { Log, Warn } from "../hooks.ts"
import { sweepExpiredEvidence } from "./engine/evidence-retention.js"
import { ULW_LOOP_OPERATIONS } from "./engine/sdk.js"
import { ULW_LOOP_TOOL_NAME, runUlwLoop } from "./toolkit.ts"

// omo는 모델이 JS eval 셀에서 SDK(`agentToolkit.<method>(args)`)를 부른다. opencode Code Mode에는 플러그인이 모듈을 더할 곳이 없다. 그래서
// 같은 작업을 도구 하나로 둔다(오너 결정 L1). 도구는 Code Mode `execute` 안에서도 부를 수 있다.
const DESCRIPTION = `Run one ulw-loop operation on this session's plan (\`.opencode-omo/ulw-loop/<sessionID>/\`) and return the envelope { ok, operation, result, nextActions, warnings? }; a failure returns { ok: false, operation, error: { code, message } }.
Operations: ${ULW_LOOP_OPERATIONS.join(", ")}. Call { operation: "help" } for every operation's argument fields.
The plan binds to the calling session and its directory. checkpoint and record-review-blockers take the driver goal snapshot from this session's goal (get_goal) unless args.codexGoalJson is given.`

type Context = Pick<Plugin.Context, "tool" | "event"> & { readonly session: Pick<Plugin.Context["session"], "get"> }

export type UlwLoopDeps = {
  readonly store: Pick<GoalStore, "get">
  /** 세션 시작 때 이보다 오래된 `.opencode-omo/evidence/` 폴더를 지운다. 0이면 지우지 않는다. */
  readonly evidenceRetentionDays: number
  readonly now: () => number
  readonly warn: Warn
  readonly log: Log
}

export async function registerUlwLoop(ctx: Context, deps: UlwLoopDeps) {
  await ctx.tool.transform((editor) => {
    editor.add({
      name: ULW_LOOP_TOOL_NAME,
      description: DESCRIPTION,
      input: {
        type: "object",
        required: ["operation"],
        properties: {
          operation: { type: "string", enum: [...ULW_LOOP_OPERATIONS], description: "The ulw-loop operation to run." },
          args: { type: "object", description: "The operation's arguments, as listed by { operation: \"help\" }." },
        },
        additionalProperties: false,
      },
      async execute(input, { sessionID }) {
        // OpenCode는 execute 전에 JSON Schema를 검사한다. Promise 바인딩은 input을 unknown으로 준다.
        const request = input as { readonly operation: string; readonly args?: unknown }
        const info = await ctx.session.get({ sessionID })
        const response = await runUlwLoop(
          { cwd: info.location.directory, sessionID, goal: await deps.store.get(sessionID) },
          request,
        )
        // Code Mode 프로그램은 metadata를 받는다(E101 실측). 그래서 직접 호출의 본문과 같은 envelope를 둔다.
        return { content: JSON.stringify(response, null, 2), metadata: response }
      },
    })
  })
  if (deps.evidenceRetentionDays > 0) registerEvidenceRetention(ctx, deps)
}

// omo `packages/omo-senpi/src/components/evidence-retention/index.ts`(oh-my-openagent 573e7885f6)를 옮겼다. 바꾼 점: senpi `session_start`(첫
// 화면 뒤로 미룸) 대신 opencode `session.created` 이벤트에서 그 세션의 디렉터리를 정리한다. 이벤트 처리는 요청 경로 밖에서 돈다. 보존 일수는 omo
// 설정 `evidence.retention_days` 대신 플러그인 옵션 `evidence_retention_days`이다.
function registerEvidenceRetention(ctx: Pick<Plugin.Context, "event">, deps: UlwLoopDeps) {
  const retentionDays = deps.evidenceRetentionDays
  const sweep = (cwd: string) => {
    const { removed, failed } = sweepExpiredEvidence(cwd, { retentionDays, now: deps.now() })
    if (removed.length > 0) deps.log(`evidence retention removed expired folders (${retentionDays} days): ${removed.join(", ")}`)
    if (failed.length > 0)
      deps.warn(new Error(`evidence retention could not remove folders: ${failed.map((item) => `${item.path} (${item.message})`).join(", ")}`))
  }
  const events = ctx.event.subscribe({ types: ["session.created"] })
  void (async () => {
    for await (const event of events) {
      try {
        sweep(event.data.location.directory)
      } catch (error) {
        deps.warn(error)
      }
    }
  })().catch(deps.warn)
}
