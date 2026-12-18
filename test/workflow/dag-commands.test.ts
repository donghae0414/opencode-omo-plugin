// omo packages/omo-senpi/src/components/task/dag-commands.test.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
// senpi의 `ctx.ui.notify` 대신 `runDagCommand`의 출력 함수를 기록한다. omo의 "세션 id 없음" 시험은 opencode 명령이 언제나 세션 id를
// 받으므로 옮기지 않았다. 등록 시험은 opencode 명령(`command.transform`)과 패널 표시(`kind: "dag"`)를 본다.
import { describe, expect, it } from "bun:test"
import type { Notice } from "../../src/goal/notice.ts"
import {
  registerDagCommand,
  runDagCommand,
  type DagCommandManager,
  type DagCommandNode,
  type DagCommandRunSnapshot,
  type DagCommandRunSummary,
  type DagCommandTaskRecord,
} from "../../src/workflow/dag-commands.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import type { FakeServerContext } from "../helpers/fake-context.ts"

type Command = Parameters<Parameters<Parameters<FakeServerContext["command"]["transform"]>[0]>[0]["add"]>[0]
type Shown = { readonly message: string; readonly type: string; readonly panel: boolean }

function node(overrides: Partial<DagCommandNode> & { id: string }): DagCommandNode {
  return {
    state: "completed",
    route: { kind: "category", category: "quick" },
    dependsOn: [],
    attempt: 1,
    ...overrides,
  }
}

// 다이아몬드이다: seed가 left와 right로 갈라지고, 둘이 join으로 모인다. left가 느린 쪽이므로 critical path는
// seed -> left -> join이고, left가 join을 막는 bottleneck이다.
function diamondSnapshot(): DagCommandRunSnapshot {
  return {
    runId: "dag_diamond",
    name: "release audit",
    status: "running",
    createdAt: "2026-08-14T00:00:00.000Z",
    nodes: [
      node({
        id: "seed",
        label: "collect inputs",
        state: "completed",
        route: { kind: "category", category: "quick" },
        taskId: "st_seed",
        startedAt: "2026-08-14T00:00:00.000Z",
        completedAt: "2026-08-14T00:00:02.000Z",
      }),
      node({
        id: "left",
        label: "deep review",
        state: "running",
        route: { kind: "agent", agent: "reviewer", model: "anthropic/claude-opus-4-1" },
        dependsOn: ["seed"],
        taskId: "st_left",
        attempt: 2,
        startedAt: "2026-08-14T00:00:02.000Z",
      }),
      node({
        id: "right",
        label: "quick lint",
        state: "failed",
        route: { kind: "category", category: "quick" },
        dependsOn: ["seed"],
        taskId: "st_right",
        startedAt: "2026-08-14T00:00:02.000Z",
        completedAt: "2026-08-14T00:00:03.000Z",
        error: { code: "task_error", message: "lint exited 1" },
      }),
      node({ id: "join", label: "merge report", state: "blocked", dependsOn: ["left", "right"] }),
    ],
    edges: [
      { from: "seed", to: "left" },
      { from: "seed", to: "right" },
      { from: "left", to: "join" },
      { from: "right", to: "join" },
    ],
    waves: [
      { index: 0, nodeIds: ["seed"] },
      { index: 1, nodeIds: ["left", "right"] },
      { index: 2, nodeIds: ["join"] },
    ],
    criticalPath: ["seed", "left", "join"],
    bottlenecks: [{ nodeId: "left", blockedCount: 1 }],
  }
}

function fakeManager(
  summaries: readonly DagCommandRunSummary[],
  snapshots: Readonly<Record<string, DagCommandRunSnapshot>> = {},
  tasks: Readonly<Record<string, DagCommandTaskRecord>> = {},
): DagCommandManager {
  return {
    list: (parentSessionId) => summaries.filter((summary) => summary.parentSessionId === parentSessionId),
    snapshot: (runId, parentSessionId) => {
      const found = snapshots[runId]
      if (found === undefined) throw new Error(`unknown dag run "${runId}"`)
      const owner = summaries.find((summary) => summary.runId === runId)?.parentSessionId
      if (owner !== undefined && owner !== parentSessionId)
        throw new Error(`dag run "${runId}" belongs to another session`)
      return found
    },
    taskRecord: (taskId) => tasks[taskId],
  }
}

function summary(overrides: Partial<DagCommandRunSummary> & { runId: string }): DagCommandRunSummary {
  return {
    name: "run",
    parentSessionId: "session-a",
    status: "running",
    createdAt: "2026-08-14T00:00:00.000Z",
    updatedAt: "2026-08-14T00:00:05.000Z",
    counts: { total: 4, completed: 1, running: 1, failed: 0 },
    ...overrides,
  }
}

async function invoke(manager: DagCommandManager, args: string, sessionId = "session-a"): Promise<Shown[]> {
  const shown: Shown[] = []
  await runDagCommand(manager, args, sessionId, async (message, type, panel = false) => {
    shown.push({ message, type, panel })
  })
  return shown
}

const lines = (shown: readonly Shown[]) => shown.map((entry) => entry.message).join("\n").split("\n")

describe("registerDagCommand", () => {
  it("#given the plugin registers commands #when /dag runs with no argument #then the list opens as a dag panel notice", async () => {
    // given
    const host = createFakeServerContext()
    const notices: Array<{ sessionID: string; notice: Notice }> = []
    await registerDagCommand(host.context.command, {
      manager: fakeManager([summary({ runId: "dag_mine", name: "release audit" })]),
      notify: async (sessionID, notice) => {
        notices.push({ sessionID, notice })
      },
    })
    const command = host.commands().find(({ name }) => name === "dag")

    // when
    await command?.execute({ sessionID: "session-a", prompt: { text: "" }, delivery: "queue" } as Parameters<Command["execute"]>[0])

    // then
    expect(notices).toEqual([{
      sessionID: "session-a",
      notice: { variant: "info", title: "/dag", message: "release audit (dag_mine) running 1/4 done, 1 running", kind: "dag" },
    }])
  })

  it("#given an unknown run id #when /dag <id> runs through the command #then a warning toast carries no panel kind", async () => {
    // given
    const host = createFakeServerContext()
    const notices: Notice[] = []
    await registerDagCommand(host.context.command, {
      manager: fakeManager([]),
      notify: async (_sessionID, notice) => {
        notices.push(notice)
      },
    })

    // when
    await host.commands().find(({ name }) => name === "dag")
      ?.execute({ sessionID: "session-a", prompt: { text: "dag_nope" }, delivery: "queue" } as Parameters<Command["execute"]>[0])

    // then
    expect(notices).toEqual([{ variant: "warning", title: "/dag", message: 'No dag run "dag_nope" in this session.' }])
  })
})

describe("runDagCommand", () => {
  it("#given runs in two sessions #when /dag runs with no argument #then this session's runs print with statuses", async () => {
    // given
    const mine = summary({ runId: "dag_mine", name: "release audit", status: "running" })
    const done = summary({
      runId: "dag_done",
      name: "nightly sweep",
      status: "completed",
      counts: { total: 3, completed: 3, running: 0, failed: 0 },
    })
    const other = summary({ runId: "dag_other", name: "foreign", parentSessionId: "session-b" })

    // when
    const shown = await invoke(fakeManager([mine, done, other]), "")

    // then
    const printed = shown.map((entry) => entry.message).join("\n")
    expect(printed).toContain("dag_mine")
    expect(printed).toContain("release audit")
    expect(printed).toContain("running")
    expect(printed).toContain("dag_done")
    expect(printed).toContain("completed")
    expect(printed).not.toContain("dag_other")
    expect(shown.map((entry) => entry.panel)).toEqual([true])
  })

  it("#given a diamond run #when /dag <id> runs #then waves group nodes with dependency annotations", async () => {
    // given
    const manager = fakeManager([summary({ runId: "dag_diamond", name: "release audit" })], { dag_diamond: diamondSnapshot() })

    // when
    const printed = lines(await invoke(manager, "dag_diamond"))

    // then 트리는 wave로 묶이고, 의존이 있는 노드는 기다리는 노드를 적는다
    expect(printed.filter((line) => line.startsWith("wave "))).toEqual(["wave 1/3", "wave 2/3", "wave 3/3"])
    const seedLine = printed.find((line) => line.includes("collect inputs"))
    const leftLine = printed.find((line) => line.includes("deep review"))
    const joinLine = printed.find((line) => line.includes("merge report"))
    expect(seedLine).not.toContain("after ")
    expect(leftLine).toContain("after seed")
    expect(joinLine).toContain("after left, right")
    // and 노드 줄은 wave 줄 아래에 들여 쓴다
    expect(leftLine?.startsWith("  ")).toBe(true)
  })

  it("#given a diamond run #when /dag <id> runs #then per-node state, route, model, attempt, duration and error render", async () => {
    // given
    const tasks: Record<string, DagCommandTaskRecord> = {
      st_left: { model: "anthropic/claude-opus-4-1", resolved_model: { display: "opus-4.1-high" } },
    }
    const manager = fakeManager([summary({ runId: "dag_diamond" })], { dag_diamond: diamondSnapshot() }, tasks)

    // when
    const printed = lines(await invoke(manager, "dag_diamond"))

    // then
    const leftLine = printed.find((line) => line.includes("deep review")) ?? ""
    expect(leftLine).toContain("running")
    expect(leftLine).toContain("agent:reviewer")
    expect(leftLine).toContain("model:opus-4.1-high")
    expect(leftLine).toContain("x2")
    const seedLine = printed.find((line) => line.includes("collect inputs")) ?? ""
    expect(seedLine).toContain("category:quick")
    expect(seedLine).toContain("2.0s")
    const rightLine = printed.find((line) => line.includes("quick lint")) ?? ""
    expect(rightLine).toContain("error: task_error lint exited 1")
  })

  it("#given a task record without a display name #when /dag <id> runs #then the record's model is the model", async () => {
    // given 이 플러그인의 task 기록은 resolved_model.display가 없을 수 있다
    const tasks: Record<string, DagCommandTaskRecord> = { st_left: { model: "openai/gpt-6-luna", resolved_model: {} } }
    const manager = fakeManager([summary({ runId: "dag_diamond" })], { dag_diamond: diamondSnapshot() }, tasks)

    // when
    const printed = lines(await invoke(manager, "dag_diamond"))

    // then
    expect(printed.find((line) => line.includes("deep review"))).toContain("model:openai/gpt-6-luna")
  })

  it("#given a diamond run #when /dag <id> runs #then the critical path and bottleneck are marked", async () => {
    // given 느린 쪽(left)이 critical path에 있고 join을 막는다
    const manager = fakeManager([summary({ runId: "dag_diamond" })], { dag_diamond: diamondSnapshot() })

    // when
    const shown = await invoke(manager, "dag_diamond")

    // then critical path의 노드만 표시를 가진다
    const printed = shown.map((entry) => entry.message).join("\n")
    const rows = printed.split("\n")
    expect(rows.find((line) => line.includes("deep review"))).toContain("*critical*")
    expect(rows.find((line) => line.includes("quick lint"))).not.toContain("*critical*")
    expect(printed).toContain("critical path: seed -> left -> join")
    expect(printed).toContain("bottleneck: left blocks 1")
    expect(shown.map((entry) => entry.panel)).toEqual([true])
  })

  it("#given a retried run #when /dag <id> runs #then only re-run nodes carry the xN badge and the failure line names its code", async () => {
    // given left는 retry 뒤 시도 2이고, seed와 right는 다시 실행하지 않았다
    const manager = fakeManager([summary({ runId: "dag_diamond" })], { dag_diamond: diamondSnapshot() })

    // when
    const printed = lines(await invoke(manager, "dag_diamond"))

    // then
    expect(printed.find((line) => line.includes("deep review"))).toContain("x2")
    expect(printed.find((line) => line.includes("collect inputs"))).not.toContain("x2")
    expect(printed.find((line) => line.includes("quick lint"))).toContain("error: task_error lint exited 1")
  })

  it("#given an amended run #when /dag <id> runs #then the header carries an amended xN marker", async () => {
    // given 정의를 두 번 amend했다
    const snapshot = {
      ...diamondSnapshot(),
      amendHistory: [{ at: "2026-08-14T00:01:00.000Z" }, { at: "2026-08-14T00:02:00.000Z" }],
    }
    const manager = fakeManager([summary({ runId: "dag_diamond" })], { dag_diamond: snapshot })

    // when
    const header = lines(await invoke(manager, "dag_diamond"))[0] ?? ""

    // then
    expect(header).toBe("release audit (dag_diamond) running 4 nodes, 3 waves, amended x2")
  })

  it("#given a run that was never amended #when /dag <id> runs #then no amended marker renders", async () => {
    // given
    const manager = fakeManager([summary({ runId: "dag_diamond" })], { dag_diamond: { ...diamondSnapshot(), amendHistory: [] } })

    // when
    const shown = await invoke(manager, "dag_diamond")

    // then
    expect(shown.map((entry) => entry.message).join("\n")).not.toContain("amended")
  })

  it("#given an unknown run id #when /dag <id> runs #then it notifies instead of throwing", async () => {
    // given 다른 run만 아는 manager
    const manager = fakeManager([summary({ runId: "dag_known" })], { dag_known: diamondSnapshot() })

    // when
    const shown = await invoke(manager, "dag_nope")

    // then
    expect(shown).toHaveLength(1)
    expect(shown[0]?.message).toContain("dag_nope")
    expect(shown[0]?.message).toContain("No dag run")
    expect(shown[0]?.type).toBe("warning")
    expect(shown[0]?.panel).toBe(false)
  })

  it("#given a session with zero runs #when /dag runs #then the empty state prints", async () => {
    // given
    const manager = fakeManager([summary({ runId: "dag_other", parentSessionId: "session-b" })])

    // when
    const shown = await invoke(manager, "")

    // then
    expect(shown).toEqual([{ message: "No dag runs in this session.", type: "info", panel: false }])
  })
})
