import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import type { SessionContext } from "@opencode/plugin/promise/session"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import type { Notice } from "../../src/goal/notice"
import { readSettings } from "../../src/options"
import { parseRule } from "../../src/rules/parser"
import { registerRules } from "../../src/rules/register"
import type { RulesSettings } from "../../src/rules/types"
import { createFakeServerContext } from "../helpers/fake-context"
import type { ServerEvent, SessionMessages } from "../helpers/fake-context"

type AfterExecute = ToolHooks["execute.after"]

let root: string
let project: string
let home: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-test-"))
  project = join(root, "project")
  home = join(root, "home")
  mkdirSync(join(project, ".git"), { recursive: true })
  mkdirSync(home, { recursive: true })
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

function file(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

const DEFAULTS: RulesSettings = { mode: "both", maxRuleChars: 12000, maxResultChars: 40000 }

async function plugin(settings: RulesSettings = DEFAULTS) {
  const host = createFakeServerContext({ directory: project })
  const notices: Notice[] = []
  const logs: string[] = []
  await registerRules(host.context, settings, {
    warn: (error) => { throw error },
    log: (message) => logs.push(message),
    notify: async (_sessionID, notice) => { notices.push(notice) },
    environment: { homeDir: home },
  })
  return { host, notices, logs }
}

type Host = Awaited<ReturnType<typeof plugin>>

// opencode `InstructionDiscovery.render`(core/src/instruction-discovery.ts)가 시스템 프롬프트에 쓰는 형식이다.
const opencodeInstructions = (...paths: string[]) => paths.map((path) => `Instructions from: ${path}\nbody of ${path}`).join("\n\n")

async function request(host: Host, system: string[] = []) {
  const event = { sessionID: "s1", system: system.map((text) => ({ type: "text", text })) } as unknown as SessionContext
  await host.host.fire("context", event as never)
  return event.system.map((part) => (part.type === "text" ? part.text : ""))
}

async function tool(host: Host, name: string, path: string, overrides: Record<string, unknown> = {}) {
  // 성공한 read, edit, write 뒤에는 파일이 디스크에 있다.
  const target = isAbsolute(path) ? path : join(project, path)
  if (!existsSync(target)) file(target, "")
  const event = {
    tool: name, codemode: false, sessionID: "s1", agent: "build", messageID: "m1", id: "c1", input: { path },
    status: "completed", result: { content: "file text" }, ...overrides,
  } as unknown as AfterExecute
  await host.host.fireTool("execute.after", event)
  return event.status === "completed" ? event.result.content : undefined
}

const deliver = (host: Host, type: "session.compaction.ended" | "session.deleted") =>
  host.host.deliver({ type, id: "evt_1", created: 0, data: { sessionID: "s1", reason: "auto" } } as unknown as ServerEvent)

describe("rule frontmatter", () => {
  test("paths and applyTo join globs, lists and comments are read, and broken frontmatter keeps the whole text", () => {
    // given
    const listed = "---\nglobs: src/**/*.ts # code\npaths:\n  - 'docs/*.md'\napplyTo: \"a.py, b.py\"\n---\nbody\n"
    const broken = "---\nalwaysApply: maybe\n---\nbody\n"

    // when
    const parsed = parseRule(listed)
    const salvaged = parseRule(broken)

    // then
    expect(parsed).toEqual({ frontmatter: { globs: ["src/**/*.ts", "docs/*.md", "a.py", "b.py"] }, body: "body\n" })
    expect(salvaged).toEqual({ frontmatter: {}, body: broken, diagnostic: "Malformed frontmatter: Expected boolean on line 1" })
  })
})

describe("static rules", () => {
  test("an alwaysApply rule is the last system part on every request, and a glob-only rule is not", async () => {
    // given
    file(join(project, ".claude/rules/always.md"), "---\nalwaysApply: true\n---\nALWAYS_RULE\n")
    file(join(project, ".claude/rules/ts.md"), "---\nglobs: src/**/*.ts\n---\nTS_RULE\n")
    const host = await plugin()

    // when
    const first = await request(host, ["base"])
    const second = await request(host, ["base"])

    // then
    expect(first).toHaveLength(2)
    expect(first[1]).toStartWith("<!--senpi:project-rules:1:start-->\n<project_rules>\n## Project Instructions\n")
    expect(first[1]).toContain(`Instructions from: ${join(project, ".claude/rules/always.md")}\nALWAYS_RULE`)
    expect(first[1]).not.toContain("TS_RULE")
    expect(second).toEqual(first)
  })

  test("a rule file that opencode already put in the system prompt is not added again", async () => {
    // given
    file(join(project, "AGENTS.md"), "ROOT_AGENTS\n")
    file(join(project, ".omo/rules/always.md"), "---\nalwaysApply: true\n---\nOMO_RULE\n")
    const host = await plugin()

    // when
    const listed = await request(host, [opencodeInstructions(join(project, "AGENTS.md"))])
    const unlisted = await request(host, ["base"])

    // then
    expect(listed[1]).toContain("OMO_RULE")
    expect(listed[1]).not.toContain("ROOT_AGENTS")
    expect(unlisted[1]).toContain("ROOT_AGENTS")
  })

  test("the plugin folders come before the senpi folders, project rules before home rules", async () => {
    // given
    const always = "---\nalwaysApply: true\n---\n"
    file(join(project, ".omo/rules/a.md"), `${always}PROJECT_OMO\n`)
    file(join(project, ".opencode-omo/rules/a.md"), `${always}PROJECT_PLUGIN\n`)
    file(join(project, ".pi/rules/a.md"), `${always}PROJECT_PI\n`)
    file(join(home, ".omo/rules/a.md"), `${always}HOME_OMO\n`)
    file(join(home, ".opencode-omo/rules/a.md"), `${always}HOME_PLUGIN\n`)
    const host = await plugin()

    // when
    const block = (await request(host)).at(-1)
    const order = ["PROJECT_PLUGIN", "PROJECT_PI", "PROJECT_OMO", "HOME_PLUGIN", "HOME_OMO"].map((marker) => block!.indexOf(marker))

    // then
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((left, right) => left - right)).toEqual(order)
  })

  test("a long rule is cut at max_rule_chars with the read-full-rule notice", async () => {
    // given
    file(join(project, ".claude/rules/long.md"), `---\nalwaysApply: true\n---\n${"x".repeat(500)}`)
    const host = await plugin({ ...DEFAULTS, maxRuleChars: 100 })

    // when
    const block = (await request(host)).at(-1)

    // then
    expect(block).toContain(`${"x".repeat(100 - "\n\n[Rule truncated. Read full rule: .claude/rules/long.md]".length)}\n\n[Rule truncated. Read full rule: .claude/rules/long.md]`)
    expect(block).not.toContain("x".repeat(100))
  })
})

describe("dynamic rules", () => {
  test("a glob rule follows the read, edit or write result of a matching file once per session, with one toast", async () => {
    // given
    file(join(project, ".claude/rules/ts.md"), "---\nglobs: src/**/*.ts\n---\nTS_RULE\n")
    const host = await plugin()

    // when
    const other = await tool(host, "read", "notes/a.md")
    const matched = await tool(host, "edit", "src/a.ts")
    const again = await tool(host, "write", join(project, "src/b.ts"))

    // then
    expect(other).toBe("file text")
    expect(matched).toEqual([
      { type: "text", text: "file text" },
      { type: "text", text: `\n\nAdditional project instructions matched for src/a.ts:\n\nInstructions from: ${join(project, ".claude/rules/ts.md")}\nTS_RULE\n` },
    ])
    expect(again).toBe("file text")
    expect(host.notices).toEqual([{
      variant: "info", title: "Project rules · src/a.ts", message: "1 instruction matched and injected for this tool result.\nrule .claude/rules/ts.md",
    }])
  })

  test("a patch gets the rules of the files it adds or updates, named after the first file", async () => {
    // given
    file(join(project, ".claude/rules/py.md"), "---\nglobs: \"**/*.py\"\n---\nPY_RULE\n")
    file(join(project, "pkg/m.py"), "x = 1\n")
    const host = await plugin()
    const patchText = "*** Begin Patch\n*** Add File: notes/a.txt\n+hello\n*** Update File: pkg/m.py\n@@\n-x = 1\n+x = 2\n*** End Patch"

    // when
    const content = await tool(host, "patch", "notes/a.txt", { input: { patchText } })

    // then
    expect(JSON.stringify(content)).toContain("Additional project instructions matched for notes/a.txt:")
    expect(JSON.stringify(content)).toContain("PY_RULE")
  })

  test("a failed call, a Code Mode call, another tool and static mode inject nothing", async () => {
    // given
    file(join(project, ".claude/rules/ts.md"), "---\nglobs: \"**/*.ts\"\n---\nTS_RULE\n")
    const host = await plugin()
    const staticOnly = await plugin({ ...DEFAULTS, mode: "static" })

    // when
    const failed = await tool(host, "read", "a.ts", { status: "error", error: new Error("missing") })
    const script = await tool(host, "read", "a.ts", { codemode: true })
    const grep = await tool(host, "grep", "a.ts")
    const unchanged = await tool(staticOnly, "read", "a.ts")

    // then
    expect([failed, script, grep, unchanged]).toEqual([undefined, "file text", "file text", "file text"])
    expect(host.notices).toEqual([])
  })

  test("after a read the nested AGENTS.md and CLAUDE.md are left to opencode, and CONTEXT.md is in the result", async () => {
    // given
    file(join(project, "sub/AGENTS.md"), "SUB_AGENTS\n")
    file(join(project, "sub/CLAUDE.md"), "SUB_CLAUDE\n")
    file(join(project, "sub/CONTEXT.md"), "SUB_CONTEXT\n")
    const host = await plugin()

    // when
    const content = JSON.stringify(await tool(host, "read", "sub/f.txt"))

    // then
    expect(content).toContain("SUB_CONTEXT")
    expect(content).not.toContain("SUB_AGENTS")
    expect(content).not.toContain("SUB_CLAUDE")
    expect(host.host.synthetic).toEqual([])
  })

  test("after a read outside the project its AGENTS.md is one opencode-style synthetic, and a later read or write does not add it again", async () => {
    // given
    const other = join(root, "other")
    mkdirSync(join(other, ".git"), { recursive: true })
    file(join(other, "AGENTS.md"), "OTHER_AGENTS\n")
    file(join(other, "CLAUDE.md"), "OTHER_CLAUDE\n")
    const agents = realpathSync(join(other, "AGENTS.md"))
    const host = await plugin()

    // when
    const read = JSON.stringify(await tool(host, "read", join(other, "x.txt")))
    const afterRead = [...host.host.synthetic]
    await tool(host, "read", join(other, "y.txt"))
    await tool(host, "write", join(other, "x.txt"))

    // then
    const injected = {
      sessionID: "s1", text: `Instructions from: ${agents}\nOTHER_AGENTS\n`, description: "Loaded ../other/AGENTS.md",
      metadata: { instruction: { paths: [agents] } },
    }
    expect(read).not.toContain("OTHER_AGENTS")
    expect(afterRead).toEqual([injected])
    expect(host.host.synthetic).toEqual([injected])
  })

  test("after an edit the nested AGENTS.md is one opencode-style synthetic, and files opencode loaded are skipped", async () => {
    // given
    file(join(project, "sub/AGENTS.md"), "SUB_AGENTS\n")
    file(join(project, "sub/CLAUDE.md"), "SUB_CLAUDE\n")
    file(join(project, "other/AGENTS.md"), "OTHER_AGENTS\n")
    const sub = realpathSync(join(project, "sub/AGENTS.md"))
    const host = await plugin()
    // opencode `read`가 남기는 synthetic 메시지의 metadata이다(core/src/session/instructions.ts).
    host.host.setMessages("s1", [{
      id: "m0", type: "synthetic", text: "Instructions from: other", time: { created: 0 },
      metadata: { instruction: { paths: [realpathSync(join(project, "other/AGENTS.md"))] } },
    }] as unknown as SessionMessages)

    // when
    const edited = JSON.stringify(await tool(host, "edit", "sub/f.txt"))
    await tool(host, "write", "sub/g.txt")
    await tool(host, "patch", "other/f.txt", { input: { patchText: "*** Begin Patch\n*** Add File: other/f.txt\n+x\n*** End Patch" } })

    // then
    expect(edited).not.toContain("SUB_AGENTS")
    expect(host.host.synthetic).toEqual([{
      sessionID: "s1", text: `Instructions from: ${sub}\nSUB_AGENTS\n`, description: "Loaded sub/AGENTS.md",
      metadata: { instruction: { paths: [sub] } },
    }])
  })

  test("a rule in the static block or in the opencode system prompt is not injected after a tool", async () => {
    // given
    file(join(project, ".claude/rules/always.md"), "---\nalwaysApply: true\n---\nALWAYS_RULE\n")
    file(join(home, ".config/opencode/AGENTS.md"), "GLOBAL_AGENTS\n")
    const host = await plugin()
    await request(host, [opencodeInstructions(join(home, ".config/opencode/AGENTS.md"))])

    // when
    const content = await tool(host, "read", "a.txt")

    // then
    expect(content).toBe("file text")
  })

  test("after a compaction ends the rule is injected again, and an edited rule is injected at once", async () => {
    // given
    const rule = join(project, ".claude/rules/ts.md")
    file(rule, "---\nglobs: \"*.ts\"\n---\nTS_RULE\n")
    const host = await plugin()
    await tool(host, "read", "a.ts")

    // when
    const repeated = await tool(host, "read", "a.ts")
    await deliver(host, "session.compaction.ended")
    const afterCompaction = JSON.stringify(await tool(host, "read", "a.ts"))
    file(rule, "---\nglobs: \"*.ts\"\n---\nTS_RULE_V2\n")
    const afterEdit = JSON.stringify(await tool(host, "read", "a.ts"))

    // then
    expect(repeated).toBe("file text")
    expect(afterCompaction).toContain("TS_RULE")
    expect(afterEdit).toContain("TS_RULE_V2")
  })

  test("a rule file under a nested folder matches paths relative to that folder", async () => {
    // given
    file(join(project, "pkg/.github/instructions/py.instructions.md"), "---\napplyTo: lib/*.py\n---\nPKG_PY\n")
    const host = await plugin()

    // when
    const inside = JSON.stringify(await tool(host, "write", "pkg/lib/m.py"))
    const outside = await tool(host, "write", "lib/m.py")

    // then
    expect(inside).toContain("PKG_PY")
    expect(outside).toBe("file text")
  })
})

describe("rules mode", () => {
  test("dynamic mode adds no static block and still injects after a tool", async () => {
    // given
    file(join(project, ".claude/rules/always.md"), "---\nalwaysApply: true\n---\nALWAYS_RULE\n")
    file(join(project, ".claude/rules/ts.md"), "---\nglobs: \"*.ts\"\n---\nTS_RULE\n")
    const host = await plugin({ ...DEFAULTS, mode: "dynamic" })

    // when
    const system = await request(host, ["base"])
    const content = JSON.stringify(await tool(host, "read", "a.ts"))

    // then
    expect(system).toEqual(["base"])
    expect(content).toContain("TS_RULE")
  })

  test("off mode injects nothing", async () => {
    // given
    file(join(project, ".claude/rules/always.md"), "---\nalwaysApply: true\n---\nALWAYS_RULE\n")
    file(join(project, ".claude/rules/ts.md"), "---\nglobs: \"**/*.ts\"\n---\nTS_RULE\n")
    file(join(project, "sub/AGENTS.md"), "SUB_AGENTS\n")
    const host = await plugin({ ...DEFAULTS, mode: "off" })

    // when
    const system = await request(host, ["base"])
    const content = await tool(host, "edit", "sub/a.ts")

    // then
    expect(system).toEqual(["base"])
    expect(content).toBe("file text")
    expect(host.host.synthetic).toEqual([])
    expect(host.notices).toEqual([])
  })
})

describe("rules option", () => {
  test("defaults, a valid section and reported bad values", () => {
    // given
    const problems: string[] = []

    // when
    const defaults = readSettings(undefined, (problem) => problems.push(problem)).rules
    const set = readSettings({ rules: { mode: "static", max_rule_chars: 10, max_result_chars: 20 } }, (problem) => problems.push(problem)).rules
    const bad = readSettings({ rules: { mode: "always", max_rule_chars: 0, extra: true } }, (problem) => problems.push(problem)).rules

    // then
    expect(defaults).toEqual(DEFAULTS)
    expect(set).toEqual({ mode: "static", maxRuleChars: 10, maxResultChars: 20 })
    expect(bad).toEqual(DEFAULTS)
    expect(problems).toEqual([
      'option "rules.extra" is not supported and is ignored',
      'option "rules.mode" must be "static", "dynamic", "both" or "off"',
      'option "rules.max_rule_chars" must be a positive integer',
    ])
  })
})
