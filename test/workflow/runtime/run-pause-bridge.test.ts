// omo packages/omo-senpi/src/components/task/run-pause-bridge.test.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
// 마지막 시험("the real session_start bridge ...")은 senpi의 session_start 사건과 senpi-task 엔진을 쓰므로 옮기지 않았다.
// opencode에서 같은 순서(플러그인 시작 때 Stop 복원)는 `dag-user-stop.test.ts`가 본다.
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AdmissionBarrier } from "../../../src/workflow/engine/pause/admission-barrier"
import { PauseRegistry } from "../../../src/workflow/engine/pause/registry"
import { RunPauseController, type RunPauseEffects } from "../../../src/workflow/engine/pause/run-controller"
import type { EnginePauseState } from "../../../src/workflow/engine/pause/ports"
import { EngineRunPauseBridge } from "../../../src/workflow/runtime/run-pause-bridge"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const held = (pauseSeq: number): EnginePauseState => ({
  pauseSeq,
  holds: [{ kind: "session_hold", key: `session_hold:${pauseSeq}` }],
})

function fixture(overrides: Partial<RunPauseEffects> = {}) {
  const root = mkdtempSync(join(tmpdir(), "run-pause-bridge-"))
  roots.push(root)
  const barrier = new AdmissionBarrier()
  const registry = new PauseRegistry(root, barrier)
  const calls: string[] = []
  const cutoffs: number[] = []
  const effects: RunPauseEffects = {
    snapshot: () => [
      {
        key: "child",
        kind: "task",
        taskId: "child",
        runRef: { kind: "task", id: "child" },
        state: "pending",
        at: "2026-01-01",
      },
    ],
    quiesce: () => {
      calls.push("quiesce")
    },
    addFences: async () => {
      calls.push("fence")
    },
    pause: async () => ({ kind: "held", childSeq: 8 }),
    dispatchGuidance: async () => {
      calls.push("guidance")
    },
    resume: async (_participant, request) => {
      cutoffs.push(request.childSeqCutoff ?? -1)
      calls.push("resume")
      return { kind: "resumed", turnId: "turn-1" }
    },
    install: async () => {
      calls.push("install")
    },
    acknowledgeInstalled: async () => {
      calls.push("installed")
    },
    cancel: async () => undefined,
    ...overrides,
  }
  const controller = new RunPauseController(registry, effects)
  let state: EnginePauseState | undefined = held(7)
  const bridge = new EngineRunPauseBridge(controller, { getPauseState: () => state })
  return {
    root,
    bridge,
    registry,
    barrier,
    calls,
    cutoffs,
    setState: (next: EnginePauseState | undefined) => {
      state = next
    },
  }
}

test("Stop closes synchronously and Resume waits for propagation before freezing cutoffs", async () => {
  const ack = Promise.withResolvers<void>()
  const h = fixture({
    pause: async () => {
      await ack.promise
      return { kind: "held", childSeq: 8 }
    },
  })
  const pausing = h.bridge.changed("parent", { ...held(7), change: "paused" })
  expect(h.barrier.state("parent")).toEqual({ kind: "closed", pauseSeq: 7 })
  expect(h.registry.require("parent").phase).toBe("propagating")
  h.setState({ pauseSeq: 7, holds: [] })
  const resuming = h.bridge.changed("parent", { pauseSeq: 7, holds: [], change: "resumed" })
  expect(h.calls).not.toContain("resume")
  ack.resolve()
  await pausing
  await resuming
  expect(h.cutoffs).toEqual([8])
  expect(h.calls.slice(-4)).toEqual(["guidance", "resume", "install", "installed"])
  expect(h.barrier.state("parent")).toEqual({ kind: "open" })
})

test("startup restores persisted custody before any child reconcile can run", async () => {
  const h = fixture()
  new PauseRegistry(h.root, new AdmissionBarrier()).begin("parent", 7, [])
  expect(h.barrier.state("parent").kind).toBe("open")
  await h.bridge.restore("parent")
  expect(h.barrier.state("parent")).toEqual({ kind: "closed", pauseSeq: 7 })
  expect(h.registry.require("parent").phase).toBe("propagating")
  await h.bridge.reconciled("parent")
  expect(h.registry.require("parent").phase).toBe("applied")
  expect(h.calls).not.toContain("resume")
})

test("missing native hold state cannot authorize a persisted run Resume", async () => {
  const h = fixture()
  new PauseRegistry(h.root, new AdmissionBarrier()).begin("parent", 7, [])
  h.setState(undefined)
  await h.bridge.restore("parent")
  expect(h.barrier.state("parent")).toEqual({ kind: "closed", pauseSeq: 7 })
  expect(h.calls).not.toContain("resume")
})

test("an old Resume event cannot reopen a newer Stop", async () => {
  const h = fixture()
  await h.bridge.changed("parent", { ...held(7), change: "paused" })
  h.setState(held(8))
  await h.bridge.changed("parent", { ...held(8), change: "paused" })
  await h.bridge.changed("parent", { pauseSeq: 7, holds: [], change: "resumed" })
  expect(h.barrier.state("parent")).toEqual({ kind: "closed", pauseSeq: 8 })
  expect(h.calls).not.toContain("resume")
})

test("Option A keeps ordinary admission closed until installation acknowledges", async () => {
  const installing = Promise.withResolvers<void>()
  const installed = Promise.withResolvers<void>()
  const h = fixture({
    install: async () => {
      installing.resolve()
      await installed.promise
    },
  })
  await h.bridge.changed("parent", { ...held(7), change: "paused" })
  h.setState({ pauseSeq: 7, holds: [] })
  const resuming = h.bridge.changed("parent", { pauseSeq: 7, holds: [], change: "resumed" })
  await installing.promise
  expect(h.barrier.state("parent").kind).toBe("resuming")
  expect(h.barrier.enter("parent", { key: "unrelated", runRef: { kind: "task", id: "unrelated" } }).kind).toBe("held")
  installed.resolve()
  await resuming
  expect(h.barrier.state("parent").kind).toBe("open")
})

test("a failed guidance dispatch can be retried under the same persisted Resume identity", async () => {
  let dispatches = 0
  const h = fixture({
    dispatchGuidance: async () => {
      if (++dispatches === 1) throw new Error("delivery interrupted")
    },
  })
  await h.bridge.changed("parent", { ...held(7), change: "paused" })
  h.setState({ pauseSeq: 7, holds: [] })
  await expect(h.bridge.changed("parent", { pauseSeq: 7, holds: [], change: "resumed" })).rejects.toThrow()
  const resumeId = h.registry.require("parent").resume?.resumeId
  await h.bridge.changed("parent", { pauseSeq: 7, holds: [], change: "resumed" })
  expect(h.registry.require("parent").resume?.resumeId).toBe(resumeId)
  expect(h.cutoffs).toEqual([8])
  expect(h.barrier.state("parent").kind).toBe("open")
})
