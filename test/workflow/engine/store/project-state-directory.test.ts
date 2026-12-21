import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  IN_PROJECT_STORE_MARKER,
  projectStateKey,
  resolveProjectStateDirectory,
} from "../../../../src/workflow/engine/store/project-state-directory"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "project-state-directory-"))
  roots.push(root)
  const project = join(root, "project")
  const home = join(root, "home")
  mkdirSync(project, { recursive: true })
  const withRecord = (directory: string) => {
    mkdirSync(join(directory, "tasks"), { recursive: true })
    writeFileSync(join(directory, "tasks", "t1.json"), "{}")
  }
  return { root, project, home, withRecord }
}

describe("resolveProjectStateDirectory", () => {
  test("the default store is under ~/.opencode-omo/agent, and omo's agent directory variables are ignored", () => {
    const { root, project, home } = workspace()
    const omoAgent = join(root, "omo-agent")
    const env = { HOME: home, OMO_CODING_AGENT_DIR: omoAgent, SENPI_CODING_AGENT_DIR: omoAgent, PI_CODING_AGENT_DIR: omoAgent }
    expect(resolveProjectStateDirectory(project, "senpi-task", { env }))
      .toBe(join(home, ".opencode-omo", "agent", "projects", projectStateKey(project), "senpi-task"))
  })

  test("records in the project's .omo/senpi-task are not adopted; records in .opencode-omo/senpi-task are", () => {
    const { project, home, withRecord } = workspace()
    const omoStore = join(project, ".omo", "senpi-task")
    withRecord(omoStore)
    expect(resolveProjectStateDirectory(project, "senpi-task", { env: { HOME: home } }))
      .toBe(join(home, ".opencode-omo", "agent", "projects", projectStateKey(project), "senpi-task"))
    expect(existsSync(join(omoStore, IN_PROJECT_STORE_MARKER))).toBe(false)

    const pluginStore = join(project, ".opencode-omo", "senpi-task")
    withRecord(pluginStore)
    expect(resolveProjectStateDirectory(project, "senpi-task", { env: { HOME: home } })).toBe(pluginStore)
  })
})
