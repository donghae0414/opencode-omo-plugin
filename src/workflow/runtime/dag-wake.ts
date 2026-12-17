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
}

export function createDagWake(host: WakeHost) {
  const delivered = new Map<string, number>()
  const pending = new Map<string, Promise<void>>()
  return {
    onRunEvent(run: Pick<DagRunRecordV1, "runId" | "name" | "parentSessionId">, event: DagWakeEvent) {
      if ((delivered.get(run.runId) ?? 0) >= event.seq) return
      delivered.set(run.runId, event.seq)
      const sessionID = run.parentSessionId
      const prior = pending.get(sessionID) ?? Promise.resolve()
      const queued = prior.then(async () => {
        const model = event.type === "dag.run.paused" ? undefined : await host.modelFor(sessionID)
        await host.send({ sessionID, text: wakeText(run.name, event, model), runId: run.runId, seq: event.seq,
          resume: event.type !== "dag.run.paused" || event.reason !== "session_shutdown" })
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
