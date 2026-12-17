// omo packages/senpi-task/src/dag/e2e-happy.test.ts (oh-my-openagent 26b30fd7af)의 시험을 opencode 세션에 맞췄다.
// allow: SIZE_OK — 원본 인수 시험의 공유 준비 코드와 시험 순서를 유지한다.
import { afterEach, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DagDefinition, DagNodeInput } from "../../../../src/workflow/engine/dag/graph"
import type { DagFileStore } from "../../../../src/workflow/engine/dag/store"
import type { DagNodeId, DagRunEvent, DagRunId } from "../../../../src/workflow/engine/dag/types"
import { createE2eFixture, type E2eFixture, identityMaterializer, parentSessionId, rootSessionId } from "./__fixtures__/controlled-dag-e2e"
import { ControlledRunner as HeldRunner, ImmediateRunner } from "./__fixtures__/controlled-runner"

const cleanupRoots: string[] = []
afterEach(() => {
  for (const root of cleanupRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function e2eFixture({ runner = new ImmediateRunner() }: { readonly runner?: HeldRunner } = {}) {
  const project = fs.mkdtempSync(join(tmpdir(), "happy-"))
  cleanupRoots.push(project)
  return { ...createE2eFixture({ project, runner, materializeSkills: identityMaterializer }), runner }
}

function categoryNode(id: string, dependsOn: readonly string[] = [], category = "quick"): DagNodeInput {
  return { id, prompt: `do ${id}`, category, ...(dependsOn.length === 0 ? {} : { dependsOn }) }
}

function agentNode(id: string, dependsOn: readonly string[] = [], agent = "explore"): DagNodeInput {
  return { id, prompt: `do ${id}`, subagent_type: agent, ...(dependsOn.length === 0 ? {} : { dependsOn }) }
}

function definition(key: string, nodes: readonly DagNodeInput[]): DagDefinition {
  return { key, name: key.replaceAll("-", " "), nodes }
}

function eventSequence(events: readonly DagRunEvent[]): readonly string[] {
  return events.map((event) => {
    switch (event.type) {
      case "dag.node.transitioned":
        return `${event.type}:${event.nodeId}:${event.from}>${event.to}`
      case "dag.node.task-attached":
        return `${event.type}:${event.nodeId}`
      case "dag.wave.started":
      case "dag.wave.completed":
        return `${event.type}:${event.waveIndex}:[${event.nodeIds.join(",")}]`
      default:
        return event.type
    }
  })
}

function expectedSuccessSequence(waves: readonly (readonly string[])[]): readonly string[] {
  return [
    "dag.run.created",
    "dag.run.started",
    ...waves.flatMap((nodeIds, waveIndex) => [
      ...nodeIds.map((id) => `dag.node.transitioned:${id}:pending>scheduled`),
      `dag.wave.started:${waveIndex}:[${nodeIds.join(",")}]`,
      ...nodeIds.flatMap((id) => [`dag.node.task-attached:${id}`, `dag.node.transitioned:${id}:scheduled>running`]),
      ...nodeIds.map((id) => `dag.node.transitioned:${id}:running>completed`),
      `dag.wave.completed:${waveIndex}:[${nodeIds.join(",")}]`,
    ]),
    "dag.run.completed",
  ]
}

// Frontier admission interleaves events the barrier used to serialize: a dependent is admitted as
// soon as ITS dependencies settle, so a staggered run emits several wave.started groupings for one
// wave index and a later wave's completed can precede an earlier wave's. Waves here are
// informational groupings over the compiled graph, never execution barriers. A child that settles
// while an admission batch is in flight folds at once and the nodes it unblocks join that batch
// (#10057), so completions interleave with the batch's attachments.
function expectedFrontierSequence(): readonly string[] {
  return [
    "dag.run.created",
    "dag.run.started",
    "dag.node.transitioned:intake:pending>scheduled",
    "dag.node.transitioned:research:pending>scheduled",
    "dag.wave.started:0:[intake,research]",
    "dag.node.task-attached:intake",
    "dag.node.transitioned:intake:scheduled>running",
    "dag.node.task-attached:research",
    "dag.node.transitioned:research:scheduled>running",
    "dag.node.transitioned:intake:running>completed",
    "dag.node.transitioned:design:pending>scheduled",
    "dag.node.transitioned:budget:pending>scheduled",
    "dag.wave.started:1:[design,budget]",
    "dag.node.transitioned:research:running>completed",
    "dag.wave.completed:0:[intake,research]",
    "dag.node.transitioned:evidence:pending>scheduled",
    "dag.wave.started:1:[evidence]",
    "dag.node.task-attached:design",
    "dag.node.transitioned:design:scheduled>running",
    "dag.node.task-attached:budget",
    "dag.node.transitioned:budget:scheduled>running",
    "dag.node.task-attached:evidence",
    "dag.node.transitioned:evidence:scheduled>running",
    "dag.node.transitioned:design:running>completed",
    "dag.node.transitioned:budget:running>completed",
    "dag.node.transitioned:evidence:running>completed",
    "dag.wave.completed:1:[design,evidence,budget]",
    "dag.node.transitioned:build:pending>scheduled",
    "dag.node.transitioned:docs:pending>scheduled",
    "dag.wave.started:2:[build,docs]",
    "dag.node.task-attached:build",
    "dag.node.transitioned:build:scheduled>running",
    "dag.node.task-attached:docs",
    "dag.node.transitioned:docs:scheduled>running",
    "dag.node.transitioned:build:running>completed",
    "dag.node.transitioned:docs:running>completed",
    "dag.wave.completed:2:[build,docs]",
    "dag.node.transitioned:review:pending>scheduled",
    "dag.wave.started:3:[review]",
    "dag.node.task-attached:review",
    "dag.node.transitioned:review:scheduled>running",
    "dag.node.transitioned:review:running>completed",
    "dag.wave.completed:3:[review]",
    "dag.run.completed",
  ]
}

function assertArtifacts(fixture: E2eFixture, runId: DagRunId, key: string, nodeIds: readonly string[]): void {
  expect(fs.existsSync(fixture.store.paths.run(runId))).toBe(true)
  expect(fs.existsSync(fixture.store.paths.key(parentSessionId, key))).toBe(true)
  expect(fs.existsSync(fixture.store.paths.event(runId))).toBe(true)
  for (const nodeId of nodeIds) {
    const path = fixture.store.paths.result(runId, nodeId)
    expect(fs.existsSync(path)).toBe(true)
    expect(fs.readFileSync(path, "utf8")).toBe(`output:${nodeId}`)
  }
}

function runFiles(store: DagFileStore): readonly string[] {
  return fs
    .readdirSync(store.paths.runs)
    .filter((entry) => entry.endsWith(".json"))
    .sort()
}

function within<T>(promise: Promise<T>, ms = 200): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)
    void promise.then(
      (value) => {
        clearTimeout(timeout)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timeout)
        reject(error)
      },
    )
  })
}

describe("DAG happy-path end to end", () => {
  test("#given a linear three-node definition #when the real engine runs #then every event, output, snapshot, and artifact is wave ordered", async () => {
    // given
    const fixture = e2eFixture()
    const input = definition("linear-three", [
      categoryNode("plan"),
      categoryNode("build", ["plan"]),
      agentNode("review", ["build"], "plan-reviewer"),
    ])

    // when
    const started = await fixture.start(input)
    const result = await fixture.wait(started.snapshot.runId)
    await fixture.running(started.snapshot.runId)

    // then
    expect(eventSequence(fixture.events(result.runId))).toEqual(
      expectedSuccessSequence([["plan"], ["build"], ["review"]]),
    )
    expect(result.status).toBe("completed")
    expect(result.snapshot.counts).toEqual(expect.objectContaining({ total: 3, completed: 3 }))
    expect(
      Object.fromEntries(
        Object.entries(result.nodes).map(([id, node]) => [id, node.state === "completed" ? node.output : ""]),
      ),
    ).toEqual({
      plan: "output:plan",
      build: "output:build",
      review: "output:review",
    })
    assertArtifacts(fixture, result.runId, input.key, ["plan", "build", "review"])
  })

  test("#given a diamond fan-out and join #when the real engine runs #then the middle nodes share one admission pass", async () => {
    // given
    const fixture = e2eFixture()
    const input = definition("diamond", [
      categoryNode("root"),
      agentNode("left", ["root"]),
      categoryNode("right", ["root"], "deep"),
      agentNode("join", ["left", "right"], "plan-reviewer"),
    ])

    // when
    const started = await fixture.start(input)
    const result = await fixture.wait(started.snapshot.runId)

    // then
    expect(result.snapshot.waves.map((wave) => wave.nodeIds.map(String))).toEqual([
      ["root"],
      ["left", "right"],
      ["join"],
    ])
    expect(eventSequence(fixture.events(result.runId))).toEqual(
      expectedSuccessSequence([["root"], ["left", "right"], ["join"]]),
    )
    assertArtifacts(fixture, result.runId, input.key, ["root", "left", "right", "join"])
  })

  test("#given eight mixed-route nodes across four waves #when the real engine runs #then routes, membership, events, and outputs stay intact", async () => {
    // given
    const fixture = e2eFixture()
    const input = definition("mixed-eight", [
      categoryNode("intake", [], "quick"),
      agentNode("research", [], "explore"),
      categoryNode("design", ["intake"], "visual-engineering"),
      agentNode("evidence", ["research"], "librarian"),
      categoryNode("budget", ["intake"], "deep"),
      agentNode("build", ["design", "evidence"], "librarian"),
      categoryNode("docs", ["evidence", "budget"], "writing"),
      agentNode("review", ["build", "docs"], "plan-reviewer"),
    ])
    const waves = [["intake", "research"], ["design", "evidence", "budget"], ["build", "docs"], ["review"]]

    // when
    const started = await fixture.start(input)
    const result = await fixture.wait(started.snapshot.runId)

    // then
    expect(result.snapshot.waves.map((wave) => wave.nodeIds.map(String))).toEqual(waves)
    expect(eventSequence(fixture.events(result.runId))).toEqual(expectedFrontierSequence())
    expect(result.snapshot.nodes.map((node) => ({ id: String(node.id), route: node.route }))).toEqual([
      { id: "intake", route: { kind: "category", category: "quick" } },
      { id: "research", route: { kind: "agent", agent: "explore" } },
      { id: "design", route: { kind: "category", category: "visual-engineering" } },
      { id: "evidence", route: { kind: "agent", agent: "librarian" } },
      { id: "budget", route: { kind: "category", category: "deep" } },
      { id: "build", route: { kind: "agent", agent: "librarian" } },
      { id: "docs", route: { kind: "category", category: "writing" } },
      { id: "review", route: { kind: "agent", agent: "plan-reviewer" } },
    ])
    // Launch order follows the frontier, not declaration: budget starts as soon as intake
    // settles, ahead of evidence whose dependency research folded one settlement later.
    expect(
      fixture.runner.startedSpecs.map((spec) => [spec.prompt.replace(/^do /, ""), spec.model, spec.agentType]),
    ).toEqual([
      ["intake", "scripted/quick", undefined],
      ["research", "scripted/explore", "explore"],
      ["design", "scripted/visual-engineering", undefined],
      ["budget", "scripted/deep", undefined],
      ["evidence", "scripted/librarian", "librarian"],
      ["build", "scripted/librarian", "librarian"],
      ["docs", "scripted/writing", undefined],
      ["review", "scripted/plan-reviewer", "plan-reviewer"],
    ])
    expect(
      Object.values(result.nodes).every((node) => node.state === "completed" && node.output.startsWith("output:")),
    ).toBe(true)
    assertArtifacts(
      fixture,
      result.runId,
      input.key,
      input.nodes.map((node) => node.id),
    )
  })

  test("#given a completed run key #when the identical definition starts again #then the same run is reused without a second run file or event", async () => {
    // given
    const fixture = e2eFixture()
    const input = definition("restart-once", [categoryNode("only")])
    const first = await fixture.start(input)
    await fixture.wait(first.snapshot.runId)
    const beforeFiles = runFiles(fixture.store)
    const beforeEvents = eventSequence(fixture.events(first.snapshot.runId))

    // when
    const second = await fixture.start(input)

    // then
    expect(first.reused).toBe(false)
    expect(beforeEvents).toEqual(expectedSuccessSequence([["only"]]))
    expect(second.reused).toBe(true)
    expect(second.snapshot.runId).toBe(first.snapshot.runId)
    expect(second.snapshot.status).toBe("completed")
    expect(runFiles(fixture.store)).toEqual(beforeFiles)
    expect(runFiles(fixture.store)).toHaveLength(1)
    expect(eventSequence(fixture.events(second.snapshot.runId))).toEqual(beforeEvents)
    expect(fixture.runner.startedSpecs).toHaveLength(1)
    assertArtifacts(fixture, second.snapshot.runId, input.key, ["only"])
  })
})

describe("DAG node control end to end", () => {
  test("#given a running node #when a message is sent #then the live child receives it and the node keeps running to completion", async () => {
    // given
    const runner = new HeldRunner()
    const fixture = e2eFixture({ runner })
    const started = await fixture.start(definition("steer-running", [categoryNode("worker")]))
    const runId = started.snapshot.runId
    await runner.whenStarted(1)
    await fixture.attached(runId, "worker" as DagNodeId)

    // when
    const sent = await fixture.send(runId, "worker" as DagNodeId, "prefer the smaller diff")

    // then
    expect(sent.delivery).toBe("steer")
    expect(runner.child("worker").steered).toEqual(["prefer the smaller diff"])
    expect(fixture.manager.record(runId, parentSessionId).nodes[0]?.state).toBe("running")
    expect(fixture.events(runId)).toContainEqual(
      expect.objectContaining({
        type: "dag.node.steered",
        nodeId: "worker",
        delivery: "steer",
      }),
    )

    // and the steered child still settles the node normally
    runner.child("worker").settle({ status: "completed", finalResponse: "output:worker" })
    const result = await fixture.wait(runId)
    expect(result.status).toBe("completed")
    expect(result.nodes.worker).toMatchObject({ state: "completed", output: "output:worker" })
  })

  test("#given a settled run #when retry is followed immediately by wait #then wait blocks until the NEW settle", async () => {
    // given
    const runner = new HeldRunner()
    const fixture = e2eFixture({ runner })
    const started = await fixture.start(
      definition("wait-rearm", [categoryNode("first"), categoryNode("second", ["first"])]),
    )
    const runId = started.snapshot.runId
    await runner.whenStarted(1)
    await fixture.cancel(runId, "operator stop")
    const cancelled = await fixture.wait(runId)

    // when - no await between retry and wait: the synchronous dag.run.resumed must already be durable
    const reentry = fixture.retry(runId)
    const rearmed = fixture.wait(runId)
    let settledEarly = false
    void rearmed.then(() => {
      settledEarly = true
    })
    await runner.whenStarted(2)
    const beforeNewSettle = settledEarly

    // then
    runner.child("first").settle({ status: "completed", finalResponse: "output:first" })
    await runner.whenStarted(3)
    runner.child("second").settle({ status: "completed", finalResponse: "output:second" })
    await reentry.run
    const result = await rearmed
    expect(cancelled.status).toBe("cancelled")
    expect(beforeNewSettle).toBe(false)
    expect(result.status).toBe("completed")
    expect(result.nodes.first).toMatchObject({ state: "completed", output: "output:first" })
    expect(result.nodes.second).toMatchObject({ state: "completed", output: "output:second" })
  })
})
