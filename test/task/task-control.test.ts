// task_send, task_output, task_cancel과 task 자식의 재시작 복구를 실제 어댑터와 ControlledRunner로 본다. ControlledRunner는 실제
// opencode serve에서 본 세션 동작을 따른다. 실행 중인 세션에 보낸 프롬프트는 steer로 그 실행에 들어가고, 끝난 세션에 보낸 프롬프트는 같은
// 세션의 새 실행을 연다(qa E124). 서버가 실행 중에 꺼지면 세션은 busy만 있고 outcome이 없다(qa E127, src/workflow/adapter/types.ts).
// 기대 문장은 omo packages/senpi-task/src/{tools/control,tools/output,steering} (oh-my-openagent 26b30fd7af)의 문장이다.
import { afterEach, expect, test } from "bun:test"
import { runTaskCancel } from "../../src/task/cancel"
import { runTaskTool } from "../../src/task/execute"
import { renderTranscript, runTaskOutput, TRANSCRIPT_MAX_CHARS, type TranscriptEntry } from "../../src/task/output"
import { registerTaskControlTools } from "../../src/task/register"
import { runTaskSend } from "../../src/task/send"
import { createFakeServerContext, type ServerEvent } from "../helpers/fake-context"
import { AGENT_INTERACTION_POLICIES } from "../../src/workflow/engine/agents/interaction-policy"
import { completed } from "../workflow/engine/dag/__fixtures__/controlled-runner"
import { closeFixtures, fixture } from "./task-fixture"

afterEach(closeFixtures)

async function spawn(setup: ReturnType<typeof fixture>, prompt: string, target: { readonly subagent_type?: string } = {}) {
  const started = await runTaskTool(setup.deps, { prompt, run_in_background: true, ...(target.subagent_type ? target : { category: "quick" }) }, setup.call)
  await setup.sessions.whenStarted(setup.sessions.startedSpecs.length)
  return started.details.task_id
}

test("#given a running child #when task_send #then it steers the same session, and after it finishes a second send revives it", async () => {
  const setup = fixture()
  const id = await spawn(setup, "work")
  const session = setup.sessions.child("work")

  const steered = await runTaskSend(setup.manager, { to: id, message: "steer" }, "parent")
  expect(steered.text).toBe(`Delivered to ${id} as steer.`)
  expect(session.steered).toEqual(["steer"])

  session.settle(completed("work"))
  await setup.manager.waitFor(id)
  const revived = await runTaskSend(setup.manager, { to: id, message: "again" }, "parent")
  expect(revived.text).toBe(`Revived ${id} (run epoch 1).`)
  expect(session.prompts.map((prompt) => prompt.text)).toEqual(["work", "steer", "again"])
  expect(setup.manager.get(id)?.status).toBe("running")
})

test("#given a cancelled child #when task_send #then omo's not-continuable text and nothing is delivered", async () => {
  const setup = fixture()
  const id = await spawn(setup, "work")
  await runTaskCancel(setup.manager, { task_id: id }, "parent")

  const answer = await runTaskSend(setup.manager, { to: id, message: "again" }, "parent")

  expect(answer.text).toBe(`Task ${id} is cancelled and can no longer be continued. Use task_output to read the final result.`)
  expect(setup.sessions.child("work").prompts).toHaveLength(1)
})

// 프롬프트 실패는 실제 서버에서 만들 수 없는 경로이다. 그래서 자식 세션의 프롬프트만 막았다가 실패로 끝낸다.
test("#given a revive whose prompt is still pending #when task_cancel, then the prompt fails #then the record stays cancelled and is not revived", async () => {
  const setup = fixture()
  const id = await spawn(setup, "work")
  setup.sessions.settle("work", completed("work"))
  await setup.manager.waitFor(id)
  const reached = Promise.withResolvers<void>()
  const fail = Promise.withResolvers<void>()
  setup.sessions.prompt = async () => {
    reached.resolve()
    await fail.promise
    throw new Error("prompt failed")
  }

  const send = runTaskSend(setup.manager, { to: id, message: "again" }, "parent")
  await reached.promise
  expect((await runTaskCancel(setup.manager, { task_id: id }, "parent")).text).toBe(`Cancelled ${id} (was running, now cancelled).`)
  fail.resolve()

  expect((await send).details.kind).toBe("unresponsive")
  expect(setup.manager.get(id)?.status).toBe("cancelled")
  expect((await runTaskSend(setup.manager, { to: id, message: "later" }, "parent")).details.kind).toBe("not_continuable")
})

test("#given a child waiting for a model slot #when task_send #then omo's queued text and the message joins its first prompt", async () => {
  const setup = fixture({ concurrency: 1 })
  const first = await spawn(setup, "first")
  const queued = (await runTaskTool(setup.deps, { prompt: "second", run_in_background: true, category: "quick" }, setup.call)).details.task_id

  const answer = await runTaskSend(setup.manager, { to: queued, message: "extra" }, "parent")
  expect(answer.details).toMatchObject({ kind: "queued", task_id: queued })
  expect(answer.text).toStartWith(`Queued for ${queued} at position `)

  setup.sessions.settle("first", completed("first"))
  await setup.manager.waitFor(first)
  await setup.sessions.whenStarted(2)
  expect(setup.sessions.startedSpecs[1]?.prompt).toBe("second\n\nextra")
})

/** 자식 세션을 만드는 동안 멈춘다. 실제 서버에서도 `session.create`는 요청 하나이고, 그동안 기록은 pending이다. */
async function holdCreate(setup: ReturnType<typeof fixture>) {
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const create = setup.sessions.create.bind(setup.sessions)
  setup.sessions.create = async (input) => {
    reached.resolve()
    await release.promise
    return create(input)
  }
  const spawned = runTaskTool(setup.deps, { prompt: "work", run_in_background: true, category: "quick" }, setup.call)
  await reached.promise
  const id = setup.manager.list({ scope: "all" })[0]?.record.task_id
  if (id === undefined) throw new Error("no task record while the session is being created")
  return { id, spawned, release: () => release.resolve() }
}

test("#given a child whose session is still being created #when task_send #then queued at position 0 and the message joins its first prompt", async () => {
  const setup = fixture()
  const { id, spawned, release } = await holdCreate(setup)

  expect((await runTaskSend(setup.manager, { to: id, message: "extra" }, "parent")).text).toBe(`Queued for ${id} at position 0.`)
  release()
  await spawned
  await setup.sessions.whenStarted(1)
  expect(setup.sessions.startedSpecs[0]?.prompt).toBe("work\n\nextra")
})

test("#given a child whose session is still being created #when task_cancel #then the record is cancelled and keeps the created session", async () => {
  const setup = fixture()
  const { id, spawned, release } = await holdCreate(setup)

  const cancel = runTaskCancel(setup.manager, { task_id: id }, "parent")
  release()
  await spawned
  expect((await cancel).text).toBe(`Cancelled ${id} (was pending, now cancelled).`)
  expect(setup.manager.get(id)).toMatchObject({ status: "cancelled", child_session_id: `child-${id}` })
  expect(setup.sessions.startedSpecs).toHaveLength(0)
})

test("#given a grandchild of the root session #when task_output misses a name #then the known tasks list the child and the grandchild", async () => {
  const setup = fixture({ maxDepth: 2 })
  const child = await spawn(setup, "child")
  const grandchild = (await runTaskTool(setup.deps, { prompt: "grandchild", run_in_background: true, category: "quick" },
    { ...setup.call, sessionID: `child-${child}` })).details.task_id
  expect(setup.manager.get(grandchild)?.root_session_id).toBe("parent")
  const deps = { manager: setup.manager, lookup: setup.manager.lookup, readTranscript: async () => [] }

  const missing = await runTaskOutput(deps, { name: "nope" }, "parent")
  expect(missing.details).toMatchObject({ kind: "not_found" })
  expect(missing.details.kind === "not_found" ? missing.details.known_tasks : []).toHaveLength(2)
})

test("#given a status already read #when the parent's compaction fails, then ends #then the re-read is no_progress, then the status view again", async () => {
  const setup = fixture()
  const id = await spawn(setup, "work")
  setup.sessions.settle("work", completed("work"))
  await setup.manager.waitFor(id)
  const host = createFakeServerContext()
  await registerTaskControlTools(host.context, {
    manager: setup.manager, lookup: setup.manager.lookup, readTranscript: async () => [], disabled: new Set(), warn: (error) => { throw error },
  })
  const output = host.tools().find((tool) => tool.name === "task_output")
  if (output === undefined) throw new Error("task_output was not registered")
  const read = async () => (await output.execute({ task_id: id }, { sessionID: "parent" } as never) as { readonly content: string }).content
  const event = (type: string) => ({ type, id: "evt", created: 0, data: { sessionID: "parent", reason: "auto" } }) as unknown as ServerEvent
  const status = `${id} [completed] model test/model\noutput:work`

  expect(await read()).toBe(status)
  await host.deliver(event("session.compaction.failed"))
  expect(await read()).toStartWith(`Task ${id} is completed. It will not send a completion notification`)
  await host.deliver(event("session.compaction.ended"))
  expect(await read()).toBe(status)
})

// opencode 코어 `cancel`의 입력은 `{ ids: string[] }`이고 job id와 부른 세션의 자식 세션 id를 받는다(core/src/tool/plugin/cancel.ts).
// `execute.before` 훅이 던진 오류는 그 호출만 실패시키고 자식은 계속 돈다(qa E137).
test("#given a running task child #when core cancel names its session #then the hook refuses with task_cancel, and other ids pass", async () => {
  const setup = fixture()
  const id = await spawn(setup, "work")
  const child = setup.manager.get(id)?.child_session_id
  if (child === undefined) throw new Error("the task child has no session")
  const host = createFakeServerContext()
  await registerTaskControlTools(host.context, {
    manager: setup.manager, lookup: setup.manager.lookup, readTranscript: async () => [], disabled: new Set(), warn: (error) => { throw error },
  })
  const cancel = (tool: string, ids: readonly string[]) =>
    host.fireTool("execute.before", { tool, sessionID: "parent", callID: "call", input: { ids } } as never)

  await expect(cancel("cancel", ["cm_job", child])).rejects.toThrow(
    `${child} is the session of task ${id}. Cancel it with task_cancel({ task_id: "${id}" }).\n` +
    "cancel does not stop task children, and nothing in this call was cancelled. Pass any other ids in a new cancel call.")
  await expect(cancel("cancel", ["cm_job", "ses_other"])).resolves.toBeUndefined()
  await expect(cancel("task_cancel", [child])).resolves.toBeUndefined()
  expect(setup.manager.get(id)?.status).toBe("running")
})

test("#given a plan-reviewer child #when task_send while running and after it finished #then omo's one-shot text both times", async () => {
  const setup = fixture()
  const id = await spawn(setup, ".opencode-omo/plans/p.md", { subagent_type: "plan-reviewer" })
  const reminder = AGENT_INTERACTION_POLICIES["plan-reviewer"].sendDenialReminder

  expect((await runTaskSend(setup.manager, { to: id, message: "more" }, "parent")).text).toBe(reminder)
  setup.sessions.settle(".opencode-omo/plans/p.md", completed("review"))
  await setup.manager.waitFor(id)
  expect((await runTaskSend(setup.manager, { to: id, message: "more" }, "parent")).details).toMatchObject({ kind: "one_shot_agent" })
  expect(setup.sessions.child(".opencode-omo/plans/p.md").prompts).toHaveLength(1)
})

test("#given a child of another session #when task_send without and with all_scope #then not found with the hint, then delivered", async () => {
  const setup = fixture()
  const id = await spawn(setup, "work")

  const foreign = await runTaskSend(setup.manager, { to: id, message: "x" }, "other")
  expect(foreign.text).toBe(`No task found for "${id}". A task of another session is reached only with all_scope: true.`)
  expect((await runTaskSend(setup.manager, { to: id, message: "x", all_scope: true }, "other")).details.kind).toBe("steered")
})

test("#given a running child #when task_cancel twice and from another session #then cancelled once, then omo's noop and not-found texts", async () => {
  const setup = fixture()
  const id = await spawn(setup, "work")

  expect((await runTaskCancel(setup.manager, { task_id: id }, "other")).text).toBe(`No task found for "${id}".`)
  expect(setup.manager.get(id)?.status).toBe("running")
  expect((await runTaskCancel(setup.manager, { task_id: id, reason: "done" }, "parent")).text)
    .toBe(`Cancelled ${id} (was running, now cancelled).`)
  expect(setup.sessions.child("work").stops.aborted).toBe(1)
  expect((await runTaskCancel(setup.manager, { task_id: id }, "parent")).text).toBe(`Task ${id} is already cancelled. No change.`)
})

test("#given a finished child #when task_output status twice, then tail #then the omo status view, no_progress, and the transcript", async () => {
  const setup = fixture()
  const id = await spawn(setup, "work")
  setup.sessions.settle("work", completed("work"))
  await setup.manager.waitFor(id)
  const entries: TranscriptEntry[] = [{ kind: "tool", tool: "bash", is_error: false }, { kind: "assistant", text: "output:work" }]
  const deps = { manager: setup.manager, lookup: setup.manager.lookup, readTranscript: async () => entries }
  const reads = new Map<string, string>()

  expect((await runTaskOutput(deps, { task_id: id }, "parent", reads)).text).toBe(`${id} [completed] model test/model\noutput:work`)
  expect((await runTaskOutput(deps, { task_id: id }, "parent", reads)).text)
    .toBe(`Task ${id} is completed. It will not send a completion notification; use mode:"tail" only for explicit transcript diagnosis.`)
  expect((await runTaskOutput(deps, { task_id: id, mode: "tail", tail_lines: 1 }, "parent", reads)).text)
    .toBe(`${id} [completed] transcript via session:\nassistant: output:work`)
  expect((await runTaskOutput(deps, { name: "nope" }, "parent", reads)).text).toStartWith("No task 'nope' in this session. Known tasks in this session: ")
})

test("#given 61 transcript lines and an over-cap transcript #when read without tail_lines and rendered #then the default tail keeps 60 and the cap elides the middle", async () => {
  const setup = fixture()
  const id = await spawn(setup, "work")
  const lines = Array.from({ length: 61 }, (_, index): TranscriptEntry => ({ kind: "assistant", text: `line ${index}` }))
  const deps = { manager: setup.manager, lookup: setup.manager.lookup, readTranscript: async () => lines }
  const tail = await runTaskOutput(deps, { task_id: id, mode: "tail" }, "parent")
  if (tail.details.kind !== "transcript") throw new Error(`expected a transcript, got ${tail.details.kind}`)
  expect(tail.details.transcript.split("\n")).toHaveLength(60)
  expect(tail.details.transcript.startsWith("assistant: line 1\n")).toBe(true)
  expect(tail.details.truncated).toBe(true)

  const full = renderTranscript([{ kind: "assistant", text: "x".repeat(40_000) }], { mode: "full", tailLines: 60 })
  expect(full.text.length).toBe(TRANSCRIPT_MAX_CHARS)
  expect(full.text).toMatch(/\n\.\.\.\[elided \d+ chars\]\.\.\.\n/)
})

test.each([[true, "running"], [false, "interrupted"]] as const)(
  "#given a child cut off by a server restart #when the plugin starts with resume_children %s #then the record is %s",
  async (resumeChildren, status) => {
    const setup = fixture({ resumeChildren })
    const id = await spawn(setup, "work")
    const session = setup.sessions.child("work")

    setup.sessions.restart()
    const reopened = setup.reopen()
    await reopened.recoverDropped()

    expect(reopened.get(id)?.status).toBe(status)
    const continued = session.prompts.at(-1)?.text === "Continue the interrupted task from where you left off."
    expect(continued).toBe(resumeChildren)
    expect(setup.sessions.sessions.size).toBe(1)
  },
)
