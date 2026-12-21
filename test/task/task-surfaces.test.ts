// `/tasks`, `/task-kill`의 서버 부분, task 기록 칸의 자료를 실제 어댑터와 ControlledRunner로 본다(task-fixture.ts).
// 기대 문장은 omo packages/omo-senpi/src/components/task/commands.ts와 status-row-format.ts(oh-my-openagent 26b30fd7af)의 문장이다.
// 실제 opencode serve(qa E132)에서 category 자식의 기록은 `agent_type`이 category와 같고 모델이 없으면 `model: "default"`이었다. 그때 줄은
// `E132 sleeper (st_…) agent:quick→category:quick(default) mode:opencode status:running`이었다. omo의 category 기록은 `agent_type`이
// 없으므로 줄은 `category:quick`이어야 한다.
import { afterEach, expect, test } from "bun:test"
import { runTaskTool } from "../../src/task/execute"
import { cancelChosenTask, cancellableTasks, childTranscript, runTasksCommand, taskChildren } from "../../src/task/surfaces"
import { completed } from "../workflow/engine/dag/__fixtures__/controlled-runner"
import { closeFixtures, fixture } from "./task-fixture"

afterEach(closeFixtures)

async function spawn(setup: ReturnType<typeof fixture>, prompt: string, extra: { readonly task_summary?: string } = {}) {
  const started = await runTaskTool(setup.deps, { prompt, run_in_background: true, category: "quick", ...extra }, setup.call)
  await setup.sessions.whenStarted(setup.sessions.startedSpecs.length)
  return started.details.task_id
}

async function tasksText(setup: ReturnType<typeof fixture>, args: string, sessionId = "parent") {
  const shown: Array<{ readonly message: string; readonly panel: boolean }> = []
  await runTasksCommand(setup.manager, args, sessionId, async (message, panel) => void shown.push({ message, panel }))
  return shown
}

test("#given a running category child #when /tasks #then one omo row in a panel with the category route and no agent", async () => {
  // given
  const setup = fixture()
  const id = await spawn(setup, "work", { task_summary: "audit" })

  // when
  const shown = await tasksText(setup, "")

  // then
  expect(shown).toEqual([{ message: `audit (${id}) category:quick(test/model) mode:opencode status:running`, panel: true }])
})

test("#given a child whose route set no model #when /tasks #then the row shows the category without the default slot key", async () => {
  // given
  const setup = fixture({ route: async (spec) => ({ agent: spec.category ?? "none", prompt: spec.prompt }) })
  const id = await spawn(setup, "work", { task_summary: "audit" })

  // when
  const shown = await tasksText(setup, "")

  // then
  expect(shown.map((entry) => entry.message)).toEqual([`audit (${id}) category:quick mode:opencode status:running`])
})

test("#given a finished child #when /tasks #then its status is completed with omo's progress head", async () => {
  // given
  const setup = fixture()
  const id = await spawn(setup, "work", { task_summary: "audit" })
  setup.sessions.settle("work", completed("work"))
  await setup.manager.waitFor(id)

  // when
  const [shown] = await tasksText(setup, "")

  // then
  expect(shown?.message).toBe(`audit (${id}) category:quick(test/model) mode:opencode status:completed progress:output:work`)
})

test("#given a task in another session only #when /tasks and /tasks --all #then omo's empty text names the count, and --all lists it", async () => {
  // given
  const setup = fixture()
  const id = await spawn(setup, "work", { task_summary: "audit" })

  // when
  const empty = await tasksText(setup, "", "other")
  const all = await tasksText(setup, "--all", "other")

  // then
  expect(empty).toEqual([{ message: "No tasks in this session. /tasks --all lists every session's tasks (1 in other sessions).", panel: false }])
  expect(all).toEqual([{ message: `audit (${id}) category:quick(test/model) mode:opencode status:running`, panel: true }])
})

test("#given no tasks anywhere #when /tasks and /tasks --all #then omo's two empty texts as toasts", async () => {
  // given
  const setup = fixture()

  // when
  const texts = [...await tasksText(setup, ""), ...await tasksText(setup, "--all")]

  // then
  expect(texts).toEqual([
    { message: "No tasks in this session. /tasks --all lists every session's tasks.", panel: false },
    { message: "No tasks in all sessions.", panel: false },
  ])
})

test("#given a running child #when /task-kill picks it #then omo's option, the child is stopped with the /task-kill reason, and no option remains", async () => {
  // given
  const setup = fixture()
  const id = await spawn(setup, "work", { task_summary: "audit" })

  // when
  const options = cancellableTasks(setup.manager, "parent")
  const text = await cancelChosenTask(setup.manager, "parent", id)

  // then
  expect(options).toEqual([{ taskId: id, title: `audit (${id}) running` }])
  expect(text).toBe(`Cancelled ${id}.`)
  expect(setup.sessions.child("work").stops.aborted).toBe(1)
  expect(setup.manager.get(id)).toMatchObject({ status: "cancelled", error_message: "/task-kill" })
  expect(cancellableTasks(setup.manager, "parent")).toEqual([])
})

test("#given a child of another session #when /task-kill's cancel names it #then not found and the child keeps running", async () => {
  // given
  const setup = fixture()
  const id = await spawn(setup, "work")

  // when
  const text = await cancelChosenTask(setup.manager, "other", id)

  // then
  expect(text).toBe(`No task found for "${id}".`)
  expect(setup.manager.get(id)?.status).toBe("running")
})

test("#given a child that runs, then finishes #when the record view reads it #then running without an end, then finished with one, and each write names the parent", async () => {
  // given
  const changed: string[] = []
  const setup = fixture({ recordChanged: (sessionId) => changed.push(sessionId) })
  const id = await spawn(setup, "work", { task_summary: "audit" })

  // when
  const running = taskChildren(setup.manager, "parent")
  setup.sessions.settle("work", completed("work"))
  await setup.manager.waitFor(id)
  const finished = taskChildren(setup.manager, "parent")

  // then
  expect(running).toEqual([expect.objectContaining({ id, name: "audit", category: "quick", model: "test/model", status: "running", host: "opencode" })])
  expect(running[0]?.finishedAt).toBeUndefined()
  expect(finished[0]?.status).toBe("finished")
  expect(finished[0]?.finishedAt).toBeNumber()
  expect(taskChildren(setup.manager, "other")).toEqual([])
  expect(changed.length).toBeGreaterThan(0)
  expect(new Set(changed)).toEqual(new Set(["parent"]))
})

test("#given a finished child with a transcript #when its output is read from its session and another #then the task_output full text, then nothing", async () => {
  // given
  const setup = fixture()
  const id = await spawn(setup, "work")
  setup.sessions.settle("work", completed("work"))
  await setup.manager.waitFor(id)
  const deps = { manager: setup.manager, readTranscript: async () => [{ kind: "tool" as const, tool: "bash", is_error: false }, { kind: "assistant" as const, text: "done" }] }

  // when
  const own = await childTranscript(deps, "parent", id)
  const other = await childTranscript(deps, "other", id)

  // then
  expect(own).toEqual({ text: "tool: bash\nassistant: done", truncated: false })
  expect(other).toEqual({ text: "", truncated: false })
})
