import { expect, test } from "bun:test"
import { readSettings } from "../../src/options"

test("omo task.dag history and prompt limits are read without unknown-key reports", () => {
  const problems: string[] = []
  const settings = readSettings({ task: { dag: { history_max_limit: 50, max_prompt_bytes: 4096 } } }, (problem) => problems.push(problem))
  expect(problems).toEqual([])
  expect(settings.task.dag).toMatchObject({ history_max_limit: 50, max_prompt_bytes: 4096 })
})

test("omo task.max_depth defaults to 1 and agents read only the task depth keys", () => {
  const problems: string[] = []
  const defaults = readSettings({}, (problem) => problems.push(problem))
  const settings = readSettings({
    task: { max_depth: 2 },
    agents: { explore: { allowed_subagents: ["explore"], max_depth: 3, model: "openai/gpt-6-luna" }, quick: { max_depth: "deep" } },
  }, (problem) => problems.push(problem))
  expect(defaults.task.max_depth).toBe(1)
  expect(defaults.agents).toEqual({})
  expect(settings.task.max_depth).toBe(2)
  expect(settings.agents).toEqual({ explore: { allowedSubagents: ["explore"], maxDepth: 3 } })
  expect(problems).toEqual([
    'option "agents.explore.model" is not supported and is ignored',
    'option "agents.quick.max_depth" must be an integer of 0 or more',
  ])
})
