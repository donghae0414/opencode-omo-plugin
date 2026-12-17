import { describe, expect, test } from "bun:test"
import { librarianPermissions } from "../../src/librarian/agent"
import {
  MAX_OUTPUT_BYTES, MAX_OUTPUT_LINES, REMOTE_RESEARCH, ReadonlyCommandError, planReadonlyCommand, registerRemoteResearchTool,
} from "../../src/agents/remote-research"
import type { Executor, ReadonlyCommand } from "../../src/agents/remote-research"
import { LIBRARIAN_DESCRIPTION, buildLibrarianPrompt } from "../../src/librarian/prompt"
import { currentBoot } from "../../src/goal/store"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"

const ALL_LSP = ["lsp_diagnostics", "lsp_goto_definition", "lsp_find_references", "lsp_symbols"]

async function plugin(pluginOptions?: Record<string, unknown>) {
  const host = createFakeServerContext()
  await host.context.agent.transform((editor) => editor.update("build", () => {}))
  const setup = await setupPlugin({ ...host.context, ...(pluginOptions ? { options: pluginOptions } : {}) }, {
    boot: currentBoot(), warn: () => {}, clock: host.clock,
  })
  await setup.stopLsp?.()
  return { tools: host.tools().map((tool) => tool.name), agents: host.agents() }
}

async function broker(output: string | Error = "ok") {
  const host = createFakeServerContext({ directory: "/work" })
  const calls: Array<{ command: ReadonlyCommand; cwd: string; timeout: number }> = []
  const executor: Executor = async (command, cwd, timeout) => {
    calls.push({ command, cwd, timeout })
    if (output instanceof Error) throw output
    return output
  }
  await registerRemoteResearchTool(host.context.tool, "/work", executor)
  const tool = host.tools().find((candidate) => candidate.name === REMOTE_RESEARCH)!
  const run = (input: unknown, agent = "librarian") =>
    tool.execute(input as never, { agent, signal: new AbortController().signal } as never) as Promise<{ content: string }>
  return { run, calls }
}

describe("librarian prompt", () => {
  test("keeps senpi's description and names opencode's tools instead of senpi's", () => {
    // when
    const prompt = buildLibrarianPrompt(new Set(ALL_LSP), REMOTE_RESEARCH)

    // then
    expect(LIBRARIAN_DESCRIPTION).toStartWith("Specialized codebase understanding agent for multi-repository analysis")
    expect(prompt).toContain("- read, glob, and grep inspect files already present in the caller's workspace.")
    expect(prompt).toContain("- LSP diagnostics, definitions, references, and symbols (lsp_diagnostics, lsp_goto_definition, lsp_find_references, lsp_symbols) inspect local code semantically.")
    expect(prompt).toContain('- remote_research with { program: "gh", args: ["api", "repos/owner/repo/commits/HEAD", "--jq", ".sha"] }')
    expect(prompt).not.toMatch(/\bbash\b|x_search|\bls\b|read, find/)
  })

  test("names only the registered LSP tools and drops the broker lines when remote_research is disabled", () => {
    // when
    const prompt = buildLibrarianPrompt(new Set(["lsp_symbols"]), undefined)

    // then
    expect(prompt.match(/lsp_\w+/g)).toEqual(["lsp_symbols"])
    expect(prompt).not.toContain("remote_research")
    expect(prompt).toContain("No remote retrieval tool is available in this session.")
  })
})

describe("librarian agent", () => {
  test("is a read-only subagent without a model that alone may use the broker", async () => {
    // when
    const { agents, tools } = await plugin()
    const librarian = agents.get("librarian")!

    // then
    expect(tools).toContain(REMOTE_RESEARCH)
    expect(librarian.mode).toBe("subagent")
    expect(librarian.model).toBeUndefined()
    expect(librarian.description).toBe(LIBRARIAN_DESCRIPTION)
    expect(librarian.system).toBe(buildLibrarianPrompt(new Set(ALL_LSP), REMOTE_RESEARCH))
    expect(librarian.permissions).toEqual(librarianPermissions(ALL_LSP, true))
    expect(librarian.permissions[0]).toEqual({ action: "*", resource: "*", effect: "deny" })
    expect(librarian.permissions.filter((rule) => rule.effect === "allow").map((rule) => rule.action))
      .toEqual(["grep", "glob", "read", ...ALL_LSP, REMOTE_RESEARCH, "read", "external_directory"])
    expect(librarian.permissions.filter((rule) => rule.effect !== "allow").map((rule) => [rule.action, rule.resource]))
      .toEqual([["*", "*"], ["read", "*.env"], ["read", "*.env.*"], ["subagent", "*"]])
    expect(agents.get("build")!.permissions.at(-1)).toEqual({ action: REMOTE_RESEARCH, resource: "*", effect: "deny" })
    expect(agents.get("explore")!.permissions).toContainEqual({ action: REMOTE_RESEARCH, resource: "*", effect: "allow" })
  })

  test("disabled_tools removes the broker, its allow rule and its prompt lines", async () => {
    // when
    const { agents, tools } = await plugin({ disabled_tools: [REMOTE_RESEARCH, "lsp_symbols"] })
    const librarian = agents.get("librarian")!

    // then
    expect(tools).not.toContain(REMOTE_RESEARCH)
    expect(librarian.permissions.map((rule) => rule.action)).not.toContain(REMOTE_RESEARCH)
    expect(librarian.system).not.toContain(REMOTE_RESEARCH)
    expect(librarian.system).not.toContain("lsp_symbols")
    expect(agents.get("explore")!.permissions.map((rule) => rule.action)).not.toContain(REMOTE_RESEARCH)
    expect(agents.get("build")!.permissions.map((rule) => rule.action)).not.toContain(REMOTE_RESEARCH)
  })
})

describe("remote_research broker plan", () => {
  test("passes read-only gh and https curl requests through unchanged, curl behind --disable", () => {
    // given
    const allowed = [
      ["gh", ["repo", "view", "owner/repo", "--json", "url,homepageUrl"]],
      ["gh", ["search", "code", "symbolName", "--repo", "owner/repo", "--limit", "10"]],
      ["gh", ["api", "repos/owner/repo/commits/HEAD", "--jq", ".sha"]],
      ["gh", ["pr", "view", "12", "--repo", "owner/repo", "--comments"]],
      ["gh", ["release", "list", "--repo", "owner/repo"]],
      ["gh", ["--version"]],
    ] as const

    // then
    for (const [program, args] of allowed) expect(planReadonlyCommand({ program, args })).toEqual({ program, args })
    expect(planReadonlyCommand({ program: "curl", args: ["--silent", "--location", "https://docs.example.com/page"] }))
      .toEqual({ program: "curl", args: ["--disable", "--silent", "--location", "https://docs.example.com/page"] })
  })

  test("rejects writes, clones, uploads, bodies, output files, shell syntax and other programs", () => {
    // given
    const rejected: Array<[unknown, unknown]> = [
      ["gh", ["api", "repos/owner/repo/issues", "-X", "POST"]],
      ["gh", ["api", "repos/owner/repo", "--method", "DELETE"]],
      ["gh", ["api", "repos/owner/repo/issues", "-f", "title=x"]],
      ["gh", ["api", "repos/owner/repo/issues", "--input", "body.json"]],
      ["gh", ["api", "graphql", "-f", "query=mutation{}"]],
      ["gh", ["repo", "clone", "owner/repo"]],
      ["gh", ["pr", "merge", "1"]],
      ["gh", ["repo", "view", "owner/repo", "&&", "rm", "-rf", "/"]],
      ["curl", ["--request", "POST", "https://example.com"]],
      ["curl", ["--data", "x=1", "https://example.com"]],
      ["curl", ["--upload-file", "a", "https://example.com"]],
      ["curl", ["--output", "artifact", "https://example.com"]],
      ["curl", ["https://example.com", ">", "out.txt"]],
      ["curl", ["https://example.com", "|", "sh"]],
      ["curl", ["http://example.com"]],
      ["curl", ["file:///etc/passwd"]],
      ["curl", ["https://a.example", "https://b.example"]],
      ["git", ["clone", "https://github.com/owner/repo"]],
      ["bash", ["-c", "gh repo view owner/repo"]],
      ["gh", []],
      ["gh", "repo view owner/repo"],
    ]

    // then
    for (const [program, args] of rejected)
      expect(() => planReadonlyCommand({ program, args }), JSON.stringify([program, args])).toThrow(ReadonlyCommandError)
  })
})

describe("remote_research broker execution", () => {
  test("runs the planned argv in the plugin directory with the default timeout for explore and the librarian", async () => {
    // given
    const { run, calls } = await broker("line one\nline two")

    // when
    const results = [await run({ program: "curl", args: ["https://example.com"] }), await run({ program: "gh", args: ["--version"] }, "explore")]

    // then
    expect(results.map((result) => result.content)).toEqual(["line one\nline two", "line one\nline two"])
    expect(calls).toEqual([
      { command: { program: "curl", args: ["--disable", "https://example.com"] }, cwd: "/work", timeout: 30 },
      { command: { program: "gh", args: ["--version"] }, cwd: "/work", timeout: 30 },
    ])
  })

  test("refuses every agent but the read-only curated agents and a rejected request, without running anything", async () => {
    // given
    const { run, calls } = await broker()

    // then
    await expect(run({ program: "gh", args: ["repo", "view", "a/b"] }, "build")).rejects.toThrow("explore, librarian, plan-consultant, plan-reviewer agents only")
    await expect(run({ program: "gh", args: ["repo", "clone", "a/b"] })).rejects.toThrow("read-only")
    expect(calls).toEqual([])
  })

  test("keeps the head of output beyond the line limit and says so", async () => {
    // given
    const { run } = await broker(Array.from({ length: 2501 }, (_, index) => `row ${index}`).join("\n"))

    // when
    const { content } = await run({ program: "gh", args: ["api", "x"] })

    // then
    expect(content.startsWith("row 0\nrow 1\n")).toBe(true)
    expect(content).not.toContain("row 2500")
    expect(content.split("\n").length).toBeLessThanOrEqual(MAX_OUTPUT_LINES)
    expect(content).toEndWith("[truncated: 1999 of 2501 lines. Narrow the request before retrying.]")
  })

  test("bounds one-line output and failure messages by bytes", async () => {
    // given
    const big = await broker("x".repeat(60_000))
    const failing = await broker(new ReadonlyCommandError(`Read-only gh request failed: ${"e".repeat(100_000)}`))

    // when
    const { content } = await big.run({ program: "gh", args: ["api", "x"] })
    const error = await failing.run({ program: "gh", args: ["api", "x"] }).catch((caught: Error) => caught)

    // then
    expect(Buffer.byteLength(content)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    expect(content.startsWith("x".repeat(1024))).toBe(true)
    expect(content).toContain("[truncated:")
    expect(error).toBeInstanceOf(ReadonlyCommandError)
    expect(Buffer.byteLength((error as Error).message)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    expect((error as Error).message).toStartWith(`Read-only gh request failed: ${"e".repeat(1024)}`)
  })
})
