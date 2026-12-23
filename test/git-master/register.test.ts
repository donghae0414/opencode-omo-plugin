// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { currentBoot } from "../../src/goal/store"
import { GIT_MASTER_DEFAULTS } from "../../src/options"
import { setupPlugin } from "../../src/server"
import { readBundledSkill } from "../../src/skills/register"
import { workflowSkillLoader } from "../../src/workflow/register"
import { createFakeServerContext } from "../helpers/fake-context"

// omo `omo-senpi/src/components/git-master/index.test.ts`처럼 등록한 훅에 도구 이벤트를 보낸다. 플러그인 전체(`setupPlugin`)를 올리므로
// 훅 등록도 같이 본다. 결과의 모양은 실제 opencode serve 2.5.1에서 관측한 것이다.
// - `skill`: `<skill_content name="git">\n# Skill: git\n\n<본문>`(E181 기록, `opencode:packages/core/src/skill.ts`의 `toModelOutput`).
// - `read`: 문자열 하나, `Read file <path>, lines 1-N` 다음 줄마다 `N: `(E186 기록, `opencode:packages/core/src/tool/plugin/read.ts`).

const BLOCK = "<git_env_prefix>\nRun git with `GIT_MASTER=1` in its environment for the user's git hooks: `GIT_MASTER=1 git` on a `shell` line.\n</git_env_prefix>"
const ATTRIBUTION = "<commit_attribution>"
const GIT = readBundledSkill("git")
const SKILL_FILE = await Bun.file(GIT.path).text()

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function plugin(options: Record<string, unknown> = {}) {
  const host = createFakeServerContext()
  const logs: string[] = []
  const setup = await setupPlugin({ ...host.context, options }, {
    boot: currentBoot(), warn: (error) => { throw error }, clock: host.clock, log: (message) => logs.push(message),
  })
  await setup.stopLsp?.()
  return { host, logs }
}

type Host = Awaited<ReturnType<typeof plugin>>["host"]

const skillOutput = (name: string, body: string) => `<skill_content name="${name}">\n# Skill: ${name}\n\n${body.replace(/^\n+/, "")}\n</skill_content>`

function readOutput(path: string, file: string) {
  const lines = file.split("\n").slice(0, file.endsWith("\n") ? -1 : undefined)
  return [`Read file ${path}, lines 1-${lines.length}`, ...lines.map((line, index) => `${index + 1}: ${line}`)].join("\n")
}

async function after(host: Host, tool: string, input: unknown, content: unknown, extra: { readonly codemode?: boolean; readonly status?: string } = {}) {
  const event = {
    tool, codemode: extra.codemode ?? false, sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_1", input,
    status: extra.status ?? "completed", ...(extra.status === "error" ? { error: "boom" } : { result: { content } }),
  } as unknown as ToolHooks["execute.after"]
  await host.fireTool("execute.after", event)
  if (event.status !== "completed") return undefined
  const result = event.result.content
  return typeof result === "string" ? [result] : (result ?? []).map((block) => block.type === "text" ? block.text : `[${block.type}]`)
}

async function before(host: Host, tool: string, input: unknown, codemode = false) {
  const event = { tool, codemode, sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_1", input } as unknown as ToolHooks["execute.before"]
  await host.fireTool("execute.before", event)
  return event.input
}

const count = (texts: readonly string[], needle: string) => texts.join("\n").split(needle).length - 1

function skillsDir(names: readonly string[]) {
  const dir = mkdtempSync(join(tmpdir(), "git-master-read-"))
  dirs.push(dir)
  for (const name of names) {
    mkdirSync(join(dir, name), { recursive: true })
    writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: x\n---\n`)
  }
  return dir
}

test("the skill tool's git result gets the block after opencode's two header lines and no directive by default", async () => {
  const { host, logs } = await plugin()
  const texts = await after(host, "skill", { id: "git" }, skillOutput("git", GIT.content))
  expect(texts).toHaveLength(1)
  expect(texts![0]!.startsWith(`<skill_content name="git">\n# Skill: git\n\n${BLOCK}\n\n# Git\n`)).toBe(true)
  expect(count(texts!, ATTRIBUTION)).toBe(0)
  expect(logs).toContain('git-master settings applied {"commitFooter":false,"includeCoAuthoredBy":false,"gitEnvPrefix":"GIT_MASTER=1"}')
})

test("another skill's result, a failed git skill call and a skill result in a disabled setup are left alone", async () => {
  const { host } = await plugin()
  const refactor = skillOutput("refactor", "# Refactor\n")
  expect(await after(host, "skill", { id: "refactor" }, refactor)).toEqual([refactor])
  expect(await after(host, "skill", { id: "git" }, undefined, { status: "error" })).toBeUndefined()
  const off = (await plugin({ git_master: { git_env_prefix: "" } })).host
  const git = skillOutput("git", GIT.content)
  expect(await after(off, "skill", { id: "git" }, git)).toEqual([git])
})

test("with include_co_authored_by the skill result gets one directive block, and a result that already has one gets no second", async () => {
  const { host } = await plugin({ git_master: { include_co_authored_by: true } })
  const first = await after(host, "skill", { id: "git" }, skillOutput("git", GIT.content))
  expect(first).toHaveLength(2)
  expect(first![1]!.startsWith(ATTRIBUTION)).toBe(true)
  const again = await after(host, "skill", { id: "git" }, first!.map((text) => ({ type: "text", text })))
  expect(again).toEqual(first)
})

test("the skill tool's git-master call loads git when only git is listed, and a user's own git-master skill stays", async () => {
  const { host } = await plugin()
  expect(await before(host, "skill", { id: "git-master" })).toEqual({ id: "git" })
  expect(await before(host, "skill", { id: "refactor" })).toEqual({ id: "refactor" })
  await host.context.skill.transform((editor) => editor.add({ ...GIT, id: "git-master", name: "git-master" } as never))
  expect(await before(host, "skill", { id: "git-master" })).toEqual({ id: "git-master" })
})

test("a read of the git SKILL.md gets the block after the numbered frontmatter, like omo's read of the file", async () => {
  const { host } = await plugin()
  const texts = await after(host, "read", { path: GIT.path }, readOutput(GIT.path, SKILL_FILE))
  const numbered = readOutput(GIT.path, SKILL_FILE).split("\n")
  expect(texts).toEqual([[...numbered.slice(0, 5), BLOCK, "", ...numbered.slice(5)].join("\n")])
  expect(numbered[4]).toBe("4: ---")
})

test("a read of a page past the frontmatter gets the block after the header line, and a second pass adds no second block", async () => {
  const { host } = await plugin()
  const page = `Read file ${GIT.path}, lines 20-21\n20: a\n21: b`
  const texts = await after(host, "read", { path: GIT.path, offset: 20 }, page)
  expect(texts).toEqual([`Read file ${GIT.path}, lines 20-21\n${BLOCK}\n\n20: a\n21: b`])
  expect(await after(host, "read", { path: GIT.path }, texts![0])).toEqual(texts)
})

test("with include_co_authored_by a read result gets one directive, and a read result that already has one gets no second", async () => {
  const { host } = await plugin({ git_master: { include_co_authored_by: true } })
  const first = await after(host, "read", { path: GIT.path }, readOutput(GIT.path, SKILL_FILE))
  expect(first).toHaveLength(2)
  expect(count(first!, ATTRIBUTION)).toBe(1)
  expect(count(first!, "<git_env_prefix>")).toBe(1)
  const again = await after(host, "read", { path: GIT.path }, first!.map((text) => ({ type: "text", text })))
  expect(again).toEqual(first)
})

test("reads of other files, Windows and git-master skill paths, Code Mode reads and failed reads are handled like omo", async () => {
  const { host } = await plugin()
  const other = readOutput("/repo/README.md", "# Readme\n")
  expect(await after(host, "read", { path: "/repo/README.md" }, other)).toEqual([other])
  expect(await after(host, "read", { path: "/repo/docs/SKILL.md" }, other)).toEqual([other])
  const windows = await after(host, "read", { path: "C:\\skills\\git-master\\SKILL.md" }, "Read file C:\\skills\\git-master\\SKILL.md, lines 1-1\n1: # Git")
  expect(count(windows!, "<git_env_prefix>")).toBe(1)
  const raw = readOutput(GIT.path, SKILL_FILE)
  expect(await after(host, "read", { path: GIT.path }, raw, { codemode: true })).toEqual([raw])
  expect(await after(host, "read", { path: GIT.path }, undefined, { status: "error" })).toBeUndefined()
})

test("a read of a missing git-master/SKILL.md reads git/SKILL.md, keeping a relative path relative, and an existing git-master file stays", async () => {
  const { host } = await plugin()
  const dir = skillsDir(["git"])
  expect(await before(host, "read", { path: join(dir, "git-master", "SKILL.md") })).toEqual({ path: join(dir, "git", "SKILL.md") })
  const fromWork = relative(host.context.location.directory, join(dir, "git-master", "SKILL.md"))
  expect(await before(host, "read", { path: fromWork, offset: 2 })).toEqual({ path: relative(host.context.location.directory, join(dir, "git", "SKILL.md")), offset: 2 })
  expect(await before(host, "read", { path: join(dir, "git-master", "SKILL.md") }, true)).toEqual({ path: join(dir, "git-master", "SKILL.md") })
  const own = skillsDir(["git", "git-master"])
  expect(await before(host, "read", { path: join(own, "git-master", "SKILL.md") })).toEqual({ path: join(own, "git-master", "SKILL.md") })
  const none = skillsDir([])
  expect(await before(host, "read", { path: join(none, "git-master", "SKILL.md") })).toEqual({ path: join(none, "git-master", "SKILL.md") })
})

test("the task and workflow skill loader puts the block into load_skills' git skill, also under the old name", () => {
  const resolution = workflowSkillLoader(GIT_MASTER_DEFAULTS)({ catalog: [GIT] })(["git-master"], "/repo")
  expect(resolution.resolved).toEqual(["git"])
  expect(resolution.prepend).toContain(`${BLOCK}\n\n# Git\n`)
  expect(workflowSkillLoader({ ...GIT_MASTER_DEFAULTS, git_env_prefix: "" })({ catalog: [GIT] })(["git"], "/repo").prepend).not.toContain("<git_env_prefix>")
})
