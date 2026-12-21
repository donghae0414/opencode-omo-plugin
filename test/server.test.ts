import { expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { currentBoot } from "../src/goal/store"
import { setupPlugin, startWorkflow } from "../src/server"
import { registerWorkflow } from "../src/workflow/register"
import { createFakeServerContext, type SessionInfo } from "./helpers/fake-context"

// opencode는 코어 `subagent`와 (`full_codemode`일 때) `cancel`을 플러그인보다 먼저 등록한다(실측: 플러그인 없는 serve의 도구 목록에 둘 다 있다, qa E130·E135).
async function coreToolsAfterPlugin(options: Record<string, unknown>) {
  const host = createFakeServerContext()
  await host.context.tool.transform((editor) => {
    for (const name of ["subagent", "cancel"]) editor.add({ name, description: name, input: {}, output: {}, execute: async () => ({}) } as never)
  })
  const setup = await setupPlugin({ ...host.context, options: { lsp: { enabled: false }, ...options } }, { boot: currentBoot(), warn: () => {}, clock: host.clock })
  await setup.stopLsp?.()
  return host.tools().map((tool) => tool.name).filter((name) => name === "subagent" || name === "cancel")
}

test("by default the plugin removes core subagent and keeps core cancel", async () => {
  expect(await coreToolsAfterPlugin({})).toEqual(["cancel"])
})

test("with task in disabled_tools the plugin keeps core subagent and core cancel", async () => {
  expect(await coreToolsAfterPlugin({ disabled_tools: ["task"] })).toEqual(["subagent", "cancel"])
})

test("registerWorkflow hands goal and ulw-loop continuation one live-children check that sees a started task child", async () => {
  const directory = mkdtempSync(join(tmpdir(), "register-workflow-"))
  try {
    const host = createFakeServerContext({ directory })
    const context = { ...host.context, options: { lsp: { enabled: false } } }
    const setup = await setupPlugin(context, { boot: currentBoot(), warn: () => {}, clock: host.clock })
    const ready: Array<(sessionID: string) => boolean> = []
    // registerWorkflow가 쓰는 도메인(session, tool, command, rpc, storage, skill, event)만 가진 가짜 context이다.
    const stop = await registerWorkflow(context as unknown as Plugin.Context, setup.settings, {
      planStateFor: setup.planGate.stateFor, warn: () => {}, log: () => {}, notify: async () => {}, tasksReady: (live) => { ready.push(live) },
    })
    try {
      expect(ready).toHaveLength(1)
      expect(ready[0]?.("ses_parent")).toBe(false)
      host.setSession("ses_parent", { id: "ses_parent", location: { directory } } as unknown as SessionInfo)
      const task = host.tools().find((tool) => tool.name === "task")
      if (!task) throw new Error("task was not registered")
      await task.execute({ prompt: "work", category: "quick", run_in_background: true },
        { sessionID: "ses_parent", messageID: "m", signal: new AbortController().signal } as Parameters<typeof task.execute>[1])
      expect(ready[0]?.("ses_parent")).toBe(true)
    } finally {
      await stop()
      await setup.stop()
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("a workflow registration failure stops the started plugin and rethrows", async () => {
  const calls: string[] = []
  const failure = new Error("tool.transform failed")
  const started = startWorkflow(async () => void calls.push("plugin stop"), async () => { throw failure })
  await expect(started).rejects.toBe(failure)
  expect(calls).toEqual(["plugin stop"])
})

test("cleanup stops the workflow first and the plugin even when the workflow stop fails", async () => {
  const calls: string[] = []
  const failure = new Error("workflow stop failed")
  const cleanup = await startWorkflow(async () => void calls.push("plugin stop"), async () => async () => {
    calls.push("workflow stop")
    throw failure
  })
  expect(calls).toEqual([])
  await expect(cleanup()).rejects.toBe(failure)
  expect(calls).toEqual(["workflow stop", "plugin stop"])
})
