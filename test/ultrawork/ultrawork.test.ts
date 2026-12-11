import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { GATE_REVIEWER, gateReviewerTools } from "../../src/gate-reviewer/agent"
import { GATE_REVIEWER_DESCRIPTION, GATE_REVIEWER_PROMPT } from "../../src/gate-reviewer/prompt"
import { curatedPermissions } from "../../src/agents/curated"
import { currentBoot } from "../../src/goal/store"
import { readSettings } from "../../src/options"
import { setupPlugin } from "../../src/server"
import { isUltraworkInput } from "../../src/ultrawork/classify"
import { ULTRAWORK_DIRECTIVES, ULTRAWORK_REMINDER } from "../../src/ultrawork/directive"
import { ULTRAWORK_MARK } from "../../src/ultrawork/inject"
import { createFakeServerContext } from "../helpers/fake-context"
import type { SessionHookInput, SessionInfo } from "../helpers/fake-context"

const ALL_LSP = ["lsp_diagnostics", "lsp_goto_definition", "lsp_find_references", "lsp_symbols"]

async function plugin(pluginOptions?: Record<string, unknown>) {
  const host = createFakeServerContext()
  host.setSession("top", { id: "top" } as SessionInfo)
  host.setSession("child", { id: "child", parentID: "top" } as unknown as SessionInfo)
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

  test("leaves a child session, a prompt without the keyword, and a negated mention unmarked", async () => {
    // given
    const host = await plugin()

    // then
    expect(await prompt(host, "child", "ulw fix it")).toBeUndefined()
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
  test("the first marked request gets the full directive right after it and a later one gets the reminder", async () => {
    // given
    const host = await plugin()

    // when
    const texts = await context(host, "claude-opus", [
      user("ulw fix it", trigger), reply("done"), user("plain follow-up"), user("ulw again", trigger),
    ])

    // then
    expect(texts).toEqual(["ulw fix it", ULTRAWORK_DIRECTIVES.default, "done", "plain follow-up", "ulw again", ULTRAWORK_REMINDER])
  })

  test("a gpt or DeepSeek V4.1 Flash model gets the gpt directive", async () => {
    // given
    const host = await plugin()

    // then
    expect((await context(host, "gpt-6-luna", [user("ulw", trigger)]))[1]).toBe(ULTRAWORK_DIRECTIVES.gpt)
    expect((await context(host, "deepseek/deepseek-v4.1-flash", [user("ulw", trigger)]))[1]).toBe(ULTRAWORK_DIRECTIVES.gpt)
    expect((await context(host, "claude-opus", [user("ulw", trigger)]))[1]).toBe(ULTRAWORK_DIRECTIVES.default)
  })

  test("a pasted directive counts as armed, so the next trigger gets only the reminder", async () => {
    // given
    const host = await plugin()

    // when
    const texts = await context(host, "claude-opus", [user("pasted", { [ULTRAWORK_MARK]: "pasted" }), user("ulw", trigger)])

    // then
    expect(texts).toEqual(["pasted", "ulw", ULTRAWORK_REMINDER])
  })

  test("after compaction drops the first marked request, the next one gets the full directive again", async () => {
    // given
    const host = await plugin()

    // when
    const texts = await context(host, "claude-opus", [user("summary of earlier work"), user("ulw continue", trigger)])

    // then
    expect(texts).toEqual(["summary of earlier work", "ulw continue", ULTRAWORK_DIRECTIVES.default])
  })
})

describe("ultrawork directive text", () => {
  test.each(["default", "gpt"] as const)("the %s directive is one tagged block with the mandatory first line", (variant) => {
    // given
    const directive = ULTRAWORK_DIRECTIVES[variant]

    // then
    expect(directive.startsWith("<ultrawork-mode>\n")).toBe(true)
    expect(directive.trimEnd().endsWith("</ultrawork-mode>")).toBe(true)
    expect(directive).toContain("`ULTRAWORK MODE ENABLED!`")
    expect(isUltraworkInput(directive)).toBe(false)
  })
})

describe("gate-reviewer agent", () => {
  test("is a subagent without a model that can read, run commands and write its report, and nothing else", async () => {
    // given
    const host = await plugin()
    const agent = host.agents().get(GATE_REVIEWER)!

    // when
    const denied = await host.evaluate({ agent: GATE_REVIEWER, action: "websearch", effect: "allow" } as never)

    // then
    expect(agent.mode).toBe("subagent")
    expect(agent.model).toBeUndefined()
    expect(agent.description).toBe(GATE_REVIEWER_DESCRIPTION)
    expect(agent.system).toBe(GATE_REVIEWER_PROMPT)
    expect(agent.permissions).toEqual([
      ...curatedPermissions(gateReviewerTools(ALL_LSP)),
      { action: "remote_research", resource: "*", effect: "deny" },
    ])
    expect(denied.effect).toBe("deny")
    expect(denied.message).toBe("The gate-reviewer agent cannot use websearch.")
  })
})

describe("bundled skills", () => {
  test("registers ast-grep, ulw-loop and ulw-execute with their SKILL.md body and description", async () => {
    // given
    const host = await plugin()
    const skills = host.skills()
    const astGrep = skills.find((skill) => skill.id === "ast-grep")!

    // then
    expect(skills.map((skill) => String(skill.id))).toEqual(["ast-grep", "ulw-loop", "ulw-execute"])
    expect(astGrep.path).toEndWith("/skills/ast-grep/SKILL.md")
    expect(astGrep.description).toStartWith("Searches and rewrites code by AST shape")
    expect(readFileSync(astGrep.path, "utf8").endsWith(astGrep.content)).toBe(true)
    expect(astGrep.content).toStartWith("\n# ast-grep\n")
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
