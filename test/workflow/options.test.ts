import { expect, test } from "bun:test"
import { readSettings } from "../../src/options"

test("omo task.dag history and prompt limits are read without unknown-key reports", () => {
  const problems: string[] = []
  const settings = readSettings({ task: { dag: { history_max_limit: 50, max_prompt_bytes: 4096 } } }, (problem) => problems.push(problem))
  expect(problems).toEqual([])
  expect(settings.task.dag).toMatchObject({ history_max_limit: 50, max_prompt_bytes: 4096 })
})
