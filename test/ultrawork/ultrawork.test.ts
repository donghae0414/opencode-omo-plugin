import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { GATE_REVIEWER, gateReviewerTools } from "../../src/gate-reviewer/agent"
import { GATE_REVIEWER_DESCRIPTION, GATE_REVIEWER_PROMPT } from "../../src/gate-reviewer/prompt"
import { currentBoot } from "../../src/goal/store"
import { readSettings } from "../../src/options"
import { setupPlugin } from "../../src/server"
import { isUltraworkInput } from "../../src/ultrawork/classify"
import { ULTRAWORK_DIRECTIVE, ULTRAWORK_REMINDER } from "../../src/ultrawork/directive"
import { ULTRAWORK_MARK } from "../../src/ultrawork/inject"
import { internalSessionMetadata } from "../../src/internal-session"
import { createFakeServerContext } from "../helpers/fake-context"
import type { SessionHookInput, SessionInfo } from "../helpers/fake-context"

const ALL_LSP = ["lsp_diagnostics", "lsp_goto_definition", "lsp_find_references", "lsp_symbols"]

async function plugin(pluginOptions?: Record<string, unknown>) {
  const host = createFakeServerContext()
  host.setSession("top", { id: "top" } as SessionInfo)
  host.setSession("child", { id: "child", parentID: "top" } as unknown as SessionInfo)
  host.setSession("internal", { id: "internal", metadata: internalSessionMetadata("memory-facts") } as unknown as SessionInfo)
  const setup = await setupPlugin({ ...host.context, ...(pluginOptions ? { options: pluginOptions } : {}) }, {
    boot: currentBoot(), warn: (error) => { throw error }, clock: host.clock,
  })
  await setup.stopLsp?.()
  return host
}

type Host = Awaited<ReturnType<typeof plugin>>

async function prompt(host: Host, sessionID: string, text: string) {
  const event = { sessionID, messageID: "m", prompt: { text }, delivery: "steer" } as unknown as SessionHookInput<"prompt">
  await host.fire("prompt", event)
  return event.metadata
}

const user = (text: string, metadata?: Record<string, unknown>) =>
  ({ role: "user", content: [{ type: "text", text }], ...(metadata ? { metadata } : {}) })
const reply = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] })

async function context(host: Host, model: string, messages: object[]) {
  const event = {
    sessionID: "top", model: { id: model, providerID: "openai" }, tools: {}, system: [], messages,
  } as unknown as SessionHookInput<"context">
  await host.fire("context", event)
  return event.messages.map((message) => message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""))
}

const trigger = { [ULTRAWORK_MARK]: "trigger" }

describe("ultrawork keyword", () => {
  test.each([
    "ulw fix the parser",
    "Please ULTRAWORK this refactor.",
    "ulw-loop the migration",
    "don't use tmux, but ulw the fix",
    "No ulw-loop, just ulw this",
  ])("arms on %p", (text) => {
    expect(isUltraworkInput(text)).toBe(true)
  })

  test.each([
    "what does `ulw` do?",
    'the docs say "ulw" is a mode',
    "'ulw' is a keyword",
    "> ulw from a quoted reply",
    "do not use ulw for this",
    "avoid ulw or mass-ulw here",
    "this is not an ulw task",
    "answer instead of ulw",
    "run mass-ulw-refactor",
    "read .omo/ulw/notes and ulw-plan.md",
    "ulwfoo and ulw_helper",
    "[REPORT] ulw finished the run",
    "see https://example.com/ulw for details",
  ])("does not arm on %p", (text) => {
    expect(isUltraworkInput(text)).toBe(false)
  })
})

describe("ultrawork prompt marking", () => {
  test("marks a top-level prompt with the keyword and keeps other metadata", async () => {
    // given
    const host = await plugin()

    // when
    const event = {
      sessionID: "top", messageID: "m", prompt: { text: "ulw fix it" }, metadata: { other: 1 } as Record<string, unknown>, delivery: "steer",
    }
    await host.fire("prompt", event as unknown as SessionHookInput<"prompt">)

    // then
    expect(event.metadata).toEqual({ other: 1, [ULTRAWORK_MARK]: "trigger" })
  })

  test("leaves a child session, an internal work session, a prompt without the keyword, and a negated mention unmarked", async () => {
    // given
    const host = await plugin()

    // then
    expect(await prompt(host, "child", "ulw fix it")).toBeUndefined()
    expect(await prompt(host, "internal", "ulw fix it")).toBeUndefined()
    expect(await prompt(host, "top", "fix it")).toBeUndefined()
    expect(await prompt(host, "top", "never use ulw here")).toBeUndefined()
  })

  test("marks a prompt that pastes a full directive block as already carrying it", async () => {
    // given
    const host = await plugin()

    // then
    expect(await prompt(host, "top", "ulw again\n<ultrawork-mode>rules</ultrawork-mode>")).toEqual({ [ULTRAWORK_MARK]: "pasted" })
  })

  test.each([
    [{ disabled_keywords: ["ultrawork"] }],
    [{ enabled_expansions: ["search"] }],
  ])("keyword_detector %p turns the keyword off", async (keywordDetector) => {
    // given
    const host = await plugin({ keyword_detector: keywordDetector })

    // then
    expect(await prompt(host, "top", "ulw fix it")).toBeUndefined()
    expect(await context(host, "claude-opus", [user("ulw fix it", trigger)])).toEqual(["ulw fix it"])
  })
})

describe("ultrawork injection", () => {
  test("the first marked request gets the full directive right before it and a later one gets the reminder", async () => {
    // given
    const host = await plugin()

    // when
    const texts = await context(host, "claude-opus", [
      user("ulw fix it", trigger), reply("done"), user("plain follow-up"), user("ulw again", trigger),
    ])

    // then
    expect(texts).toEqual([ULTRAWORK_DIRECTIVE, "ulw fix it", "done", "plain follow-up", ULTRAWORK_REMINDER, "ulw again"])
  })

  test("a loaded ultrawork skill counts as armed, so the next trigger gets only the reminder", async () => {
    // given
    const host = await plugin()
    const skillCall = { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "skill", input: { id: "ultrawork" } }] }
    const skillResult = {
      role: "tool",
      content: [{ type: "tool-result", id: "c1", name: "skill", result: { type: "text", value: `<skill_content name="ultrawork">\n${ULTRAWORK_DIRECTIVE}</skill_content>` } }],
    }

    // when
    const texts = await context(host, "claude-opus", [user("load the skill"), skillCall, skillResult, user("ulw go", trigger)])

    // then
    expect(texts.at(-2)).toBe(ULTRAWORK_REMINDER)
    expect(texts.filter((text) => text === ULTRAWORK_DIRECTIVE)).toEqual([])
  })

  test("an assistant text with the directive body counts as armed, and a tool call input or a JSON tool result does not", async () => {
    // given
    const host = await plugin()
    const call = { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "write", input: { content: ULTRAWORK_DIRECTIVE } }] }
    const json = {
      role: "tool",
      content: [{ type: "tool-result", id: "c1", name: "write", result: { type: "json", value: { preview: ULTRAWORK_DIRECTIVE } } }],
    }

    // when
    const said = await context(host, "claude-opus", [user("show the rules"), reply(ULTRAWORK_DIRECTIVE), user("ulw go", trigger)])
    const written = await context(host, "claude-opus", [user("write the rules"), call, json, user("ulw go", trigger)])

    // then
    expect(said.at(-2)).toBe(ULTRAWORK_REMINDER)
    expect(written.at(-2)).toBe(ULTRAWORK_DIRECTIVE)
  })

  test("a trigger whose own message attaches the ultrawork skill gets nothing, and a later one gets the reminder", async () => {
    // given
    const host = await plugin()
    const attached = {
      role: "user",
      content: [{ type: "text", text: `<skill_content name="ultrawork">\n${ULTRAWORK_DIRECTIVE}</skill_content>` }, { type: "text", text: "ulw go" }],
      metadata: trigger,
    }

    // when
    const texts = await context(host, "claude-opus", [attached, reply("done"), user("ulw again", trigger)])

    // then
    expect(texts.slice(1)).toEqual(["done", ULTRAWORK_REMINDER, "ulw again"])
  })

  test("another skill's content does not count as armed", async () => {
    // given
    const host = await plugin()

    // when
    const texts = await context(host, "claude-opus", [user('<skill_content name="ulw-loop">x</skill_content>'), user("ulw", trigger)])

    // then
    expect(texts.at(-2)).toBe(ULTRAWORK_DIRECTIVE)
  })

  test("a mention of the skill tag without the directive body does not count as armed", async () => {
    // given
    const host = await plugin()
    const tag = '<skill_content name="ultrawork">'

    // when
    const own = await context(host, "claude-opus", [user(`what does ${tag} mean? ulw`, trigger)])
    const quoted = await context(host, "claude-opus", [user("explain the tag"), reply(`It is ${tag}.`), user("ulw go", trigger)])

    // then
    expect(own.at(-2)).toBe(ULTRAWORK_DIRECTIVE)
    expect(quoted.at(-2)).toBe(ULTRAWORK_DIRECTIVE)
  })

  test("a full directive pasted without the keyword counts as armed, so a later trigger gets only the reminder", async () => {
    // given
    const host = await plugin()

    // when
    const texts = await context(host, "claude-opus", [user(`rules:\n${ULTRAWORK_DIRECTIVE}`), reply("ok"), user("ulw go", trigger)])

    // then
    expect(texts.slice(1)).toEqual(["ok", ULTRAWORK_REMINDER, "ulw go"])
  })

  test("a pasted directive counts as armed, so the next trigger gets only the reminder", async () => {
    // given
    const host = await plugin()

    // when
    const texts = await context(host, "claude-opus", [user("pasted", { [ULTRAWORK_MARK]: "pasted" }), user("ulw", trigger)])

    // then
    expect(texts).toEqual(["pasted", ULTRAWORK_REMINDER, "ulw"])
  })

  test("after compaction drops the first marked request, the next one gets the full directive again", async () => {
    // given
    const host = await plugin()

    // when
    const texts = await context(host, "claude-opus", [user("summary of earlier work"), user("ulw continue", trigger)])

    // then
    expect(texts).toEqual(["summary of earlier work", ULTRAWORK_DIRECTIVE, "ulw continue"])
  })
})

describe("ultrawork directive text", () => {
  test("the directive is the ultrawork skill body: one tagged block with the mandatory first line", () => {
    // then
    expect(ULTRAWORK_DIRECTIVE.startsWith("<ultrawork-mode>\n")).toBe(true)
    expect(ULTRAWORK_DIRECTIVE.endsWith("</ultrawork-mode>\n")).toBe(true)
    expect(ULTRAWORK_DIRECTIVE.split("<ultrawork-mode>").length).toBe(2)
    expect(ULTRAWORK_DIRECTIVE).toContain("`ULTRAWORK MODE ENABLED!`")
    expect(isUltraworkInput(ULTRAWORK_DIRECTIVE)).toBe(false)
  })

  test("the directive has none of the tokens that senpi's embed-directive.mjs forbids", () => {
    // given
    const forbidden = ["multi_agent", "spawn_agent", "update_plan", "wait_agent", "fork_context", "fork_turns", "codex", "wait_for"]

    // then
    expect(forbidden.filter((token) => new RegExp(token, "i").test(ULTRAWORK_DIRECTIVE))).toEqual([])
  })
})

describe("gate-reviewer agent", () => {
  test("is a subagent without a model or display name that can read (also outside the directory), run commands, load skills and write its report, and nothing else", async () => {
    // given
    const host = await plugin()
    const agent = host.agents().get(GATE_REVIEWER)!

    // when
    const evaluated = await Promise.all(["websearch", "subagent", "external_directory", "ulw_loop", "skill"].map((action) =>
      host.evaluate({ sessionID: "ses_1", agent: GATE_REVIEWER, action, resources: ["*"], effect: "allow" } as never)))

    // then
    expect(agent.mode).toBe("subagent")
    expect(agent.model).toBeUndefined()
    expect(agent.name).toBeUndefined()
    expect(agent.description).toBe(GATE_REVIEWER_DESCRIPTION)
    expect(agent.system).toBe(GATE_REVIEWER_PROMPT)
    expect(agent.permissions).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      ...[...gateReviewerTools(ALL_LSP), "external_directory"].map((action) => ({ action, resource: "*", effect: "allow" as const })),
      { action: "remote_research", resource: "*", effect: "deny" },
    ])
    expect(agent.permissions).toContainEqual({ action: "skill", resource: "*", effect: "allow" })
    expect(evaluated.map((result) => result.effect)).toEqual(["deny", "deny", "allow", "allow", "allow"])
    expect(evaluated[0]!.message).toBe("The gate-reviewer agent cannot use websearch.")
  })
})

describe("bundled skills", () => {
  test("registers ast-grep, ulw-loop, ulw-plan, ulw-execute, ultrawork, mass-ulw, review-work, the four doc skills, git and the four shell skills with their SKILL.md body and description", async () => {
    // given
    const host = await plugin()
    const skills = host.skills()
    const astGrep = skills.find((skill) => skill.id === "ast-grep")!
    const ulwPlan = skills.find((skill) => skill.id === "ulw-plan")!
    const ultrawork = skills.find((skill) => skill.id === "ultrawork")!

    // then
    expect(skills.map((skill) => String(skill.id))).toEqual(["ast-grep", "ulw-loop", "ulw-plan", "ulw-execute", "ultrawork", "mass-ulw", "review-work", "eval-integrity", "programming", "remove-ai-slops", "refactor", "git", "debugging", "data-scientist", "lsp-setup", "coding-agent-sessions", "frontend", "visual-qa"])
    expect(ulwPlan.description).toStartWith("Explore-first planning consultant that writes one decision-complete work plan")
    expect(ulwPlan.path).toEndWith("/skills/ulw-plan/SKILL.md")
    expect(ultrawork.description).toStartWith("The binding ultrawork-mode directive.")
    expect(ultrawork.content.trim()).toBe(ULTRAWORK_DIRECTIVE.trim())
    expect(astGrep.path).toEndWith("/skills/ast-grep/SKILL.md")
    expect(astGrep.description).toStartWith("Searches and rewrites code by AST shape")
    expect(readFileSync(astGrep.path, "utf8").endsWith(astGrep.content)).toBe(true)
    expect(astGrep.content).toStartWith("\n# ast-grep\n")
  })

  test("ships every references/ and scripts/ path that the programming SKILL.md names", async () => {
    // given
    const host = await plugin()
    const programming = host.skills().find((skill) => skill.id === "programming")!
    const skillDir = dirname(programming.path)

    // when
    const named = [...new Set(programming.content.match(/\b(?:references|scripts)\/[\w./-]*/g))]
    const missing = named.filter((path) => !existsSync(join(skillDir, path)))

    // then
    expect(named).toContain("references/testing/junk-classes.md")
    expect(named).toContain("scripts/typescript/check-test-junk.ts")
    expect(named.length).toBe(15)
    expect(missing).toEqual([])
  })

  test.each([
    ["debugging", "references/tools/dap.md", []],
    ["data-scientist", "scripts/quick-query.py", []],
    ["lsp-setup", "scripts/verify-lsp.ts", []],
    ["coding-agent-sessions", "scripts/cli.ts", []],
    ["frontend", "references/perfection/detect.md", []],
    ["visual-qa", "references/browser-setup.md", ["frontend"]],
  ])("ships every references/ and scripts/ path that the %s SKILL.md names", async (id, sample, siblings) => {
    // given
    const host = await plugin()
    const skill = host.skills().find((info) => info.id === id)!
    const skillDir = dirname(skill.path)

    // when
    const named = [...new Set(skill.content.match(/\b(?:references|scripts)\/[\w./-]*/g))]
    const roots = [skillDir, ...siblings.map((sibling) => join(dirname(skillDir), sibling))]
    const missing = named.filter((path) => !roots.some((root) => existsSync(join(root, path))))

    // then
    expect(named).toContain(sample)
    expect(missing).toEqual([])
  })
})

describe("keyword_detector option", () => {
  test("reports a malformed value and keeps the keyword on", () => {
    // given
    const problems: string[] = []

    // when
    const settings = readSettings({ keyword_detector: { disabled_keywords: "ultrawork" } }, (problem) => problems.push(problem))

    // then
    expect(settings.ultrawork).toBe(true)
    expect(problems).toEqual(['option "keyword_detector" must be an object like { "disabled_keywords": ["ultrawork"] }'])
  })
})
