import { expect, test } from "bun:test"
import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { FACTS_AGREEMENT_TOOL_NAME } from "../../../src/memory/facts/facts-agreement-tool"
import { FACTS_RECORD_TOOL_NAME } from "../../../src/memory/facts/facts-record-tool"
import { FactsExtractorRunner, type FactsLaunchInput } from "../../../src/memory/facts/facts-runner"
import { fixture, onlyRunDir, runnerOptions } from "./facts-runner.test-support"

test.each([true, false] as const)("launch offers only its record tools, agreements enabled=%s", async (enabled) => {
  const { root, identity, queue } = await fixture()
  const base = runnerOptions(root, identity, queue, "empty")
  const inputs: FactsLaunchInput[] = []
  const launched = await new FactsExtractorRunner({
    ...base,
    settings: () => {
      const current = base.settings()
      return { ...current, agreements: { ...current.agreements, enabled } }
    },
    launch: async (input) => {
      inputs.push(input)
      expect(await readFile(input.extractionPath, "utf8")).toBe("")
      if (input.agreementsPath !== undefined) expect(await readFile(input.agreementsPath, "utf8")).toBe("")
      expect(await readFile(join(input.runDir, "facts-payload.json"), "utf8")).toBe(input.payloadText)
      if (process.platform !== "win32") {
        expect((await stat(join(input.runDir, "facts-payload.json"))).mode & 0o777).toBe(0o400)
      }
      return base.launch(input)
    },
  }).launchPending()

  const [input] = inputs
  if (input === undefined) throw new Error("facts launch was not called")
  expect(launched.status).toBe("no_facts")
  expect(inputs).toHaveLength(1)
  expect(input.tools.map((tool) => tool.name)).toEqual(
    enabled ? [FACTS_RECORD_TOOL_NAME, FACTS_AGREEMENT_TOOL_NAME] : [FACTS_RECORD_TOOL_NAME],
  )
  expect(input.agreementsPath).toBe(enabled ? join(input.runDir, "agreements.jsonl") : undefined)
  const outcome = JSON.parse(await readFile(join(await onlyRunDir(identity), "outcome.json"), "utf8"))
  expect(outcome).toMatchObject({ childExit: { code: 0 }, timedOut: false, attempt: 1 })
  for (const tool of input.tools) expect((await tool.execute({})).isError).toBe(true)
})
