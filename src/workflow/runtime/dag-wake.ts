// omo packages/omo-senpi/src/components/task/dag-wake.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
import type { DagNodeCounts, DagNodeError, DagRunEvent, DagRunRecordV1 } from "../engine/dag/index"

export const DAG_WAKE_MESSAGE_TYPE = "omo-senpi.dag-run"
type DagWakeStatus = "completed" | "failed" | "cancelled"

export type DagWakeEvent = Extract<DagRunEvent, {
  type: "dag.run.paused" | "dag.run.completed" | "dag.run.failed" | "dag.run.cancelled"
}>

type WakeHost = {
  readonly modelFor: (sessionID: string) => Promise<string | undefined>
  readonly send: (message: { readonly sessionID: string; readonly text: string; readonly runId: string; readonly seq: number; readonly resume: boolean }) => Promise<void>
  readonly warn: (error: unknown) => void | Promise<void>
  /** 부모 세션에 사용자 Stop이 있거나 run에 울타리가 있으면 true이다. 그때 깨우기는 기록에만 남고 턴을 시작하지 않는다. */
  readonly held: (sessionID: string, runId: string) => boolean
  /**
   * 사용자에게 바로 보이는 알림(TUI toast)이다. 사용자 Stop으로 멈춘 run의 깨우기는 다음 턴까지 모델에 가지 않으므로 같은 문장을
   * 사용자에게도 보인다(오너 결정). senpi는 이 알림이 없다.
   */
  readonly notify: (sessionID: string, text: string) => void
}

// 깨우기는 부모가 run 끝을 아는 유일한 길이다(결정 Q3). omo는 coordinator 버퍼가 주입을 잃지 않는다.
// 그래서 전송이 성공한 뒤에만 사건을 보낸 것으로 적는다. 실패하면 한 번 다시 보낸다. 그래도 실패한 사건은 같은 프로세스에서는 다시 오지 않고(runtime의 deliveredSeq), 재시작 뒤 durable 사건을 다시 읽을 때 보낸다.
const SEND_ATTEMPTS = 2

export function createDagWake(host: WakeHost) {
  const delivered = new Map<string, number>()
  const pending = new Map<string, Promise<void>>()
  const sent = (runId: string, seq: number) => (delivered.get(runId) ?? 0) >= seq
  return {
    onRunEvent(run: Pick<DagRunRecordV1, "runId" | "name" | "parentSessionId">, event: DagWakeEvent) {
      if (sent(run.runId, event.seq)) return
      const sessionID = run.parentSessionId
      const prior = pending.get(sessionID) ?? Promise.resolve()
      const queued = prior.then(async () => {
        if (sent(run.runId, event.seq)) return
        // 부모 모델은 지시문 하나만 고른다. 읽지 못하면 기본 지시문을 쓴다.
        const model = event.type === "dag.run.paused" ? undefined : await host.modelFor(sessionID).catch(async (error: unknown) => {
          await host.warn(error)
          return undefined
        })
        const message = { sessionID, text: wakeText(run.name, event, model), runId: run.runId, seq: event.seq,
          resume: !host.held(sessionID, run.runId) && (event.type !== "dag.run.paused" || event.reason !== "session_shutdown") }
        for (let attempt = 1; ; attempt++) {
          try {
            await host.send(message)
            break
          } catch (error) {
            if (attempt >= SEND_ATTEMPTS) throw error
          }
        }
        delivered.set(run.runId, Math.max(delivered.get(run.runId) ?? 0, event.seq))
        if (event.type === "dag.run.paused" && event.reason === "user_stop") host.notify(sessionID, message.text)
      }).catch(host.warn).finally(() => {
        if (pending.get(sessionID) === queued) pending.delete(sessionID)
      })
      pending.set(sessionID, queued)
    },
    async drain() { await Promise.allSettled(pending.values()) },
  }
}

function wakeText(name: string, event: DagWakeEvent, model: string | undefined): string {
  if (event.type === "dag.run.paused") {
    const cause = event.reason === undefined ? "" : ` (${event.reason})`
    return event.reason === "user_stop"
      ? `DAG "${name}" paused by your Stop. Resume the run to continue.`
      : `DAG "${name}" paused${cause}: it will resume when the session restarts.`
  }
  const status = event.type === "dag.run.completed" ? "completed" : event.type === "dag.run.failed" ? "failed" : "cancelled"
  const isAstra = /^gpt-6(?:\.2)?-astra(?:-(?:fast|ultrafast))?$/i.test(model ?? "")
  const directive = isAstra ? ASTRA_DAG_RUN_VERIFICATION_DIRECTIVE : DAG_VERIFICATION_DIRECTIVE
  return `${buildSummary(name, status, event.counts, event.type === "dag.run.failed" ? event.error : undefined)}\n\n${directive}`
}

function buildSummary(
  name: string,
  status: DagWakeStatus,
  counts: DagNodeCounts,
  firstFailure: DagNodeError | undefined,
): string {
  const summary = `DAG "${name}" ${status}: ${counts.completed} completed, ${counts.failed} failed, ${counts.cancelled} cancelled, ${counts.skipped} skipped (${counts.total} total)`
  if (firstFailure === undefined) return summary
  const node = firstFailure.nodeId === undefined ? "" : ` at ${firstFailure.nodeId}`
  return `${summary}. First failure${node} [${firstFailure.code}]: ${firstFailure.message}`
}

// omo packages/senpi-task/src/completion/dag-verification-directive.ts의 두 깨우기 지시문이다.
const DAG_VERIFICATION_DIRECTIVE = `DAG SUBAGENT COMPLETION - TREAT AS FALSE UNTIL YOU PROVE IT.
This completion arrived from a DAG subagent. Assume it overstated or fabricated its work. Its summary is a CLAIM, not evidence.
Before relying on this result you MUST, in order:
1. RECONSTRUCT the node's full work scope from its prompt: every deliverable, file, and check it owed.
2. READ the actual artifacts yourself - open every file it claims it changed, run the commands it claims pass. Transcripts and summaries prove NOTHING.
3. VERIFY each deliverable against that scope with your own eyes and your own tool calls - in BOTH directions: nothing owed is missing, and nothing beyond the scope was done. Over-engineering, drive-by refactors, and edits outside the prompt's scope are defects, not bonus work.
If ANY deliverable is missing, partial, or unproven, or the node drifted out of scope: send precise corrective instructions to THIS node (dag action "send" with this run_id and node_id; "retry" when it cannot be continued) and demand the fix WITH evidence: complete what is missing, revert what fell outside the scope. Loop until your own verification passes.
Work is done ONLY when you have verified it yourself.`

const ASTRA_DAG_RUN_VERIFICATION_DIRECTIVE = `DAG RUN COMPLETION.
The run's verification node owns the combined checks: read its output against the run's requirements and the node summaries above. A run without one gets a single pass of the checks its requirements name, run once. Rerun a check only when its output is missing, failing, or contradicts a requirement; correct incomplete or out-of-scope work through the affected node. Report unresolved failures or blockers.`
