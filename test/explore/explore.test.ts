import { describe, expect, test } from "bun:test"
import { registerExploreAgent } from "../../src/explore/agent"
import { EXPLORE_DESCRIPTION, buildExplorePrompt } from "../../src/explore/prompt"
import { currentBoot } from "../../src/goal/store"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"

const ALL_LSP = ["lsp_diagnostics", "lsp_goto_definition", "lsp_find_references", "lsp_symbols"]
const READ_ONLY = [...ALL_LSP, "ast_grep_search"]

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

describe("explore agent", () => {
  test("replaces description and system and allows the read-only tools right after the built-in deny-all", async () => {
    // when
    const { explore, tools } = await plugin()

    // then
    expect(tools.filter((name) => name.startsWith("lsp_"))).toEqual(ALL_LSP)
    expect(explore.description).toBe(EXPLORE_DESCRIPTION)
    expect(explore.system).toBe(buildExplorePrompt(new Set(READ_ONLY)))
    expect(explore.permissions.slice(0, 6)).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      ...READ_ONLY.map((action) => ({ action, resource: "*", effect: "allow" as const })),
    ])
    expect(explore.permissions.slice(-2)).toEqual([
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "remote_research", resource: "*", effect: "deny" },
    ])
  })

  test("is not recreated when another plugin removed it", async () => {
    // given
    const host = createFakeServerContext()
    await host.context.agent.transform((editor) => editor.remove("explore"))

    // when
    await registerExploreAgent(host.context.agent, ALL_LSP)

    // then
    expect(host.agents().has("explore")).toBe(false)
  })
})

// opencode 2.5.1's Wildcard.match (packages/core/src/util/wildcard.ts, MIT) and its last-match-wins rule lookup.
function wildcard(input: string, pattern: string) {
  let escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?"
  return new RegExp("^" + escaped + "$", "s").test(input)
}

function shellEffect(rules: readonly { action: string; resource: string; effect: string }[], command: string) {
  return rules.findLast((rule) => wildcard("shell", rule.action) && wildcard(command, rule.resource))?.effect ?? "ask"
}

describe("explore shell", () => {
  test("allows read-only commands", async () => {
    // given
    const { explore } = await plugin()

    // when
    const commands = ["git log --oneline -3", "git status", "git diff HEAD~1", "git branch", "ls", "ls -la src",
      "cat README.md", "rg -n foo src", "find . -name '*.ts'", "gh pr view 2", "wc -l src/server.ts",
      "sort -k2 -n notes.txt", "uniq -c", "uniq notes.txt", "tree -L 2 src", "file -b README.md",
      "rg --hidden -g '*.ts' foo"]

    // then
    expect(commands.map((command) => [command, shellEffect(explore.permissions, command)]))
      .toEqual(commands.map((command) => [command, "allow"]))
  })

  test("denies commands that write, delete or run other programs", async () => {
    // given
    const { explore } = await plugin()

    // when
    const commands = ["touch x", "rm -rf src", "mkdir out", "git commit -m x", "git branch -D main", "git push",
      "ls > out.txt", "cat a >> b", "find . -name x -delete", "find . -exec rm {} \\;", "rg --pre sh foo",
      "git diff --output=patch.txt", "sort -o out.txt in.txt", "bash -c 'ls'", "sed -i s/a/b/ f", "gh pr merge 2",
      "sort --compress-program=sh in.txt", "sort -S 1 --compress-program sh in.txt", "sort --co=sh in.txt",
      "rg --hostname-bin=sh foo", "rg --hostname-bin sh foo", "rg --pre=sh foo", "uniq in.txt out.txt",
      "uniq -c in.txt out.txt", "tree -R src", "tree -o out.txt src", "file -C -m magic", "file --compile -m magic",
      "file --co -m magic"]

    // then
    expect(commands.map((command) => [command, shellEffect(explore.permissions, command)]))
      .toEqual(commands.map((command) => [command, "deny"]))
  })

  test("replaces the built-in allow-all shell rule and keeps a later user rule winning", async () => {
    // given
    const { explore } = await plugin()
    const user = [...explore.permissions, { action: "shell", resource: "touch *", effect: "allow" }]

    // then
    expect(explore.permissions).not.toContainEqual({ action: "shell", resource: "*", effect: "allow" })
    expect(shellEffect(user, "touch x")).toBe("allow")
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
