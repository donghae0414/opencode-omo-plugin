import { expect, test } from "bun:test"
import { startWorkflow } from "../src/server"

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
