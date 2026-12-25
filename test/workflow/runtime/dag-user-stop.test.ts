// omo packages/omo-senpi/src/components/task/dag-stop-integrated.test.ts (oh-my-openagent 26b30fd7af)의 "design 18"을
// opencode 어댑터, run-pause, 사용자 Stop 배선(`user-stop.ts`)에 맞췄다. omo는 senpi `session_hold_changed`로 Stop을 주고,
// 이 시험은 opencode 사건(`session.execution.interrupted`, reason `user`)과 `prompt` 훅으로 준다.
// 노드 세션은 실제 opencode serve에서 본 동작을 따르는 ControlledRunner이다(qa/workflow-observe.ts, qa/workflow-stop-observe.ts).
import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ServerEvent } from "../../helpers/fake-context.ts"
import { RESUME_NODE_PROMPT } from "../../../src/workflow/adapter/run-pause"
import { WORKFLOW_PROMPT_METADATA } from "../../../src/workflow/adapter/opencode-sessions"
import { createOpencodeTaskManager } from "../../../src/workflow/adapter/task-manager"
import { internalSessionMetadata } from "../../../src/internal-session"
import type { DagRunId, DagRunRecordV1 } from "../../../src/workflow/engine/dag/index"
import { AdmissionBarrier } from "../../../src/workflow/engine/pause/admission-barrier"
import { createDagRuntime } from "../../../src/workflow/runtime/dag-runtime"
import { createDagWake } from "../../../src/workflow/runtime/dag-wake"
import { createEngineRunPause } from "../../../src/workflow/runtime/engine-run-pause"
import { SESSION_HOLD_KEY_PREFIX, SessionHolds, type SessionHoldChange } from "../../../src/workflow/runtime/session-holds"
import { pauseRecorded, wireUserStop } from "../../../src/workflow/runtime/user-stop"
import { createFakeServerContext } from "../../helpers/fake-context"
import { completed, ControlledRunner } from "../engine/dag/__fixtures__/controlled-runner"
import { within } from "./dag-runtime-recovery.test-support"

const PARENT = "parent-1"
/** 다른 location의 세션이다. 그 location의 플러그인 인스턴스가 다룬다. */
const OTHER = "other-location"
const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close()
})

const interrupted = (sessionID: string) =>
  ({ type: "session.execution.interrupted", data: { sessionID, reason: "user" } }) as unknown as ServerEvent
const prompt = (sessionID: string, metadata?: Record<string, unknown>, messageID = "msg_user") =>
  ({ sessionID, messageID, prompt: { text: "continue please" }, delivery: "steer", metadata }) as never
const started = (sessionID: string) => ({ type: "session.execution.started", data: { sessionID } }) as unknown as ServerEvent
const delivered = (sessionID: string, inboxID = "msg_user") =>
  ({ type: "session.inbox.delivered", data: { sessionID, inboxID } }) as unknown as ServerEvent
/** 사람의 메시지이다. opencode는 `prompt` 훅을 부른 뒤 그 메시지를 inbox에 넣고, 실행이 그 메시지를 `session.inbox.delivered`로 받는다. */
async function send(host: ReturnType<typeof createFakeServerContext>, sessionID: string) {
  await host.fire("prompt", prompt(sessionID))
  await host.deliver(delivered(sessionID))
}

/** 한 서버 프로세스의 workflow이다. 같은 `host`(저장소)와 상태 디렉터리로 다시 열면 재시작이다. */
async function open(host: ReturnType<typeof createFakeServerContext>, stateDir: string, runner: ControlledRunner, concurrency = 4) {
  let changed = (_id: string, _change: SessionHoldChange): Promise<void> => Promise.resolve()
  const handled: { readonly change: SessionHoldChange["change"]; readonly done: Promise<void> }[] = []
  const holds = new SessionHolds(host.context.storage, (id, change) => {
    handled.push({ change: change.change, done: changed(id, change) })
  }, (error) => { throw error }, pauseRecorded(stateDir))
  await holds.load()
  const barrier = new AdmissionBarrier()
  const wakes: { readonly text: string; readonly resume: boolean }[] = []
  const toasts: string[] = []
  const wake = createDagWake({
    modelFor: async () => undefined,
    send: async (message) => { wakes.push({ text: message.text, resume: message.resume }) },
    warn: (error) => { throw error },
    held: (sessionID, runId) => holds.isHeld(sessionID) || holds.holdsWake(sessionID, { kind: "dag", id: runId }),
    notify: (_sessionID, text) => { toasts.push(text) },
  })
  const taskManager = createOpencodeTaskManager({
    stateDir, sessions: runner, defaultConcurrency: concurrency, maxDepth: 1, resumeChildren: true, agents: {}, barrier, holds, warn: (error) => { throw error },
    route: async (spec) => ({ agent: "test", prompt: "do " + spec.prompt }),
  })
  const runPause = createEngineRunPause({
    stateDir, barrier, manager: taskManager,
    holds: { getPauseState: (id) => holds.getPauseState(id), fenceRun: (id, ref) => holds.fence(id, ref) },
  })
  changed = (id, change) => runPause.bridgeFor(id).changed(id, change)
  const runtime = createDagRuntime({
    projectDir: stateDir, settings: { state_dir: stateDir }, taskManager, runPause, barrier, holds,
    wake: wake.onRunEvent, logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  })
  const recover = async () => {
    await taskManager.recoverDropped()
    await runtime.recover()
  }
  const stop = await wireUserStop(host.context, { stateDir, holds, runPause, sessions: runner, runtime, recover, warn: (error) => { throw error } })
  const close = async () => {
    stop()
    await wake.drain()
    await holds.settled()
    runtime.dispose()
    taskManager.dispose()
  }
  // Stop과 Resume은 hold 변경 처리기에서 기다리지 않고 시작한다. 시험은 그 처리기가 시작한 처리를 기다린다.
  const settled = (kind: SessionHoldChange["change"]) => {
    const entry = handled.findLast((item) => item.change === kind)
    if (entry === undefined) throw new Error(`no ${kind} change was handled`)
    return entry.done
  }
  const settledPause = () => settled("paused")
  const settledResume = () => settled("resumed")
  return { holds, runPause, runtime, taskManager, wakes, toasts, wake, close, settledPause, settledResume }
}

function world() {
  const host = createFakeServerContext()
  host.setSession(PARENT, { id: PARENT, location: { directory: host.context.location.directory } } as never)
  host.setSession(OTHER, { id: OTHER, location: { directory: "/elsewhere" } } as never)
  const stateDir = mkdtempSync(join(tmpdir(), "workflow-user-stop-"))
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }))
  return { host, stateDir }
}

async function stoppedOnB() {
  const { host, stateDir } = world()
  const runner = new ControlledRunner()
  const w = await open(host, stateDir, runner)
  cleanup.unshift(w.close)
  const started = await w.runtime.manager.start({
    parentSessionId: PARENT, rootSessionId: PARENT,
    definition: { key: "stop-three-nodes", name: "stop three nodes", nodes: [
      { id: "a", prompt: "a", category: "quick" },
      { id: "b", prompt: "b", category: "quick", dependsOn: ["a"] },
      { id: "c", prompt: "c", category: "quick", dependsOn: ["b"] },
    ] },
  })
  const runId = started.snapshot.runId as DagRunId
  await within(runner.whenStarted(1), "node a starts")
  runner.settle("a", completed("a"))
  await within(runner.whenStarted(2), "node b starts")
  const read = () => w.runtime.manager.record(runId, PARENT) as DagRunRecordV1
  const bTask = () => read().nodes.find((node) => node.id === "b")?.taskId ?? ""
  return { host, stateDir, runner, w, runId, read, bTask }
}

test("#given A done, B running and C queued #when the user stops the parent #then A is kept, B's session is interrupted and held, C never starts and the parent is not woken into a turn", async () => {
  const s = await stoppedOnB()
  const wakesBefore = s.w.wakes.length

  await s.host.deliver(interrupted(PARENT))
  await within(s.w.settledPause(), "the Stop")

  const record = s.read()
  expect(record.status).toBe("paused")
  expect(record.pause).toEqual({ reason: "user_stop", pauseSeq: 1 })
  expect(record.nodes.find((node) => node.id === "a")).toMatchObject({ state: "completed", output: "output:a" })
  expect(record.nodes.find((node) => node.id === "b")).toMatchObject({ state: "paused", taskId: s.bTask() })
  expect(record.nodes.find((node) => node.id === "c")?.taskId).toBeUndefined()
  expect(s.w.taskManager.get(s.bTask())).toMatchObject({ status: "paused", run_pause: { parent_session_id: PARENT, parent_pause_seq: 1 } })
  expect(s.runner.child("b").stops.aborted).toBe(1)
  expect(s.runner.startedSpecs).toHaveLength(2)
  expect(s.w.runPause.registry.require(PARENT).phase).toBe("applied")
  await s.w.wake.drain()
  expect(s.w.wakes.slice(wakesBefore)).toEqual([{ text: expect.stringContaining("paused by your Stop"), resume: false }])
  // 오너 결정: 모델에는 다음 턴에 가는 깨우기를 사용자에게는 바로 toast로 보인다.
  expect(s.w.toasts).toEqual([expect.stringContaining("paused by your Stop")])

  // 실측 E102: 멈춘 노드 세션도 실행을 시작할 수 있다. 어댑터는 그 실행을 다시 멈춘다.
  const stopped = s.runner.child("b").nextStop()
  await s.runner.selfResume("b")
  await within(stopped, "the paused node's new execution is interrupted")
  expect(s.runner.child("b").stops.aborted).toBe(2)
  expect(s.w.taskManager.get(s.bTask())?.status).toBe("paused")
})

test("#given a user-stopped run #when the user sends the parent a message #then B continues in its own session and the run completes", async () => {
  const s = await stoppedOnB()
  await s.host.deliver(interrupted(PARENT))
  await within(s.w.settledPause(), "the Stop")

  await send(s.host, PARENT)
  await within(s.w.settledResume(), "the Resume")

  expect(s.runner.child("b").prompts.at(-1)?.text).toBe(RESUME_NODE_PROMPT)
  expect(s.w.taskManager.get(s.bTask())?.status).toBe("running")
  expect(s.w.taskManager.get(s.bTask())?.run_pause).toBeUndefined()
  expect(s.read().status).toBe("running")
  expect(s.w.runPause.registry.require(PARENT).phase).toBe("resumed")
  s.runner.settle("b", completed("b"))
  await within(s.runner.whenStarted(3), "node c starts")
  s.runner.settle("c", completed("c"))
  const result = await within(s.w.runtime.wait(s.runId, PARENT), "the run")
  expect(result.status).toBe("completed")
  expect(s.runner.startedSpecs.map((spec) => spec.prompt)).toEqual(["do a", "do b", "do c"])
  // senpi `releaseAll("input")`: 사람의 입력은 Stop이 건 run 울타리도 푼다. 그래서 run 끝의 깨우기가 부모 턴을 시작한다.
  await s.w.wake.drain()
  expect(s.w.wakes.at(-1)).toEqual({ text: expect.stringContaining("completed"), resume: true })
  expect(s.w.holds.getPauseState(PARENT).holds).toEqual([])
})

test("#given a resumed run #when the holds are released #then the node's empty hold record leaves the storage, the parent's stays while its pause record does, and deleting the parent removes it with its pause record", async () => {
  const s = await stoppedOnB()
  await s.host.deliver(interrupted(PARENT))
  await within(s.w.settledPause(), "the Stop")
  const nodeSession = s.w.taskManager.get(s.bTask())?.child_session_id ?? ""
  await s.w.holds.settled()
  expect(await s.host.context.storage.get(SESSION_HOLD_KEY_PREFIX + nodeSession)).toBeDefined()

  await send(s.host, PARENT)
  await within(s.w.settledResume(), "the Resume")
  await s.w.holds.settled()
  expect(await s.host.context.storage.get(SESSION_HOLD_KEY_PREFIX + nodeSession)).toBeUndefined()
  // 부모의 멈춤 기록은 순번을 보므로, 빈 hold 기록도 그 순번과 함께 남는다.
  expect(await s.host.context.storage.get(SESSION_HOLD_KEY_PREFIX + PARENT)).toMatchObject({ holds: [] })

  expect(existsSync(join(s.stateDir, "pause", `${PARENT}.json`))).toBe(true)
  await s.host.deliver({ type: "session.deleted", data: { sessionID: PARENT } } as unknown as ServerEvent)
  await s.w.holds.settled()
  expect(await s.host.context.storage.get(SESSION_HOLD_KEY_PREFIX + PARENT)).toBeUndefined()
  // 오너 결정: 지운 세션은 Resume할 수 없으므로 멈춤 기록 파일도 지운다.
  expect(existsSync(join(s.stateDir, "pause", `${PARENT}.json`))).toBe(false)
  expect(s.w.holds.sessions()).not.toContain(PARENT)
})

test("#given a user-stopped run #when the parent session is deleted #then the run is cancelled, no hold record is left, and after a restart nothing is paused, prompted or woken", async () => {
  const s = await stoppedOnB()
  await s.host.deliver(interrupted(PARENT))
  await within(s.w.settledPause(), "the Stop")
  const nodeSession = s.w.taskManager.get(s.bTask())?.child_session_id ?? ""

  await s.host.context.session.remove({ sessionID: PARENT })
  await s.host.deliver({ type: "session.deleted", data: { sessionID: PARENT } } as unknown as ServerEvent)
  await s.w.holds.settled()

  // 오너 결정: 지운 부모는 Resume할 수 없으므로 그 부모의 run을 취소한다. omo는 부모 세션 삭제를 받지 않는다.
  expect(s.read().status).toBe("cancelled")
  expect(s.w.taskManager.get(s.bTask())?.status).not.toBe("paused")
  expect(await s.host.context.storage.get(SESSION_HOLD_KEY_PREFIX + nodeSession)).toBeUndefined()
  expect(s.w.holds.sessions()).toEqual([])
  expect(existsSync(join(s.stateDir, "pause", `${PARENT}.json`))).toBe(false)
  await s.w.wake.drain()
  const woken = s.w.wakes.length
  await s.w.close()
  cleanup.shift()
  s.runner.restart()

  const after = await open(s.host, s.stateDir, s.runner)
  cleanup.unshift(after.close)
  await after.holds.settled()
  await after.wake.drain()
  expect((after.runtime.manager.record(s.runId, PARENT) as DagRunRecordV1).status).toBe("cancelled")
  expect(after.holds.sessions()).toEqual([])
  expect((await s.host.context.storage.scan({ prefix: SESSION_HOLD_KEY_PREFIX })).entries).toEqual([])
  expect(s.runner.startedSpecs.map((spec) => spec.prompt)).toEqual(["do a", "do b"])
  expect(s.runner.child("b").prompts.at(-1)?.text).toBe("do b")
  expect(after.wakes).toEqual([])
  expect(s.w.wakes.length).toBe(woken)
})

test("#given a stopped session that no longer exists #when the server restarts #then its hold record and pause record are removed", async () => {
  const { host, stateDir } = world()
  const runner = new ControlledRunner()
  const w = await open(host, stateDir, runner)
  const GONE = "gone-session"
  w.holds.stamp(GONE)
  await within(w.settledPause(), "the Stop of the missing session")
  await w.close()
  expect(existsSync(join(stateDir, "pause", `${GONE}.json`))).toBe(true)

  const after = await open(host, stateDir, runner)
  cleanup.unshift(after.close)
  await after.holds.settled()
  expect(after.holds.sessions()).not.toContain(GONE)
  expect(await host.context.storage.get(SESSION_HOLD_KEY_PREFIX + GONE)).toBeUndefined()
  expect(existsSync(join(stateDir, "pause", `${GONE}.json`))).toBe(false)
})

test("#given a running workflow #when the plugin interrupts a session itself, prompts a node, or another location's session is stopped #then neither counts as the user's Stop or Resume, nor does a Stop in another location", async () => {
  const s = await stoppedOnB()
  const own = new Set([PARENT])
  s.runner.ownInterrupt = (sessionID) => own.delete(sessionID)

  await s.host.deliver(interrupted(PARENT))
  expect(s.w.holds.isHeld(PARENT)).toBe(false)
  expect(s.read().status).toBe("running")
  await s.host.deliver(interrupted(OTHER))
  expect(s.w.holds.isHeld(OTHER)).toBe(false)

  await s.host.deliver(interrupted(PARENT))
  await within(s.w.settledPause(), "the Stop")
  await s.host.fire("prompt", prompt(PARENT, { [WORKFLOW_PROMPT_METADATA]: true }))
  await s.host.deliver(delivered(PARENT))
  expect(s.w.holds.isHeld(PARENT)).toBe(true)
  expect(s.read().status).toBe("paused")
})

test("#given a user-stopped run #when the server restarts #then the Stop is restored, the run stays paused, and the user's next message resumes it", async () => {
  const s = await stoppedOnB()
  await s.host.deliver(interrupted(PARENT))
  await within(s.w.settledPause(), "the Stop")
  await s.w.runtime.pauseForShutdown()
  await s.w.close()
  cleanup.shift()
  s.runner.restart()

  const after = await open(s.host, s.stateDir, s.runner)
  cleanup.unshift(after.close)
  const read = () => after.runtime.manager.record(s.runId, PARENT) as DagRunRecordV1

  expect(after.holds.isHeld(PARENT)).toBe(true)
  // omo bridge는 저장된 Stop과 hold 기록 중 큰 순번으로 복원한다. run 울타리도 순번을 올리므로(senpi와 같음) 그 순번이다.
  expect(read()).toMatchObject({ status: "paused", pause: { reason: "user_stop", pauseSeq: after.holds.getPauseState(PARENT).pauseSeq } })
  expect(after.taskManager.get(s.bTask())?.status).toBe("paused")
  expect(s.runner.child("b").prompts.at(-1)?.text).toBe("do b")

  await send(s.host, PARENT)
  await within(after.settledResume(), "the Resume after restart")
  expect(s.runner.child("b").prompts.at(-1)?.text).toBe(RESUME_NODE_PROMPT)
  s.runner.settle("b", completed("b"))
  await within(s.runner.whenStarted(3), "node c starts after restart")
  s.runner.settle("c", completed("c"))
  expect((await within(after.runtime.wait(s.runId, PARENT), "the run after restart")).status).toBe("completed")
})

test("#given a running run without a Stop #when the server restarts #then the boot wiring recovers it: the interrupted node is prompted to continue and the run completes", async () => {
  const { host, stateDir } = world()
  const runner = new ControlledRunner()
  const w = await open(host, stateDir, runner)
  cleanup.unshift(w.close)
  const started = await w.runtime.manager.start({
    parentSessionId: PARENT, rootSessionId: PARENT,
    definition: { key: "restart-running", name: "restart running", nodes: [
      { id: "a", prompt: "a", category: "quick" },
      { id: "b", prompt: "b", category: "quick", dependsOn: ["a"] },
    ] },
  })
  const runId = started.snapshot.runId as DagRunId
  await within(runner.whenStarted(1), "node a starts")
  await w.runtime.pauseForShutdown()
  await w.close()
  cleanup.shift()
  runner.restart()

  const after = await open(host, stateDir, runner)
  cleanup.unshift(after.close)
  // 재시작 복구는 `wireUserStop`이 멈춤 기록을 복원한 뒤에 부른다. 끊긴 노드 a는 같은 세션에서 이어 간다.
  expect(runner.child("a").prompts.at(-1)?.text).toBe("Continue the interrupted task from where you left off.")
  runner.settle("a", completed("a"))
  await within(runner.whenStarted(2), "node b starts after the restart")
  runner.settle("b", completed("b"))
  expect((await within(after.runtime.wait(runId, PARENT), "the run after restart")).status).toBe("completed")
})

test("#given one slot, A running and B queued #when the user stops the parent and the server restarts #then B gets no prompt until the user's next message", async () => {
  const { host, stateDir } = world()
  const runner = new ControlledRunner()
  const w = await open(host, stateDir, runner, 1)
  cleanup.unshift(w.close)
  const started = await w.runtime.manager.start({
    parentSessionId: PARENT, rootSessionId: PARENT,
    definition: { key: "stop-queued-node", name: "stop queued node", nodes: [
      { id: "a", prompt: "a", category: "quick" },
      { id: "b", prompt: "b", category: "quick" },
    ] },
  })
  const runId = started.snapshot.runId as DagRunId
  await within(runner.whenStarted(1), "node a starts")
  await host.deliver(interrupted(PARENT))
  await within(w.settledPause(), "the Stop")
  await w.runtime.pauseForShutdown()
  await w.close()
  cleanup.shift()
  runner.restart()

  const after = await open(host, stateDir, runner, 1)
  cleanup.unshift(after.close)
  // 멈춤 기록을 복원해 admission barrier를 닫은 뒤에 끊긴 노드와 run을 복구한다. 그래서 대기열의 B는 시작하지 않는다.
  expect((after.runtime.manager.record(runId, PARENT) as DagRunRecordV1).status).toBe("paused")
  expect(runner.startedSpecs.map((spec) => spec.prompt)).toEqual(["do a"])

  await send(host, PARENT)
  await within(after.settledResume(), "the Resume after restart")
  runner.settle("a", completed("a"))
  await within(runner.whenStarted(2), "node b starts after the Resume")
  runner.settle("b", completed("b"))
  expect((await within(after.runtime.wait(runId, PARENT), "the run")).status).toBe("completed")
  expect(runner.startedSpecs.map((spec) => spec.prompt)).toEqual(["do a", "do b"])
  // 재시작 복구가 멈춘 A의 slot을 먼저 잡는다(`recovery.ts`). 그래서 B는 Stop 동안 slot을 받아 세션만 만들고 다시 시작되지 않는다.
  expect([...runner.sessions.values()].filter((session) => session.creation.title === "b")).toHaveLength(1)
})

// 실측 E211(#40): Resume을 interrupt API 응답 바로 뒤에 보내면 부모 사건은 이 순서이다. 사람 메시지가 inbox에 들어감(`prompt` 훅) →
// `interrupted`(user) → Stop 깨우기가 inbox에 들어감 → 새 실행의 `started` → 사람 메시지의 `inbox.delivered` → 깨우기의 `inbox.delivered`.
test("#given B running #when the user's next message reaches the prompt hook before the Stop's interrupted event #then that message still resumes the run once it is delivered", async () => {
  const s = await stoppedOnB()

  await s.host.fire("prompt", prompt(PARENT))
  await s.host.deliver(interrupted(PARENT))
  await within(s.w.settledPause(), "the Stop")
  expect(s.read().status).toBe("paused")
  await s.host.deliver(started(PARENT))
  await s.host.deliver(delivered(PARENT))
  await within(s.w.settledResume(), "the Resume")
  await s.host.deliver(delivered(PARENT, "msg_workflow_stop_wake"))

  expect(s.runner.child("b").prompts.at(-1)?.text).toBe(RESUME_NODE_PROMPT)
  expect(s.read().status).toBe("running")
  expect(s.w.holds.isHeld(PARENT)).toBe(false)
  s.runner.settle("b", completed("b"))
  await within(s.runner.whenStarted(3), "node c starts")
  s.runner.settle("c", completed("c"))
  expect((await within(s.w.runtime.wait(s.runId, PARENT), "the run")).status).toBe("completed")
})

// 이 시험은 #40 수정 전 코드에서도 통과한다. 목적은 해제 시점이 사람 메시지의 전달에서 부모의 새 실행 `started`로
// 바뀜는 회귀를 막는 것이다. started에는 그 실행을 연 입력이 없으므로, 플러그인 입력(깨우기)만 받는 실행도 Stop을 풀게 된다.
test("#given a message the running turn already took #when the user stops the parent and a later turn delivers only plugin input #then the Stop stays (guards against releasing on started)", async () => {
  const s = await stoppedOnB()

  await send(s.host, PARENT)
  await s.host.deliver(interrupted(PARENT))
  await within(s.w.settledPause(), "the Stop")
  await s.host.deliver(started(PARENT))
  await s.host.deliver(delivered(PARENT, "msg_workflow_stop_wake"))
  await s.host.deliver(delivered(PARENT))

  expect(s.w.holds.isHeld(PARENT)).toBe(true)
  expect(s.read().status).toBe("paused")
  expect(s.runner.child("b").prompts.at(-1)?.text).toBe("do b")
})

// opencode는 노드 도구의 권한 요청을 사람이 거절하면 노드 세션을 스스로 `stop(user)`로 멈춘다(core `session/runner/step.ts`). 노드
// 세션은 이 location의 내부 세션이다(`executions.ts`의 metadata). 그 Stop은 플러그인이 보낸 interrupt가 아니지만 사람의 Stop도 아니다.
test("#given B running in its workflow node session #when opencode stops the node session for a declined tool #then no user Stop hold is stamped and the run keeps running", async () => {
  const s = await stoppedOnB()
  const nodeSession = s.w.taskManager.get(s.bTask())?.child_session_id ?? ""
  s.host.setSession(nodeSession, {
    id: nodeSession, location: { directory: s.host.context.location.directory }, metadata: internalSessionMetadata("workflow"),
  } as never)

  await s.host.deliver(interrupted(nodeSession))

  expect(s.w.holds.getPauseState(nodeSession).holds).toEqual([])
  expect(s.w.holds.isHeld(PARENT)).toBe(false)
  expect(s.read().status).toBe("running")
})
