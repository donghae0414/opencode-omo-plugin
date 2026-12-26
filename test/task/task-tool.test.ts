// task 도구의 실행 경로를 실제 어댑터(createOpencodeTaskManager)와 ControlledRunner 세션 포트로 본다. ControlledRunner는 실제
// opencode serve에서 관찰한 세션 동작을 따른다(test/workflow/engine/dag/__fixtures__/controlled-runner.ts).
// 기대 문장은 omo packages/senpi-task/src/tools/task (oh-my-openagent 26b30fd7af)의 결과 문장이다.
import { afterEach, expect, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { normalizeTaskToolArguments } from "../../src/task/arguments"
import { runTaskTool, type TaskToolDetails } from "../../src/task/execute"
import type { TaskToolInput } from "../../src/task/params"
import { resolveSpawnItems } from "../../src/task/validation"
import { CATEGORIES } from "../../src/category/definitions"
import { getProcessStartIdentity } from "../../src/memory/core/locks/process-identity"
import type { SkillInvocationState } from "../../src/plan-gate/guard"
import { createOwnerProcessView, readProcessStartIdentity } from "../../src/workflow/engine/lifecycle/owner-process"
import { RESUME_NODE_PROMPT } from "../../src/workflow/adapter/run-pause"
import { createWorkflowRoute } from "../../src/workflow/runtime/opencode-route"
import type { DagNodeId, DagRunId } from "../../src/workflow/engine/dag/types"
import { completed, ControlledRunner } from "../workflow/engine/dag/__fixtures__/controlled-runner"
import { cleanup, closeFixtures, fixture } from "./task-fixture"

afterEach(closeFixtures)

test("#given a GPT-padded batch and an over-long summary #when arguments are normalized #then padding drops and the summary is clamped to 80", () => {
  const normalized = normalizeTaskToolArguments({
    prompt: "real work", category: "quick", tasks: [{ prompt: "unused" }], model: "", task_summary: "x".repeat(100),
  })
  expect(normalized).toEqual({ prompt: "real work", category: "quick", task_summary: "x".repeat(77) + "..." })
})

test("#given a batch with a top-level target #when items resolve #then items inherit it and an item target wins", () => {
  const resolved = resolveSpawnItems({
    subagent_type: "explore", load_skills: ["git"], tasks: [{ prompt: "a" }, { prompt: "b", category: "quick" }],
  })
  expect(resolved).toEqual({ kind: "ok", items: [
    { prompt: "a", load_skills: ["git"], kind: "subagent_type", subagentType: "explore" },
    { prompt: "b", load_skills: ["git"], kind: "category", category: "quick" },
  ] })
})

test("#given a background single spawn with a missing skill #when run #then the child prompt starts with the skill block and the result names the missing skill", async () => {
  const { deps, call, sessions } = fixture()

  const result = await runTaskTool(deps, {
    prompt: "Do the work.", category: "quick", run_in_background: true, load_skills: ["probe-skill", "absent-skill"], task_summary: "probe",
  }, call)

  const [started] = sessions.startedSpecs
  expect(started?.prompt).toStartWith('<skill name="probe-skill" location=')
  expect(started?.prompt).toContain("PROBE SKILL BODY")
  expect(started?.prompt).toEndWith("Do the work.")
  expect(result.text).toBe(`Started task probe (${result.details.task_id}, running). Completion is automatically delivered. End your turn if no independent work remains; otherwise keep working. Use task_send only to steer it.\n\nMissing skills: absent-skill. Child started without them.`)
  expect(result.details.skills).toEqual({ requested: ["probe-skill", "absent-skill"], resolved: ["probe-skill"], missing: ["absent-skill"] })
})

test("#given a denied second item #when a batch runs #then every target is checked first and no child is created", async () => {
  const { deps, call, sessions, asserted } = fixture({ denied: "librarian" })

  const spawn = runTaskTool(deps, { tasks: [{ prompt: "a", category: "quick" }, { prompt: "b", subagent_type: "librarian" }] }, call)

  await expect(spawn).rejects.toThrow("Subagent denied: librarian")
  expect(asserted).toEqual(["quick", "librarian"])
  expect(sessions.sessions.size).toBe(0)
})

test("#given a foreground batch of two #when both children finish #then one result carries both final answers in input order", async () => {
  const { deps, call, sessions } = fixture()

  const running = runTaskTool(deps, { category: "quick", tasks: [{ prompt: "one" }, { prompt: "two" }] }, call)
  await sessions.whenStarted(2)
  sessions.settle("two", completed("two"))
  sessions.settle("one", completed("one"))
  const result = await running

  expect(result.details.status).toBe("completed")
  const [first, second] = result.details.items ?? []
  expect(result.text).toBe([
    "Batch completed.",
    `1. ${first?.name} (completed): output:one\n\n[task_id: ${first?.task_id} - continue with task_send(to="${first?.task_id}", message="...")]`,
    `2. ${second?.name} (completed): output:two\n\n[task_id: ${second?.task_id} - continue with task_send(to="${second?.task_id}", message="...")]`,
  ].join("\n"))
})

// opencode TUI는 task 줄을 metadata의 `sessionID`로 자식 세션에 잇는다(코어 `subagent`의 `context.progress({ sessionID, status })`). 웹 UI는
// task를 일반 도구 카드로 그리므로 이 키를 쓰지 않는다.
function progressProbe() {
  const updates: TaskToolDetails[] = []
  let notify = () => {}
  const first = new Promise<void>((resolve) => { notify = resolve })
  const progress = async (metadata: TaskToolDetails) => { updates.push(metadata); notify() }
  return { updates, first, progress }
}

test("#given a queued foreground task #when its child session starts #then progress sends that session id and the result metadata keeps it", async () => {
  const { deps, sessions, manager } = fixture({ concurrency: 1 })
  const probe = progressProbe()
  const blocker = await runTaskTool(deps, { prompt: "blocker", category: "quick", run_in_background: true }, { sessionID: "parent", signal: new AbortController().signal })

  // 대기 중인 자식을 기다리기 시작한 뒤에 slot을 푼다. 그래야 세션이 생기는 사건으로 보내는 경로를 본다.
  let subscribed = () => {}
  const waiting = new Promise<void>((resolve) => { subscribed = resolve })
  const watched = { ...deps, manager: { ...deps.manager, subscribeChild: (...args: Parameters<typeof manager.subscribeChild>) => {
    subscribed()
    return manager.subscribeChild(...args)
  } } }

  const running = runTaskTool(watched, { prompt: "queued", category: "quick" }, { sessionID: "parent", signal: new AbortController().signal, progress: probe.progress })
  await waiting
  expect(probe.updates).toEqual([])
  sessions.settle("blocker", completed("blocker"))
  await probe.first
  sessions.settle("queued", completed("queued"))
  const result = await running

  const child = manager.get(result.details.task_id)?.child_session_id
  expect(child).toBeString()
  expect(blocker.details.sessionID).toBe(manager.get(blocker.details.task_id)?.child_session_id)
  expect(probe.updates.map(({ sessionID, status }) => ({ sessionID, status }))).toEqual([{ sessionID: child, status: "running" }])
  expect(result.details.sessionID).toBe(child)
  expect(result.details.status).toBe("completed")
})

test("#given a foreground batch #when its children run #then progress and the result metadata name the first child's session", async () => {
  const { deps, sessions, manager } = fixture()
  const probe = progressProbe()

  const running = runTaskTool(deps, { category: "quick", tasks: [{ prompt: "one" }, { prompt: "two" }] },
    { sessionID: "parent", signal: new AbortController().signal, progress: probe.progress })
  await sessions.whenStarted(2)
  await probe.first
  sessions.settle("one", completed("one"))
  sessions.settle("two", completed("two"))
  const result = await running

  const child = manager.get(result.details.items?.[0]?.task_id ?? "")?.child_session_id
  expect(child).toBeString()
  expect(probe.updates.map(({ sessionID, task_id }) => ({ sessionID, task_id }))).toEqual([{ sessionID: child, task_id: result.details.task_id }])
  expect(result.details.sessionID).toBe(child)
})

test("#given a background batch #when it returns #then the result metadata names the first child's session", async () => {
  const { deps, call, manager } = fixture()

  const result = await runTaskTool(deps, { category: "quick", run_in_background: true, tasks: [{ prompt: "one" }, { prompt: "two" }] }, call)

  const first = manager.get(result.details.items?.[0]?.task_id ?? "")?.child_session_id
  expect(first).toBeString()
  expect(result.details.task_id).toBe(result.details.items?.[0]?.task_id ?? "")
  expect(result.details.sessionID).toBe(first)
})

// omo의 `onUpdate`는 동기 콜백이라 실패가 결과에 닿지 않는다. `progress`가 거부되어도 자식의 답이 결과가 되고 오류는 로그로만 간다.
test("#given a progress call that rejects #when the foreground child finishes #then the result carries the child's answer and the error is only warned", async () => {
  const { deps, sessions, warned } = fixture()
  const refused = new Error("progress refused")
  const sent = Promise.withResolvers<void>()
  const progress = async () => { sent.resolve(); throw refused }

  const running = runTaskTool(deps, { prompt: "probe", category: "quick" }, { sessionID: "parent", signal: new AbortController().signal, progress })
  await sent.promise
  sessions.settle("probe", completed("probe"))
  const result = await running

  expect(result.text).toStartWith("output:probe")
  expect(result.details.status).toBe("completed")
  expect(warned).toEqual([refused])
})

test("#given a parent turn abort during a foreground wait #when the signal aborts #then the child is cancelled and the result says so", async () => {
  const { deps, sessions, manager } = fixture()
  const controller = new AbortController()

  const running = runTaskTool(deps, { prompt: "slow", category: "quick" }, { sessionID: "parent", signal: controller.signal })
  await sessions.whenStarted(1)
  controller.abort()
  const result = await running

  const id = result.details.task_id
  expect(result.text).toBe(`Task ${id} cancelled: parent turn aborted.\n\n[task_id: ${id} - continue with task_send(to="${id}", message="...")]`)
  expect(manager.get(id)?.status).toBe("cancelled")
})

// 리뷰 재현: slot 1, allowed_subagents로 깊이 2를 허용, 같은 모델. 깊이 1 자식이 foreground로 손자를 부르면 부모 slot을 놓아야 손자가 시작한다.
test.each<[string, TaskToolInput, string[]]>([
  ["single", { prompt: "inner" }, ["inner"]],
  ["batch", { tasks: [{ prompt: "inner-a" }, { prompt: "inner-b" }] }, ["inner-a", "inner-b"]],
])("#given a depth-1 child holding the only slot #when it waits on a same-model %s spawn #then its slot is parked until the wait ends", async (_kind, inner, names) => {
  const { deps, call, sessions } = fixture({ concurrency: 1, agents: { x: { allowedSubagents: ["x"] } } })

  const outer = runTaskTool(deps, { prompt: "outer", subagent_type: "x" }, call)
  await sessions.whenStarted(1)
  const child = { sessionID: sessions.child("outer").id, signal: new AbortController().signal }
  const waiting = runTaskTool(deps, { subagent_type: "x", ...inner }, child)
  for (const [index, name] of names.entries()) {
    await sessions.whenStarted(index + 2)
    sessions.settle(name, completed(name))
  }
  const innerResult = await waiting
  sessions.settle("outer", completed("outer"))
  const outerResult = await outer

  expect(innerResult.details.status).toBe("completed")
  expect(outerResult.text).toStartWith("output:outer")
})

// 실행 중인 세션 수이다. ControlledSession은 실행 중일 때만 `idle`을 갖는다.
const busy = (sessions: ControlledRunner) => [...sessions.sessions.values()].filter((session) => session.idle !== undefined).length

// 리뷰 재현: 노드가 foreground `task`로 slot을 내놓은 동안 사용자 Stop이 오면 도구 호출이 끊기고 내놓은 slot은 버려진다.
// 그 사이 대기 작업 W가 slot을 받는다. Resume 뒤 노드는 omo `ResumeCapacity.acquire`처럼 slot을 대기열에서 다시 받은 뒤에 이어 간다.
async function stoppedWhileParked() {
  const { deps, call, sessions, manager, reopen, stateDir } = fixture({ concurrency: 1, agents: { x: { allowedSubagents: ["x"] } } })
  const runRef = { kind: "dag", id: "run" } as const
  const started = await manager.startOwned({ prompt: "node", subagent_type: "x", parent_session_id: "parent", depth: 1 },
    { kind: "dag", runId: "run" as DagRunId, nodeId: "node" as DagNodeId, fingerprint: "node" })
  if (started.kind !== "started") throw new Error(`node did not start: ${started.kind}`)
  const node = sessions.child("node")
  const tool = new AbortController()
  const inner = runTaskTool(deps, { prompt: "inner", subagent_type: "x" }, { sessionID: node.id, signal: tool.signal })
  await sessions.whenStarted(2)
  const queued = await runTaskTool(deps, { prompt: "w", subagent_type: "x", run_in_background: true }, call)
  expect(queued.details).toMatchObject({ status: "pending", queue_position: 1 })

  const owner = { parentSessionId: "parent", parentPauseSeq: 1, runRef }
  const ack = await manager.pauseTask(started.task_id, owner)
  if ("refused" in ack) throw new Error(`pause refused: ${ack.refused}`)
  tool.abort()
  expect((await inner).details.status).toBe("cancelled")
  await sessions.whenStarted(3)
  const atResume: number[] = []
  const prompted = Promise.withResolvers<void>()
  sessions.onStart = (session) => {
    if (session !== node) return
    atResume.push(busy(sessions))
    prompted.resolve()
  }
  return { deps, call, sessions, manager, reopen, stateDir, owner, node: started.task_id, atResume, prompted: prompted.promise, childSeqCutoff: ack.childSeq }
}

test("#given a node parked on a foreground task and a queued same-model task #when Stop then Resume #then the node resumes only after the slot is free", async () => {
  const { sessions, manager, owner, node, atResume, prompted, childSeqCutoff } = await stoppedWhileParked()

  await manager.resumePausedTask(node, { ...owner, resumeId: "resume-1", childSeqCutoff })
  expect(atResume).toEqual([])
  sessions.settle("w", completed("w"))
  await prompted

  expect(atResume).toEqual([1])
  expect(manager.get(node)?.status).toBe("running")
})

// omo run-pause.ts `pauseTask`는 slot을 기다리는 Resume(`attempts`)을 중단한다. 멈춘 노드는 대기열에서 빠져서 빈 slot을 받지 않는다.
test("#given a resumed node waiting for the slot #when the user stops again #then the freed slot goes to the next queued task and the node is not prompted", async () => {
  const { deps, call, sessions, manager, owner, node, atResume, childSeqCutoff } = await stoppedWhileParked()

  await manager.resumePausedTask(node, { ...owner, resumeId: "resume-1", childSeqCutoff })
  await runTaskTool(deps, { prompt: "w2", subagent_type: "x", run_in_background: true }, call)
  await manager.pauseTask(node, { ...owner, parentPauseSeq: 2 })
  sessions.settle("w", completed("w"))
  await sessions.whenStarted(4)

  expect(sessions.startedSpecs.at(-1)?.prompt).toBe("w2")
  expect(atResume).toEqual([])
  expect(manager.get(node)?.status).toBe("paused")
})

// 리뷰 재현: Resume 뒤 slot을 기다리는 동안 프로세스가 비정상으로 끝난다. omo처럼 기록은 slot을 받을 때까지 `paused`이므로 재시작 복구는
// 끊긴 실행의 결과(Stop의 `interrupted`)로 노드를 끝내지 않는다. Resume이 hold를 풀었으므로 복구는 slot을 받은 노드를 이어 간다.
test("#given a resumed node waiting for the slot #when the process dies and restarts #then the node is not ended interrupted and continues once it holds the slot", async () => {
  const { sessions, manager, reopen, owner, node, prompted, childSeqCutoff } = await stoppedWhileParked()
  await manager.resumePausedTask(node, { ...owner, resumeId: "resume-1", childSeqCutoff })
  expect(manager.get(node)?.status).toBe("paused")
  manager.dispose()
  sessions.restart()

  const replacement = reopen()
  await replacement.recoverDropped()
  expect(replacement.get(node)?.status).not.toBe("interrupted")
  await prompted

  expect(replacement.get(node)?.status).toBe("running")
  expect(replacement.get(node)?.run_pause).toBeUndefined()
  expect(sessions.child("node").prompts.at(-1)?.text).toBe(RESUME_NODE_PROMPT)
})

// 이전 호스트의 pid를 다른 살아 있는 프로세스가 다시 받은 상태를 만든다(예: 기계 재부팅 뒤). 기록의 시작 도장은 이 테스트 프로세스의
// 것이므로 그 pid의 실제 시작 도장(/proc)과 다르다. 기록 파일은 서버가 쓴 그대로 두고 소유자 필드만 바꾼다.
async function reuseHostPid(stateDir: string, taskId: string) {
  const other = Bun.spawn(["cat"], { stdin: "pipe" })
  cleanup.push(() => other.kill())
  const start = await getProcessStartIdentity(process.pid)
  if (start === null) throw new Error("this platform gives no process start identity")
  const file = join(stateDir, "tasks", `${taskId}.json`)
  const stored = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
  writeFileSync(file, JSON.stringify({ ...stored, host_pid: other.pid, host_claim: { pid: other.pid, at: new Date().toISOString(), start } }))
}

// 리뷰 재현: 재시작 복구의 이어 가기는 이전 호스트를 복구와 같은 판정(pid + 시작 도장, omo `recordOwnerAlive`)으로 본다.
// pid만 보면 다시 쓰인 pid를 살아 있는 호스트로 보고 던져서 `recoverDropped` 전체가 거부된다.
test("#given a resumed node waiting for the slot #when the server restarts after its host pid was given to another process #then recovery does not reject and the node continues", async () => {
  const { sessions, manager, reopen, stateDir, owner, node, prompted, childSeqCutoff } = await stoppedWhileParked()
  await manager.resumePausedTask(node, { ...owner, resumeId: "resume-1", childSeqCutoff })
  manager.dispose()
  sessions.restart()
  await reuseHostPid(stateDir, node)

  const replacement = reopen()
  await replacement.recoverDropped()
  await prompted

  expect(replacement.get(node)?.status).toBe("running")
  expect(replacement.get(node)?.host_pid).toBe(process.pid)
})

// 사용자 Resume도 같은 판정이다. 기록의 pid가 살아 있어도 시작 도장이 다르면 이전 호스트는 끝났으므로 이 프로세스가 노드를 가져온다.
test("#given a user-stopped node whose recorded host pid is alive with a different start stamp #when the run resumes after a restart #then the node is claimed and continues", async () => {
  const { sessions, manager, reopen, stateDir, owner, node, prompted, childSeqCutoff } = await stoppedWhileParked()
  manager.dispose()
  sessions.restart()
  await reuseHostPid(stateDir, node)

  const replacement = reopen()
  await replacement.recoverDropped()
  expect(replacement.get(node)?.status).toBe("paused")
  await replacement.resumePausedTask(node, { ...owner, resumeId: "resume-1", childSeqCutoff })
  await prompted

  expect(replacement.get(node)?.status).toBe("running")
  expect(replacement.get(node)?.host_pid).toBe(process.pid)
})

// 리뷰 재현: 관찰은 5초 동안만 증거이다(`owner-process.ts`). 재시작 복구는 노드마다 판정 바로 앞에서 이전 호스트를 다시 관찰한다
// (omo `restorePausedChild`, `reconcile-owner.ts`). 그래서 앞 노드의 세션 조회가 그보다 오래 걸려도 다음 노드를 pid만으로 판정하지 않는다.
// 시간은 주입한 view의 시계이다. 세션 조회마다 6초를 옮겨 느린 조회를 만든다. 시작 도장은 실제 `/proc` 값이다.
test("#given two running nodes whose recorded host pid was given to another process #when recovering the first outlasts the observation window #then both nodes are claimed", async () => {
  let clock = 0
  const { sessions, manager, reopen, stateDir } = fixture({
    agents: { x: { allowedSubagents: ["x"] } }, ownerProcesses: createOwnerProcessView(readProcessStartIdentity, () => clock),
  })
  const nodes: string[] = []
  for (const name of ["a", "b"]) {
    const started = await manager.startOwned({ prompt: name, subagent_type: "x", parent_session_id: "parent", depth: 1 },
      { kind: "dag", runId: "run" as DagRunId, nodeId: name as DagNodeId, fingerprint: name })
    if (started.kind !== "started") throw new Error(`node did not start: ${started.kind}`)
    nodes.push(started.task_id)
  }
  await sessions.whenStarted(2)
  manager.dispose()
  sessions.restart()
  for (const node of nodes) await reuseHostPid(stateDir, node)
  const get = sessions.get.bind(sessions)
  sessions.get = async (id) => {
    clock += 6_000
    return await get(id)
  }

  const replacement = reopen()
  await replacement.recoverDropped()

  expect(nodes.map((node) => replacement.get(node)?.host_pid)).toEqual([process.pid, process.pid])
})

// 실제 workflow 라우터이다. 에이전트 목록은 라우터가 읽는 필드(id, mode, hidden)만 둔다. category 에이전트도 opencode 목록에 있다.
function workflowRoute(disabled: readonly string[] = []) {
  const data = [
    { id: "build", mode: "primary" }, { id: "explore", mode: "subagent" }, { id: "general", mode: "subagent" },
    { id: "memory-worker", mode: "subagent", hidden: true }, ...CATEGORIES.map((entry) => ({ id: entry.name, mode: "subagent" })),
  ]
  return createWorkflowRoute({
    agent: { list: async () => ({ data }) } as unknown as Parameters<typeof createWorkflowRoute>[0]["agent"],
    session: { get: async () => ({}) } as unknown as Parameters<typeof createWorkflowRoute>[0]["session"],
    location: { directory: "/project" },
  }, {
    categories: Object.fromEntries(disabled.map((name) => [name, { disable: true }])),
    planStateFor: async () => ({ kind: "none" }) as unknown as SkillInvocationState,
  })
}

test("#given a category name passed as subagent_type #when spawned #then omo's agent text, category hint and both lists are returned", async () => {
  const { deps, call, sessions } = fixture({ route: workflowRoute(["writing"]) })

  const result = await runTaskTool(deps, { prompt: "p", subagent_type: "quick" }, call)

  const categories = CATEGORIES.map((entry) => entry.name).filter((name) => name !== "writing").join(", ")
  expect(result.text).toBe(`Subagent type "quick" is not an available agent. "quick" is a category, not an agent: use category="quick" instead. Available agents: explore, general. Available categories: ${categories}.`)
  expect(result.details).toMatchObject({ status: "plan_error", reason: 'Subagent type "quick" is not an available agent. "quick" is a category, not an agent: use category="quick" instead.' })
  expect(sessions.sessions.size).toBe(0)
})

test("#given a batch with a missing and a disabled category #when spawned #then each item line has omo's category text and the category list", async () => {
  const { deps, call } = fixture({ route: workflowRoute(["writing"]) })

  const result = await runTaskTool(deps, { tasks: [{ prompt: "a", category: "nope" }, { prompt: "b", category: "writing" }], run_in_background: true }, call)

  const categories = CATEGORIES.map((entry) => entry.name).filter((name) => name !== "writing").join(", ")
  expect(result.text).toBe([
    "Batch error.",
    `1. task (error): Category "nope" not found. Available categories: ${categories}.`,
    `2. task (error): Category "writing" is disabled by omo.json Available categories: ${categories}.`,
  ].join("\n"))
})

test("#given an unknown workflow node target #when the shared router resolves it #then the workflow text is unchanged", async () => {
  const route = workflowRoute()

  expect(await route({ prompt: "p", parent_session_id: "parent", depth: 1, subagent_type: "nope" })).toMatchObject({
    code: "unknown_target", message: "Unknown workflow node target: nope",
  })
})

test("#given a batch whose second item's route throws #when spawned #then only that item is an (error) line and the first child's task id is kept", async () => {
  const { deps, call } = fixture({
    route: async (spec) => {
      if (spec.prompt === "b") throw new Error("agent list failed")
      return { agent: "quick", model: { providerID: "test", id: "model" }, prompt: spec.prompt }
    },
  })

  const result = await runTaskTool(deps, { category: "quick", tasks: [{ prompt: "a" }, { prompt: "b" }], run_in_background: true }, call)

  const [first] = result.details.items ?? []
  expect(result.details.status).toBe("running")
  expect(result.text.split("\n").slice(1)).toEqual([
    `1. ${first?.name} ${first?.task_id} (running)\n\n[task_id: ${first?.task_id} - continue with task_send(to="${first?.task_id}", message="...")]`,
    "2. task (error): agent list failed",
  ].join("\n").split("\n"))
})

// workflow 노드 세션에는 parentID가 없다(qa/workflow-observe.ts 실측). 그래서 깊이는 parentID 사슬이 아니라 노드 기록에서 온다.
test("#given a workflow node session without parentID #when it calls task at max_depth 1 #then the node record's depth refuses the spawn", async () => {
  const { deps, sessions, manager } = fixture()
  await manager.startOwned({ prompt: "node", parent_session_id: "parent", depth: 1 },
    { kind: "dag", runId: "run" as DagRunId, nodeId: "node" as DagNodeId, fingerprint: "node" })
  const node = { sessionID: sessions.child("node").id, signal: new AbortController().signal }

  const result = await runTaskTool(deps, { prompt: "x", category: "quick", run_in_background: true }, node)

  expect(result.details.status).toBe("denied")
  expect(sessions.sessions.size).toBe(1)
})

test("#given a plan-reviewer spawn with load_skills #when run #then omo's contract path loads no skill", async () => {
  const { deps, call, sessions } = fixture()

  await runTaskTool(deps, { prompt: "review .opencode-omo/plans/x.md", subagent_type: "plan-reviewer", load_skills: ["probe-skill"], run_in_background: true }, call)

  expect(sessions.startedSpecs[0]?.prompt).toBe("review .opencode-omo/plans/x.md")
})
