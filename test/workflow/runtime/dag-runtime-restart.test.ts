import { expect, onTestFinished, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createOpencodeTaskManager } from "../../../src/workflow/adapter/task-manager"
import { createDagFileStore } from "../../../src/workflow/engine/dag/store"
import { createDagRuntime } from "../../../src/workflow/runtime/dag-runtime"
import { completed, ControlledRunner } from "../engine/dag/__fixtures__/controlled-runner"
import { within } from "./dag-runtime-recovery.test-support"
import { pauseDeps, runtimePause } from "./run-pause.test-support"

test("startup resumes a shutdown-paused DAG before plugin activation releases the dropped child's prompt", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "workflow-restart-"))
  const stateDir = join(projectDir, "state")
  const settings = { state_dir: stateDir }
  const store = createDagFileStore({ project_dir: projectDir, task: settings })
  const sessions = new ControlledRunner()
  const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
  const open = (hostPid: number) => {
    const pause = pauseDeps()
    const taskManager = createOpencodeTaskManager({
      stateDir, sessions, hostPid, ...pause, defaultConcurrency: 1, maxDepth: 1, resumeChildren: true, agents: {}, warn(error) { throw error },
      route: async (spec) => ({ agent: "test", prompt: spec.prompt }),
    })
    const runtime = createDagRuntime({ projectDir, settings, logger, taskManager, ...runtimePause(stateDir, taskManager, pause) })
    return { taskManager, runtime }
  }
  const oldPid = 2_147_483_646
  let server = open(oldPid)
  onTestFinished(() => {
    server.runtime.dispose()
    server.taskManager.dispose()
    rmSync(projectDir, { recursive: true, force: true })
  })
  const { snapshot: { runId } } = await server.runtime.manager.start({
    parentSessionId: "parent", rootSessionId: "parent",
    definition: { key: "restart", name: "Restart", nodes: [
      { id: "first", category: "quick", prompt: "do first" },
      { id: "long", category: "quick", prompt: "do long", dependsOn: ["first"] },
    ] },
  })
  await sessions.whenStarted(1)
  sessions.settle("first", completed("first"))
  await sessions.whenStarted(2)
  await server.runtime.pauseForShutdown()
  const paused = server.runtime.manager.record(runId, "parent")
  expect(paused.status).toBe("paused")
  // 런타임은 process.pid를 쓴다. 같은 시험 프로세스에서 이전 서버의 PID를 기록한다.
  store.writeCheckpoint(runId, { ...paused, previousLeaseHolderPid: oldPid })
  server.runtime.dispose()
  server.taskManager.dispose()
  sessions.restart()

  // opencode core/src/session/prompt.ts는 플러그인 등록이 끝날 때까지 프롬프트를 받지 않는다.
  const activated = Promise.withResolvers<void>()
  const prompt = sessions.prompt.bind(sessions)
  sessions.prompt = async (input) => {
    await activated.promise
    await prompt(input)
  }
  server = open(process.pid)
  const { runtime, taskManager } = server
  const register = async () => {
    await taskManager.recoverDropped()
    await runtime.recover()
  }
  await within(register(), "startup recovery before plugin activation")
  expect(runtime.manager.record(runId, "parent").status).toBe("running")
  const continued = Promise.withResolvers<void>()
  sessions.onStart = () => continued.resolve()
  activated.resolve()
  await within(continued.promise, "continuation on the original session")
  sessions.settle("long", completed("long"))
  expect((await within(runtime.wait(runId, "parent"), "recovered run")).status).toBe("completed")
  expect(sessions.child("first").prompts).toHaveLength(1)
  expect(sessions.child("long").prompts).toHaveLength(2)
  expect(sessions.startedSpecs).toHaveLength(2)
  expect(store.readEvents(runId, 0, { limit: 100 }).events.map((event) => event.type))
    .toContain("dag.run.resumed")
})
