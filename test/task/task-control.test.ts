// task_send, task_output, task_cancel과 task 자식의 재시작 복구를 실제 어댑터와 ControlledRunner로 본다. ControlledRunner는 실제
// opencode serve에서 본 세션 동작을 따른다. 실행 중인 세션에 보낸 프롬프트는 steer로 그 실행에 들어가고, 끝난 세션에 보낸 프롬프트는 같은
// 세션의 새 실행을 연다(qa E124). 서버가 실행 중에 꺼지면 세션은 busy만 있고 outcome이 없다(qa E127, src/workflow/adapter/types.ts).
// 기대 문장은 omo packages/senpi-task/src/{tools/control,tools/output,steering} (oh-my-openagent 26b30fd7af)의 문장이다.
import { afterEach, expect, test } from "bun:test"
import { runTaskCancel } from "../../src/task/cancel"
import { runTaskTool } from "../../src/task/execute"
import { renderTranscript, runTaskOutput, TRANSCRIPT_MAX_CHARS, type TranscriptEntry } from "../../src/task/output"
import { runTaskSend } from "../../src/task/send"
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

test("#given a plan-reviewer child #when task_send while running and after it finished #then omo's one-shot text both times", async () => {
  const setup = fixture()
  const id = await spawn(setup, ".omo/plans/p.md", { subagent_type: "plan-reviewer" })
  const reminder = AGENT_INTERACTION_POLICIES["plan-reviewer"].sendDenialReminder

  expect((await runTaskSend(setup.manager, { to: id, message: "more" }, "parent")).text).toBe(reminder)
  setup.sessions.settle(".omo/plans/p.md", completed("review"))
  await setup.manager.waitFor(id)
  expect((await runTaskSend(setup.manager, { to: id, message: "more" }, "parent")).details).toMatchObject({ kind: "one_shot_agent" })
  expect(setup.sessions.child(".omo/plans/p.md").prompts).toHaveLength(1)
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

test("#given 61 transcript lines and an over-cap transcript #when rendered #then the default tail keeps 60 and the cap elides the middle", () => {
  const lines = Array.from({ length: 61 }, (_, index): TranscriptEntry => ({ kind: "assistant", text: `line ${index}` }))
  const tail = renderTranscript(lines, { mode: "tail", tailLines: 60 })
  expect(tail.text.split("\n")).toHaveLength(60)
  expect(tail.text.startsWith("assistant: line 1\n")).toBe(true)
  expect(tail.truncated).toBe(true)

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
    await Promise.resolve()

    expect(reopened.get(id)?.status).toBe(status)
    const continued = session.prompts.at(-1)?.text === "Continue the interrupted task from where you left off."
    expect(continued).toBe(resumeChildren)
    expect(setup.sessions.sessions.size).toBe(1)
  },
)
