// omo `packages/omo-senpi/src/components/ulw-execute-continuation/index.ts`(oh-my-openagent 573e7885f6)를 옮겼다. 바꾼 점(자세한 내용은
// docs/senpi-parity.md의 "ulw-execute 계속 진행"):
// - senpi `agent_end`(기록)·`agent_settled`(판단) 대신 opencode `experimental.idle` 훅에서 판단한다. opencode는 중단·실패 뒤에 이 훅을
//   부르지 않는다. 그래서 omo의 종료 결과 검사(`agent-end-eligibility.ts`의 `readAgentEndOutcome`)는 없다.
// - 넣는 방법은 omo의 idle-injection coordinator(`boulder-continuation`, `display: false`) 대신 synthetic 메시지이다. 메시지는 대화에
//   보인다. goal 계속 진행과 따로 넣는다(ulw-loop 오너 결정 Q1). 같은 세션의 ulw-loop 계속 진행은 Boulder 작업이 있으면 넣지 않는다
//   (`src/ulw-loop/continuation.ts`). 이것이 coordinator의 우선순위(`boulder-continuation` 3, `ulw-continuation` 4)를 대신한다.
// - 끝나지 않은 task 자식이 있으면 넣지 않는다(`hasLiveChildren`). 자식이 끝나면 opencode 코어가 부모를 깨우고 다음 idle에서 다시 판단한다.
// - idle 처리기는 세션을 읽는 `await`가 있다. 그 사이에 사용자 프롬프트나 중단이 오면 넣지 않는다(세대 검사 `src/session-epoch.ts`, omo dev
//   `317a82c6de`의 ulw-loop `stale-epoch`와 같은 보호). omo의 처리기는 동기라 이 창이 없다.
// - senpi `input`의 `streamingBehavior` 대신 세션의 `time.busy`·`time.idle`로 실행 중을 판단한다(ulw-loop N3).
// - Boulder 파일은 `.opencode-omo/boulder.json`, 세션 키는 `opencode:<sessionID>`이다(`src/boulder/state.ts`).
// - 실행 완료 기록(`run-completion.ts`, `markRunCompleted`)은 옮기지 않았다(ulw-loop 오너 결정 Q2).
// 상태 저장(AGENTS.md 규칙 3): omo는 연속 횟수와 마지막 서명을 메모리에 둔다. 여기서도 세션별 메모리 Map이고 세션을 지우면 지운다.
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { findContinuableBoulderWork, type PlanChecklist } from "../boulder/state.ts"
import { safeHook, type Log, type Warn } from "../hooks.ts"
import { registerSessionEpochs } from "../session-epoch.ts"
import { running } from "../ulw-loop/continuation.ts"

const CONTINUATION_LIMIT = 8
export const STEERING_REMINDER = [
  "<omo-senpi-ulw-execute>",
  "An active ulw-execute work plan is present in this working directory.",
  "Before continuing, read `.opencode-omo/boulder.json` and the active plan file to determine what remains; use the ledger and plan as the source of truth.",
  "Continue the current work with evidence-bound execution; do not start unrelated work until every top-level checkbox is `- [x]`.",
  "</omo-senpi-ulw-execute>",
].join("\n")
/** synthetic 메시지의 `metadata.kind`이다. QA와 테스트가 goal·ulw-loop 계속 진행과 구별한다. */
export const CONTINUATION_KIND = "ulw-execute-continuation"

type Context = Pick<Plugin.Context, "event"> & {
  readonly session: Pick<Plugin.Context["session"], "get" | "hook" | "synthetic">
}

export type UlwExecuteContinuationDeps = {
  /** 이 세션의 자식 작업이 아직 끝나지 않았다(`src/task/surfaces.ts` `hasLiveChildren`). */
  readonly liveTasks: (sessionID: string) => boolean
  readonly warn: Warn
  readonly log: Log
}

type SessionState = { consecutiveContinuations: number; lastSignature: string | undefined }

export async function registerUlwExecuteContinuation(ctx: Context, deps: UlwExecuteContinuationDeps) {
  const epochs = await registerSessionEpochs(ctx, deps.warn)
  const states = new Map<string, SessionState>()
  const stateOf = (sessionID: string) => {
    const existing = states.get(sessionID)
    if (existing !== undefined) return existing
    const created: SessionState = { consecutiveContinuations: 0, lastSignature: undefined }
    states.set(sessionID, created)
    return created
  }
  const skipped = (reason: string, details: Readonly<Record<string, unknown>> = {}) =>
    deps.log(`omo-senpi ulw-execute-continuation skipped ${JSON.stringify({ reason, ...details })}`)

  await ctx.session.hook("experimental.idle", safeHook(deps.warn, async ({ sessionID }) => {
    const state = stateOf(sessionID)
    if (state.consecutiveContinuations >= CONTINUATION_LIMIT) {
      skipped("continuation-cap-reached", { count: state.consecutiveContinuations })
      return
    }
    const stale = epochs.begin(sessionID)
    const cwd = (await ctx.session.get({ sessionID })).location.directory
    // 세션을 읽는 동안 사용자 프롬프트나 중단이 왔다. 그러면 이 idle의 판단은 낡았다.
    if (stale()) {
      skipped("stale-epoch")
      return
    }
    const continuable = findContinuableBoulderWork(cwd, sessionID)
    if (continuable === null) {
      state.lastSignature = undefined
      skipped("not-continuable")
      return
    }
    // 이 확인은 상한과 서명을 쓰기 전에 한다. 자식을 기다리는 idle은 계속 진행 한 번으로 세지 않는다.
    if (deps.liveTasks(sessionID)) {
      skipped("task-children-running")
      return
    }
    const { work, planPath, checklist } = continuable
    const signature = `${work.work_id}:${work.updated_at ?? work.started_at}:${checklist.completed}/${checklist.total}`
    if (state.lastSignature === signature) {
      skipped("stale-signature")
      return
    }
    state.lastSignature = signature
    state.consecutiveContinuations += 1
    await ctx.session.synthetic({
      sessionID,
      text: renderDirective({
        planName: work.plan_name,
        planPath,
        boulderPath: join(cwd, ".opencode-omo", "boulder.json"),
        ledgerPath: join(cwd, ".opencode-omo", "ulw-execute", "ledger.jsonl"),
        checklist,
        worktreePath: work.worktree_path ?? null,
        sessionId: `opencode:${sessionID}`,
      }),
      metadata: { source: "opencode-omo-plugin", kind: CONTINUATION_KIND },
    })
  }))

  // omo `input`(사용자 입력)이다. opencode `prompt` 훅은 사용자 프롬프트에서만 돈다. synthetic 메시지는 이 훅을 지나지 않는다.
  await ctx.session.hook("prompt", safeHook(deps.warn, async ({ sessionID, prompt }) => {
    const state = stateOf(sessionID)
    state.consecutiveContinuations = 0
    state.lastSignature = undefined
    const info = await ctx.session.get({ sessionID })
    if (!running(info.time)) return
    if (findContinuableBoulderWork(info.location.directory, sessionID) === null) return
    prompt.text = `${prompt.text}\n\n${STEERING_REMINDER}`
  }))

  const events = ctx.event.subscribe({ types: ["session.deleted"] })
  void safeHook(deps.warn, async () => {
    for await (const event of events) states.delete(event.data.sessionID)
  })()
}

type DirectiveState = {
  readonly planName: string
  readonly planPath: string
  readonly boulderPath: string
  readonly ledgerPath: string
  readonly checklist: PlanChecklist
  readonly worktreePath: string | null
  readonly sessionId: string
}

/** omo `renderDirective`이다. senpi `task` 도구는 플러그인 `task` 도구, `.omo/`는 `.opencode-omo/`이다. */
export function renderDirective(state: DirectiveState): string {
  const worktreeBlock =
    state.worktreePath === null
      ? ""
      : `\n- Worktree: \`${state.worktreePath}\` (all edits, tests, and commands run inside this directory)`
  const nextLabel = state.checklist.nextTaskLabel ?? "none (final gate pending)"
  const finalGateHint =
    state.checklist.remaining === 0
      ? "\nAll top-level checkboxes are complete. Run the Final Verification Wave and mark the boulder work completed."
      : ""

  return [
    "<omo-senpi-ulw-execute-continuation>",
    "You are mid-flight on a ulw-execute work plan; this turn is an automatic continuation. Do NOT ask whether to continue: the contract is auto-continue until every top-level checkbox is `- [x]`.",
    "",
    "# State",
    "",
    `- Plan: \`${state.planName}\``,
    `- Plan file: \`${state.planPath}\``,
    `- Boulder state: \`${state.boulderPath}\``,
    `- Remaining top-level checkboxes: ${state.checklist.remaining} of ${state.checklist.total}`,
    `- [Status: ${state.checklist.completed}/${state.checklist.total}, next: ${nextLabel}]`,
    `- Ledger: \`${state.ledgerPath}\``,
    `- Your session id in boulder.json: ${state.sessionId}`,
    `${worktreeBlock}`,
    "",
    "# What to do this turn",
    "",
    "1. Read the plan file AND the ledger first: they are the only sources of truth for what remains and what evidence exists; do not trust your memory of prior turns.",
    `2. When the remaining count is \`0\`, skip checkbox execution and perform the Final gate now. Otherwise, pick the FIRST unchecked top-level checkbox in \`## TODOs\` or \`## Final Verification Wave\`.${finalGateHint}`,
    "3. Apply the checkbox's tier and verify with real-surface evidence. Decompose and dispatch sub-tasks in parallel via the `task` tool when safe.",
    "4. Honor the delivery mode recorded in the goal/ledger at session start: `--make-pr` finishes through the task-owned worktree and an opened PR, then hands off with the PR URL; `--ship` keeps working until that PR is MERGED, then removes the worktree and syncs `.opencode-omo/` state back.",
    "5. After verification, apply the checkbox, append a durable evidence record to the ledger, and continue.",
    "</omo-senpi-ulw-execute-continuation>",
  ].join("\n")
}
