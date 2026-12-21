// sidebar task 기록 칸(AGENTS)과 `/task-kill`의 TUI 부분이다. 기대 줄과 문장은 omo packages/omo-senpi/src/components/side-panel/sections/agents.ts,
// data/child-output.ts, task/commands.ts(oh-my-openagent 26b30fd7af)의 것이다. 자식의 모양은 실제 opencode serve의 `children` 답(qa E134)과 같다.
import { expect, test } from "bun:test"
import type { TaskChild, TaskKillOption } from "../../src/rpc.ts"
import { taskRpc } from "../../src/rpc.ts"
import { buildAgentCardRows, buildAgentRows, childOutputRows, compactCost, compactTokens, duration } from "../../src/tui/agent-rows.ts"
import { createTaskFeed, runTaskKill, type TaskUiContext } from "../../src/tui/tasks.tsx"
import { createFakeTuiRpc } from "../helpers/fake-tui-rpc.ts"

const settled = () => new Promise<void>((resolve) => setImmediate(resolve))
const START = 1_000_000
const running: TaskChild = { id: "st_01a29439", name: "E134 reader", category: "quick", status: "running", host: "opencode", startedAt: START }
const finished: TaskChild = { ...running, id: "st_01a2943a", name: "audit", status: "finished", finishedAt: START + 75_000, turns: 3, tokens: 12_345, cost: 0.0123 }

test("#given a running and a finished child #when the AGENTS block is built #then omo's heading, glyphs and elapsed times", () => {
  // given / when
  const rows = buildAgentRows([running, finished, { ...running, id: "st_01a2943b", name: "held", status: "resuming", parkedReason: "parent session restarted" }],
    START + 12_000)

  // then
  expect(rows).toEqual([
    { text: "AGENTS  1 running · 1 parked · 1 done", color: "accent" },
    { text: "● E134 reader  12s", color: "text", id: "st_01a29439" },
    { text: "✓ audit  1m15", color: "muted", id: "st_01a2943a" },
    { text: "‖ held", color: "muted", id: "st_01a2943b" },
  ])
})

test("#given no children #when the AGENTS block is built #then there is no block", () => {
  expect(buildAgentRows([], START)).toEqual([])
})

test("#given a finished child #when its card is built #then omo's fields in order with compact numbers", () => {
  expect(buildAgentCardRows(finished, START + 999_000).map((row) => row.text)).toEqual([
    "status  ✓ finished",
    "elapsed 1m15",
    "categoryquick",
    "runs    opencode",
    "turns   3",
    "tokens  12.3K",
    "cost    $0.01",
    "id      st_01a2943a",
  ])
})

test("#given transcript text #when the card body is built #then lines are colored by prefix and an empty or capped text says so", () => {
  expect(childOutputRows("tool: bash\ntool[error]: read\nassistant: done", false).map((row) => row.color)).toEqual(["muted", "error", "text"])
  expect(childOutputRows("", true)).toEqual([
    { text: "(no transcript recorded for this task)", color: "dim" },
    { text: "(earlier output elided by the task engine's transcript cap)", color: "dim" },
  ])
})

test("#given boundary values #when formatted #then omo's units", () => {
  expect([duration(59_999), duration(3_600_000), compactTokens(999_999), compactCost(0), compactCost(12.34)]).toEqual(["59s", "1h00", "1M", "$0", "$12.3"])
})

/** `/task-kill` dialog가 고르는 값과 확인 답을 정하고, 부른 순서를 적는 fake TUI이다. */
function killHost(options: { readonly tasks: readonly TaskKillOption[]; readonly pick?: string; readonly confirm?: boolean; readonly route?: "home" }) {
  const calls: string[] = []
  const toasts: string[] = []
  const context = {
    ui: {
      router: { current: () => options.route === "home" ? { type: "home" as const } : { type: "session" as const, sessionID: "s" } },
      toast: { show: ({ message }: { readonly message: string }) => void toasts.push(message) },
      dialog: {
        show: () => undefined, set: () => undefined, clear: () => undefined,
        async select(input: { readonly title: string; readonly options: readonly { readonly title: string; readonly value: unknown }[] }) {
          calls.push(`select ${input.title}: ${input.options.map((option) => `${option.title}=${String(option.value)}`).join(", ")}`)
          return options.pick
        },
        async confirm(input: { readonly title: string; readonly message: string }) {
          calls.push(`confirm ${input.title}: ${input.message}`)
          return options.confirm
        },
      },
    },
  } as unknown as TaskUiContext
  const feed = {
    cancellable: async (sessionID: string) => {
      calls.push(`cancellable ${sessionID}`)
      return options.tasks
    },
    cancel: async (sessionID: string, taskId: string) => {
      calls.push(`cancel ${sessionID} ${taskId}`)
      return `Cancelled ${taskId}.`
    },
  }
  return { context, feed, calls, toasts }
}

const option: TaskKillOption = { taskId: "st_01a29439", title: "E133 sleeper (st_01a29439) running" }

test("#given one cancellable task #when /task-kill picks and confirms it #then omo's select, confirm, cancel and toast", async () => {
  // given
  const host = killHost({ tasks: [option], pick: option.taskId, confirm: true })

  // when
  await runTaskKill(host.context, host.feed)

  // then
  expect(host.calls).toEqual([
    "cancellable s",
    "select Cancel which task?: E133 sleeper (st_01a29439) running=st_01a29439",
    "confirm Cancel task: Cancel st_01a29439?",
    "cancel s st_01a29439",
  ])
  expect(host.toasts).toEqual(["Cancelled st_01a29439."])
})

test("#given the confirm is declined or the select dismissed #when /task-kill #then nothing is cancelled and nothing is said", async () => {
  for (const choice of [{ pick: option.taskId, confirm: false }, { pick: undefined }]) {
    const host = killHost({ tasks: [option], ...choice })
    await runTaskKill(host.context, host.feed)
    expect(host.calls.some((call) => call.startsWith("cancel "))).toBe(false)
    expect(host.toasts).toEqual([])
  }
})

test("#given no cancellable task or no session on screen #when /task-kill #then omo's empty text and no dialog", async () => {
  for (const setup of [{ tasks: [] }, { tasks: [option], route: "home" as const }]) {
    const host = killHost(setup)
    await runTaskKill(host.context, host.feed)
    expect(host.calls.filter((call) => !call.startsWith("cancellable"))).toEqual([])
    expect(host.toasts).toEqual(["No cancellable tasks."])
  }
})

test("#given a followed session #when the server says its records changed #then the children are fetched again, and other sessions are not", async () => {
  // given
  const host = createFakeTuiRpc()
  const answers: TaskChild[][] = [[running], [{ ...running, status: "cancelled", finishedAt: START + 5_000 }]]
  let calls = 0
  host.setRpcCall(async ({ rpcID, method }) => {
    if (rpcID !== taskRpc.id || method !== "children") throw new Error(`unexpected ${rpcID}.${method}`)
    return { output: { children: answers[Math.min(calls++, answers.length - 1)] } }
  })
  const feed = createTaskFeed(host.context, () => {})
  const shown: Array<readonly TaskChild[]> = []
  feed.follow("s", (children) => void shown.push(children))
  await settled()

  // when
  await host.publishRpc(taskRpc, "changed", { sessionID: "other" })
  await host.publishRpc(taskRpc, "changed", { sessionID: "s" })
  await settled()

  // then
  expect(shown.map((children) => children.map((child) => child.status))).toEqual([["running"], ["cancelled"]])
  expect(calls).toBe(2)
})
