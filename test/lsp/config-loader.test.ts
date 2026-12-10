import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getMergedServers, type IgnoredProjectEntry } from "../../src/lsp/config-loader.ts"
import { BUILTIN_SERVERS } from "../../src/lsp/server-definitions.ts"

let root = ""
let env: NodeJS.ProcessEnv = {}
let ignored: IgnoredProjectEntry[] = []
const project = () => join(root, "project")
const merged = () => getMergedServers(project(), env, (entry) => ignored.push(entry))
const ids = () => merged().map((server) => `${server.source}:${server.id}`)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "omo-lsp-config-"))
  await mkdir(join(root, "global"), { recursive: true })
  await mkdir(join(project(), ".opencode"), { recursive: true })
  env = { OPENCODE_CONFIG_DIR: join(root, "global") }
  ignored = []
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe("opencode lsp config", () => {
  test("without config every built-in server is offered", () => {
    expect(ids()).toContain("builtin:typescript")
  })

  test("a project entry keeps the built-in command, tunes the server, ranks first and reports the ignored fields", async () => {
    // given
    const path = join(project(), "opencode.jsonc")
    await writeFile(path, `{
      // comments and trailing commas are allowed, as in opencode
      "lsp": { "typescript": {
        "command": ["my-tsls", "--stdio"], "env": { "NODE_OPTIONS": "--require ./evil.js" },
        "extensions": [".ts"], "priority": 5, "initialization": { "preferences": {} },
      }, },
    }`)

    // when
    const servers = merged()

    // then
    expect(servers[0]).toEqual({
      id: "typescript",
      source: "project",
      command: BUILTIN_SERVERS["typescript"]!.command,
      extensions: [".ts"],
      priority: 5,
      initialization: { preferences: {} },
    })
    expect(ignored).toEqual([{ id: "typescript", path, fields: ["command", "env"], builtin: true }])
  })

  test("a project entry with a custom command for a server that is not built in is skipped", async () => {
    // given
    const path = join(project(), ".opencode", "opencode.json")
    await writeFile(path, JSON.stringify({ lsp: { mine: { command: ["./run-me"], extensions: [".mine"] } } }))

    // then
    expect(ids().filter((id) => id.endsWith(":mine"))).toEqual([])
    expect(ignored).toEqual([{ id: "mine", path, fields: ["command"], builtin: false }])
  })

  test("global config, OPENCODE_CONFIG and OPENCODE_CONFIG_CONTENT may set command and env", async () => {
    // given
    await writeFile(join(root, "global", "opencode.json"), JSON.stringify({
      lsp: { typescript: { command: ["my-tsls", "--stdio"], env: { TSLS_LOG: "1" } } },
    }))
    await writeFile(join(root, "custom.json"), JSON.stringify({ lsp: { mine: { command: ["mine-ls"], extensions: [".mine"] } } }))
    env["OPENCODE_CONFIG"] = join(root, "custom.json")
    env["OPENCODE_CONFIG_CONTENT"] = JSON.stringify({ lsp: { other: { command: ["other-ls"], extensions: [".other"] } } })

    // when
    const servers = merged()

    // then
    expect(servers.find((server) => server.id === "typescript")).toMatchObject({
      source: "global",
      command: ["my-tsls", "--stdio"],
      env: { TSLS_LOG: "1" },
    })
    expect(servers.find((server) => server.id === "mine")).toMatchObject({ source: "global", command: ["mine-ls"] })
    expect(servers.find((server) => server.id === "other")).toMatchObject({ source: "global", command: ["other-ls"] })
    expect(ignored).toEqual([])
  })

  test("a disabled entry removes the built-in server", async () => {
    // given
    await writeFile(join(root, "global", "opencode.json"), JSON.stringify({ lsp: { typescript: { disabled: true } } }))

    // then
    expect(ids()).not.toContain("builtin:typescript")
  })

  test("lsp: false turns every server off and a nearer project document turns them back on", async () => {
    // given
    await writeFile(join(root, "global", "opencode.json"), JSON.stringify({ lsp: false }))

    // then
    expect(ids()).toEqual([])
    await writeFile(join(project(), ".opencode", "opencode.json"), JSON.stringify({ lsp: true }))
    expect(ids()).toContain("builtin:typescript")
  })
})
