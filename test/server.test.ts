import { expect, test } from "bun:test"
import { currentBoot } from "../src/goal/store"
import { setupPlugin, startWorkflow } from "../src/server"
import { createFakeServerContext } from "./helpers/fake-context"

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
