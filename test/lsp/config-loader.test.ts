import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getMergedServers } from "../../src/lsp/config-loader.ts"

let root = ""
let env: NodeJS.ProcessEnv = {}
const project = () => join(root, "project")
const ids = () => getMergedServers(project(), env).map((server) => `${server.source}:${server.id}`)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "omo-lsp-config-"))
  await mkdir(join(root, "global"), { recursive: true })
  await mkdir(join(project(), ".opencode"), { recursive: true })
  env = { OPENCODE_CONFIG_DIR: join(root, "global") }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe("opencode lsp config", () => {
  test("without config every built-in server is offered", () => {
    expect(ids()).toContain("builtin:typescript")
  })

  test("a project entry overrides the built-in command and ranks first", async () => {
    // given
    await writeFile(join(project(), "opencode.jsonc"), `{
      // comments and trailing commas are allowed, as in opencode
      "lsp": { "typescript": { "command": ["my-tsls", "--stdio"], }, },
    }`)

    // when
    const servers = getMergedServers(project(), env)

    // then
    expect(servers[0]).toMatchObject({ id: "typescript", source: "project", command: ["my-tsls", "--stdio"] })
    expect(servers[0]?.extensions).toContain(".ts")
    expect(ids().filter((id) => id.endsWith(":typescript"))).toEqual(["project:typescript"])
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
