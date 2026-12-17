// senpi omo-senpi `components/memory/read-classifier-wiring.test.ts`(oh-my-openagent 7a8ffcb2d6)의 경로 판정 사례를 opencode `read`
// 도구의 `execute.after` 입력으로 옮겼다. senpi는 판정 결과로 read 카드 머리줄을 바꾸고, 이 플러그인은 결과 metadata의 `loaded`에
// repo 기준 경로를 더한다. read 결과 모양은 실제 서버에서 본 값(content와 `metadata: { truncated: false }`)이다.
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import { readSettings } from "../../src/options.ts"
import { registerMemory } from "../../src/memory/register.ts"

let root = ""
let work = ""

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "memory-read-loaded-")))
  work = join(root, "proj")
  mkdirSync(work)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

async function fixture() {
  const host = createFakeServerContext({ directory: work })
  const registered = await registerMemory(host.context, readSettings({}, () => {}).memory, {
    warn: (error) => {
      throw error
    },
    log: () => {},
    notify: async () => {},
    memoryRoot: join(root, "memory"),
  })
  const repo = (await registered.sessions.get("s1"))!.paths.repo
  mkdirSync(join(repo, "reference", "project"), { recursive: true })
  writeFileSync(join(repo, "reference", "project", "foo.md"), "fixture")
  mkdirSync(join(repo, ".git"), { recursive: true })
  writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main")
  let call = 0
  const read = async (path: string, options: { readonly status?: "completed" | "error"; readonly metadata?: Record<string, unknown>; readonly codemode?: boolean } = {}) => {
    const event = { tool: "read", sessionID: "s1", messageID: "m1", id: `r${++call}`, codemode: options.codemode ?? false, input: { path } }
    const result = { content: [{ type: "text", text: `Read file ${path}, lines 1-1\n1: fixture` }], metadata: options.metadata ?? { truncated: false } }
    await host.fireTool("execute.before", event as never)
    const after = options.status === "error"
      ? { ...event, status: "error", error: { message: "File not found" } }
      : { ...event, status: "completed", result }
    await host.fireTool("execute.after", after as never)
    return { metadata: result.metadata, content: result.content }
  }
  return { repo, read }
}

describe("memory read Loaded line", () => {
  it("adds the repo-relative path of a nested memory file and keeps the model's content", async () => {
    const { repo, read } = await fixture()
    const path = join(repo, "reference", "project", "foo.md")

    const { metadata, content } = await read(path)

    expect(metadata).toEqual({ truncated: false, loaded: ["reference/project/foo.md"] })
    expect(content).toEqual([{ type: "text", text: `Read file ${path}, lines 1-1\n1: fixture` }])
  })

  it("does the same for a read inside a Code Mode script", async () => {
    const { repo, read } = await fixture()

    const { metadata } = await read(join(repo, "reference", "project", "foo.md"), { codemode: true })

    expect(metadata.loaded).toEqual(["reference/project/foo.md"])
  })

  it("keeps loaded entries another reader put there and adds a path only once", async () => {
    const { repo, read } = await fixture()
    const path = join(repo, "reference", "project", "foo.md")

    const merged = await read(path, { metadata: { truncated: false, loaded: ["AGENTS.md"] } })
    const again = await read(path, { metadata: { loaded: ["reference/project/foo.md"] } })

    expect(merged.metadata.loaded).toEqual(["AGENTS.md", "reference/project/foo.md"])
    expect(again.metadata.loaded).toEqual(["reference/project/foo.md"])
  })

  it("leaves a path outside the repo, a sibling with the repo prefix and a parent escape alone", async () => {
    const { repo, read } = await fixture()
    writeFileSync(join(work, "notes.md"), "work file")

    for (const path of [join(work, "notes.md"), join(`${repo}-other`, "foo.md"), join(repo, "..", "foo.md")]) {
      expect((await read(path)).metadata).toEqual({ truncated: false })
    }
  })

  it("leaves git metadata alone, read directly or through a symlink", async () => {
    const { repo, read } = await fixture()
    symlinkSync(join(repo, ".git"), join(repo, "metadata"))

    expect((await read(join(repo, ".git", "HEAD"))).metadata).toEqual({ truncated: false })
    expect((await read(join(repo, "metadata", "HEAD"))).metadata).toEqual({ truncated: false })
  })

  it("leaves a symlink that escapes the repo alone", async () => {
    const { repo, read } = await fixture()
    const outside = join(root, "outside")
    mkdirSync(outside)
    writeFileSync(join(outside, "foo.md"), "outside")
    symlinkSync(outside, join(repo, "escape"))

    expect((await read(join(repo, "escape", "foo.md"))).metadata).toEqual({ truncated: false })
  })

  it("labels a lexical path that normalizes inside the repo", async () => {
    const { repo, read } = await fixture()

    expect((await read(join(repo, "reference", "..", "new.md"))).metadata.loaded).toEqual(["new.md"])
  })

  it("adds nothing to a failed read", async () => {
    const { repo, read } = await fixture()

    expect((await read(join(repo, "missing.md"), { status: "error" })).metadata).toEqual({ truncated: false })
  })
})
