import { describe, expect, test } from "bun:test"
import { curatedPermissions } from "../../src/agents/curated"
import { REMOTE_RESEARCH } from "../../src/agents/remote-research"
import { registerExploreAgent } from "../../src/explore/agent"
import { EXPLORE_DESCRIPTION, buildExplorePrompt } from "../../src/explore/prompt"
import { currentBoot } from "../../src/goal/store"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"
import type { PermissionEvaluation } from "../helpers/fake-context"

const ALL_LSP = ["lsp_diagnostics", "lsp_goto_definition", "lsp_find_references", "lsp_symbols"]
const EXPLORE_TOOLS = [...ALL_LSP, "ast_grep_search", REMOTE_RESEARCH]

async function plugin(pluginOptions?: Record<string, unknown>) {
  const host = createFakeServerContext()
  const warnings: unknown[] = []
  const setup = await setupPlugin({ ...host.context, ...(pluginOptions ? { options: pluginOptions } : {}) }, {
    boot: currentBoot(), warn: (error) => { warnings.push(error) }, clock: host.clock,
  })
  await setup.stopLsp?.()
  const explore = host.agents().get("explore")!
  return { tools: host.tools().map((tool) => tool.name), explore, warnings }
}

describe("explore prompt", () => {
  test("names every LSP tool when all are registered", () => {
    // when
    const prompt = buildExplorePrompt(new Set(ALL_LSP))

    // then
    expect(prompt).toContain("LSP tools (lsp_goto_definition, lsp_find_references, lsp_symbols, lsp_diagnostics)")
    expect(prompt).toContain("combine LSP symbols/references with focused grep and read calls")
    expect(prompt).toContain("- **File patterns** (find by name/extension): glob")
  })

  test("names only the registered LSP tools", () => {
    // when
    const prompt = buildExplorePrompt(new Set(["lsp_find_references"]))

    // then
    expect(prompt.match(/lsp_\w+/g)).toEqual(["lsp_find_references"])
    expect(prompt).toContain("combine LSP references with focused grep and read calls")
  })

  test("names ast_grep_search for code shapes when it is registered", () => {
    // when
    const prompt = buildExplorePrompt(new Set(["ast_grep_search"]))

    // then
    expect(prompt).toContain("- **Structural patterns** (function shapes, class structures): ast_grep_search for code shapes; combine focused grep and read calls")
    expect(prompt).not.toContain("ast_grep_rewrite")
  })

  test("has no LSP line at all without LSP tools", () => {
    // when
    const prompt = buildExplorePrompt(new Set())

    // then
    expect(prompt).not.toMatch(/lsp/i)
    expect(prompt).toContain("- **Structural patterns** (function shapes, class structures): combine focused grep and read calls")
  })
})

describe("explore prompt remote evidence", () => {
  test("names remote_research as the only remote path when it is registered", () => {
    // when
    const prompt = buildExplorePrompt(new Set([REMOTE_RESEARCH]))

    // then
    expect(prompt).toContain("- **Remote evidence**: use remote_research only for supported gh or HTTPS retrieval requests; it is not a general shell")
    expect(prompt).not.toMatch(/webfetch|websearch|shell for/)
  })

  test("has no remote evidence line when remote_research is disabled", () => {
    // when
    const prompt = buildExplorePrompt(new Set(ALL_LSP))

    // then
    expect(prompt).not.toContain("Remote evidence")
  })
})

describe("explore agent", () => {
  test("is a curated read-only agent like senpi's: no shell, the read-only tools and the gh/curl broker", async () => {
    // when
    const { explore, tools } = await plugin()

    // then
    expect(tools.filter((name) => name.startsWith("lsp_"))).toEqual(ALL_LSP)
    expect(tools).toContain(REMOTE_RESEARCH)
    expect(explore.description).toBe(EXPLORE_DESCRIPTION)
    expect(explore.system).toBe(buildExplorePrompt(new Set(EXPLORE_TOOLS)))
    expect(explore.permissions).toEqual(curatedPermissions(["grep", "glob", "read", ...EXPLORE_TOOLS]))
    expect(explore.permissions.map((rule) => rule.action)).not.toEqual(expect.arrayContaining(["shell"]))
    expect(explore.permissions.map((rule) => rule.action)).not.toEqual(expect.arrayContaining(["webfetch"]))
  })

  test("stays read-only under a global allow: shell and edits are denied, its own tools keep their result", async () => {
    // given
    const host = createFakeServerContext()
    const setup = await setupPlugin(host.context, { boot: currentBoot(), warn: () => {}, clock: host.clock })
    await setup.stopLsp?.()
    const evaluate = (action: string) =>
      host.evaluate({ sessionID: "ses_1", agent: "explore", action, resources: ["*"], effect: "allow" } as unknown as PermissionEvaluation)

    // when
    const results = await Promise.all(["shell", "edit", "execute", REMOTE_RESEARCH, "ast_grep_search", "grep"].map(evaluate))

    // then
    expect(results.map((result) => [result.action, result.effect])).toEqual([
      ["shell", "deny"], ["edit", "deny"], ["execute", "deny"],
      [REMOTE_RESEARCH, "allow"], ["ast_grep_search", "allow"], ["grep", "allow"],
    ])
  })

  test("is not recreated when another plugin removed it", async () => {
    // given
    const host = createFakeServerContext()
    await host.context.agent.transform((editor) => editor.remove("explore"))

    // when
    await registerExploreAgent(host.context, ALL_LSP)

    // then
    expect(host.agents().has("explore")).toBe(false)
  })
})

describe("plugin options", () => {
  test("lsp.enabled false registers no LSP tool and leaves LSP out of the explore prompt and permissions", async () => {
    // when
    const { tools, explore, warnings } = await plugin({ lsp: { enabled: false } })

    // then
    expect(tools.filter((name) => name.startsWith("lsp_"))).toEqual([])
    expect(explore.system).not.toMatch(/lsp/i)
    expect(explore.permissions.filter((rule) => rule.action.startsWith("lsp_"))).toEqual([])
    expect(warnings).toEqual([])
  })

  test("disabled_tools removes the named tools, LSP or not, and the prompt drops the missing LSP tool", async () => {
    // when
    const { tools, explore } = await plugin({ disabled_tools: ["lsp_symbols", "todo"] })

    // then
    expect(tools).not.toContain("lsp_symbols")
    expect(tools).not.toContain("todo")
    expect(tools).toContain("lsp_diagnostics")
    expect(explore.system).not.toContain("lsp_symbols")
    expect(explore.permissions.map((rule) => rule.action)).not.toContain("lsp_symbols")
  })

  test("explore may call ast_grep_search but not the writing ast-grep tools", async () => {
    // when
    const { explore, tools } = await plugin()

    // then
    expect(tools).toEqual(expect.arrayContaining(["ast_grep_search", "ast_grep_rewrite", "ast_grep_scan"]))
    expect(explore.permissions.filter((rule) => rule.action.startsWith("ast_grep_"))).toEqual([
      { action: "ast_grep_search", resource: "*", effect: "allow" },
    ])
  })

  test("disabled_tools removes an ast-grep tool and explore loses its allow rule and prompt line", async () => {
    // when
    const { tools, explore } = await plugin({ disabled_tools: ["ast_grep_search", "ast_grep_scan"] })

    // then
    expect(tools.filter((name) => name.startsWith("ast_grep_"))).toEqual(["ast_grep_rewrite"])
    expect(explore.system).not.toContain("ast_grep")
    expect(explore.permissions.map((rule) => rule.action)).not.toContain("ast_grep_search")
  })

  test("malformed options are reported and the defaults stay", async () => {
    // when
    const { tools, warnings } = await plugin({ lsp: false, disabled_tools: "todo" })

    // then
    expect(tools).toContain("todo")
    expect(tools).toContain("lsp_symbols")
    expect(warnings.map((error) => error instanceof Error && error.message)).toEqual([
      'option "lsp" must be an object like { "enabled": false }',
      'option "disabled_tools" must be an array of tool names',
    ])
  })
})
