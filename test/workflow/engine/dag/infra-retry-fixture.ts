// omo packages/senpi-task/src/dag/infra-retry-fixture.ts (oh-my-openagent 26b30fd7af)의 시험을 opencode 세션에 맞췄다.
import { ControlledRunner, failed, createE2eFixture } from "./__fixtures__/controlled-dag-e2e"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveStateDir } from "../../../../src/workflow/engine/store/state-dir"
import { createInMemoryDagStore } from "./__fixtures__/in-memory-store"
import { createDagManager } from "../../../../src/workflow/engine/dag/manager"
import { createDagScheduler } from "../../../../src/workflow/engine/dag/scheduler"
import type { DagDefinition } from "../../../../src/workflow/engine/dag/graph"
import { ownedTaskState } from "../store/__fixtures__/owned-task-state"
import { createDagRunReservations } from "../../../../src/workflow/engine/dag/run-reservations"

export type Outcome = { status: "completed"; finalResponse: string } | { status: "cancelled" } | { status: "error"; failure: { kind: "child-unresponsive" | "child-turn-failed"; message: string } }

export function infraFixture(
  outcome: (name: string, attempt: number) => Outcome,
  scheduleRetry: (callback: () => void, delayMs: number) => () => void = (callback) => {
    queueMicrotask(callback)
    return () => undefined
  },
  now: () => number = Date.now,
) {
  const project = fs.mkdtempSync(join(tmpdir(), "dag-infra-retry-"))
  const starts = new Map<string, number>()
  // These cases assert retry semantics, not crash durability. Real journal commits charge contended
  // host I/O per commit, which is what made two of them exceed the 5 s default under load (#11621),
  // so the DAG journal is kept in memory with identical seq/paging/encoding semantics.
  const stateDir = resolveStateDir(ownedTaskState(project))
  const store = createInMemoryDagStore(stateDir)
  const runner = new ControlledRunner()
  const { taskManager, taskStore } = createE2eFixture({ project, runner, store })
  runner.onStart = (session, prompt) => {
    const attempt = (starts.get(prompt) ?? 0) + 1
    starts.set(prompt, attempt)
    const result = outcome(prompt, attempt)
    const id = session.creation.metadata.taskId
    switch (result.status) {
      case "completed": return session.settle(result)
      case "error":
        taskStore.mutate(id, (task) => ({ ...task, failure_kind: result.failure.kind }))
        return session.settle(failed(prompt))
      case "cancelled": void taskManager.cancelTask(id); return
      default: throw new Error(String(result satisfies never))
    }
  }
  const manager = createDagManager({ store })
  return {
    starts,
    store,
    taskStore,
    taskManager,
    async scheduler(nodes: DagDefinition["nodes"]) {
      const started = await manager.start({
        definition: { key: "infra-retry", name: "Infrastructure retry", nodes },
        parentSessionId: "parent-infra-retry",
        rootSessionId: "parent-infra-retry",
      })
      const options = {
        store,
        taskManager,
        initialRecord: manager.record(started.snapshot.runId, "parent-infra-retry"),
        scheduleRetry,
        now,
        reservations: createDagRunReservations(),
      }
      return createDagScheduler(options)
    },
    cleanup() {
      fs.rmSync(project, { recursive: true, force: true })
    },
  }
}

export function success(): Outcome {
  return { status: "completed", finalResponse: "done" }
}

export function infrastructureFailure(): Outcome {
  return {
    status: "error",
    failure: { kind: "child-unresponsive", message: "synthetic infrastructure failure" },
  }
}

export function dagNode(id: string, dependsOn: readonly string[] = []) {
  return { id, prompt: id, category: "quick", dependsOn }
}

export class RetryClock {
  readonly delays: number[] = []
  readonly #scheduled: Array<{ readonly callback: () => void; readonly at: number; cancelled: boolean }> = []
  readonly #waiters: Array<{ readonly count: number; readonly resolve: () => void }> = []
  #time = Date.parse("2026-10-19T00:00:00.000Z")

  readonly now = (): number => this.#time
  readonly schedule = (callback: () => void, delayMs: number): (() => void) => {
    const timer = { callback, at: this.#time + delayMs, cancelled: false }
    this.delays.push(delayMs)
    this.#scheduled.push(timer)
    for (const waiter of this.#waiters) {
      if (this.delays.length >= waiter.count) waiter.resolve()
    }
    return () => {
      timer.cancelled = true
    }
  }

  whenScheduled(count: number): Promise<void> {
    if (this.delays.length >= count) return Promise.resolve()
    return new Promise((resolve) => this.#waiters.push({ count, resolve }))
  }

  advance(): void {
    const timer = this.#scheduled.shift()
    if (timer === undefined) throw new Error("no retry timer scheduled")
    this.#time = timer.at
    if (!timer.cancelled) timer.callback()
  }
}
