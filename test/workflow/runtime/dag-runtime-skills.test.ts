// omo packages/omo-senpi/src/components/task/dag-runtime-skills.test.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
import { afterEach, describe, expect, test } from "bun:test"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DagTaskOwner, OwnedStartResult } from "../../../src/workflow/engine/dag/index"
import type { ManagerStartSpec } from "../../../src/workflow/engine/manager/types"
import { createDagRuntime } from "../../../src/workflow/runtime/dag-runtime"
import { LongRunningTaskManager, taskRecord } from "../engine/dag/__fixtures__/reattached-run"
import { runtimePause, withPauseMethods } from "./run-pause.test-support"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})
const silentLogger = { info: () => undefined, warn: () => undefined, error: () => undefined }

class CapturingTaskManager extends LongRunningTaskManager {
  first?: { readonly id: string; readonly prompt: string }
  readonly started = Promise.withResolvers<void>()
  registerOwnerResumeFence() { return () => undefined }

  override async startOwned(spec: ManagerStartSpec, owner: DagTaskOwner): Promise<OwnedStartResult> {
    const id = `task-${owner.nodeId}`
    const record = taskRecord(owner, "running", id)
    this.add(record)
    this.first = { id, prompt: spec.prompt }
    this.started.resolve()
    return { kind: "started", reused: false, task_id: id, status: "running", name: String(owner.nodeId) }
  }
}

describe("createDagRuntime skill wiring", () => {
  test("#given a shared task skill loader #when a skilled node starts #then dispatch receives the materialized prompt", async () => {
    const cwd = fs.mkdtempSync(join(tmpdir(), "omo-senpi-dag-shared-skill-"))
    roots.push(cwd)
    const taskManager = withPauseMethods(new CapturingTaskManager())
    const runtime = createDagRuntime({
      projectDir: cwd, settings: { state_dir: join(cwd, "state") }, taskManager, logger: silentLogger,
      ...runtimePause(join(cwd, "state"), taskManager),
      loadSkills: (names) => ({
        prepend: names.length === 0 ? "" : '<skill name="shared">\nSHARED BODY\n</skill>\n\n',
        resolved: names,
        missing: [],
      }),
    })

    const started = await runtime.manager.start({
      parentSessionId: "session-shared-skill",
      rootSessionId: "session-shared-skill",
      definition: {
        key: "assembled-shared-skill",
        name: "assembled shared skill",
        nodes: [
          {
            id: "shared",
            prompt: "original prompt",
            load_skills: ["shared"],
            subagent_type: "explore",
            model: "omo-mock/mock-1",
          },
        ],
      },
    })
    await taskManager.started.promise
    const snapshot = runtime.manager.snapshot(started.snapshot.runId, "session-shared-skill")
    const child = taskManager.first
    if (child === undefined) throw new Error("expected an admitted child")
    const childPrompt = child.prompt
    taskManager.complete(child.id)
    await runtime.wait(started.snapshot.runId, "session-shared-skill")
    runtime.dispose()

    expect(snapshot.diagnostics).not.toContainEqual(expect.objectContaining({ kind: "missing_skill" }))
    expect(childPrompt).toContain("SHARED BODY")
    expect(childPrompt).toContain("original prompt")
  })
})
