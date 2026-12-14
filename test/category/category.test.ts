import { describe, expect, test } from "bun:test"
import { CATEGORIES } from "../../src/category/definitions"
import { SPAWN_LINE, registerCategoryAgents } from "../../src/category/register"
import { GATE_REVIEWER, registerGateReviewerAgent } from "../../src/gate-reviewer/agent"
import { readSettings } from "../../src/options"
import { createFakeServerContext } from "../helpers/fake-context"
import type { PermissionEvaluation, SessionHookInput, SessionInfo } from "../helpers/fake-context"

const NAMES = ["visual-engineering", "artistry", "ultrabrain", "deep", "architect", "quick", "unspecified-low", "unspecified-high", "writing"]
const category = (name: string) => CATEGORIES.find((item) => item.name === name)!

async function setup(options: Record<string, unknown> = {}) {
  const host = createFakeServerContext()
  const problems: string[] = []
  await registerCategoryAgents(host.context, readSettings(options, (problem) => problems.push(problem)).categories, (error) => {
    throw error
  })
  host.setSession("top", { id: "top", agent: "build" } as unknown as SessionInfo)
  const prompt = async (sessionID: string, text: string) => {
    const event = { sessionID, messageID: "msg_1", prompt: { text }, delivery: "queue" } as unknown as SessionHookInput<"prompt">
    await host.fire("prompt", event)
    return event.prompt.text
  }
  const child = (id: string, agent: string) => host.setSession(id, { id, parentID: "top", agent } as unknown as SessionInfo)
  return { host, problems, prompt, child }
}

describe("category agents", () => {
  test("register the nine senpi categories as listed subagents without a model", async () => {
    // when
    const { host } = await setup()

    // then
    for (const name of NAMES) {
      const agent = host.agents().get(name)!
      expect(agent.mode).toBe("subagent")
      expect(agent.hidden).toBe(false)
      expect(agent.model).toBeUndefined()
    }
  })

  test("put the caller guidance on the next line of the description, one level deeper", async () => {
    // when
    const { host } = await setup()

    // then
    const deep = category("deep")
    expect(host.agents().get("deep")!.description).toBe(`${deep.description}\n  ${deep.callerGuidance}`)
    const low = category("unspecified-low")
    expect(host.agents().get("unspecified-low")!.description)
      .toBe(`${low.description}\n  ${low.callerGuidance!.replaceAll("\n", "\n  ")}`)
    expect(host.agents().get("writing")!.description).toBe(category("writing").description)
  })

  test("register the legacy deep names as hidden copies of deep", async () => {
    // when
    const { host } = await setup()

    // then
    for (const name of ["deep-low", "deep-high"]) {
      expect(host.agents().get(name)!.hidden).toBe(true)
      expect(host.agents().get(name)!.description).toBe(host.agents().get("deep")!.description)
    }
  })

  test("use the configured model and variant for that category only", async () => {
    // when
    const { host, problems } = await setup({ categories: { quick: { model: "openai/gpt-6-luna", variant: "low" } } })

    // then
    expect(problems).toEqual([])
    expect(host.agents().get("quick")!.model).toEqual({ providerID: "openai", id: "gpt-6-luna", variant: "low" } as never)
    expect(host.agents().get("deep")!.model).toBeUndefined()
  })

  test("leave out a disabled category and its legacy names, and replace a configured description", async () => {
    // when
    const { host } = await setup({ categories: { deep: { disable: true }, quick: { description: "Small edits." } } })

    // then
    expect(["deep", "deep-low", "deep-high"].filter((name) => host.agents().has(name))).toEqual([])
    expect(host.agents().get("quick")!.description).toBe(`Small edits.\n  ${category("quick").callerGuidance}`)
  })

  test("deny a tool set to false even after a later global allow, and allow a tool set to true", async () => {
    // given
    const { host } = await setup({ categories: { writing: { tools: { shell: false, webfetch: true } } } })
    const evaluate = (agent: string, action: string) =>
      host.evaluate({ sessionID: "ses_1", agent, action, resources: ["*"], effect: "allow" } as unknown as PermissionEvaluation)

    // when
    const shell = await evaluate("writing", "shell")
    const other = await evaluate("quick", "shell")

    // then
    expect(shell.effect).toBe("deny")
    expect(other.effect).toBe("allow")
    expect(host.agents().get("writing")!.permissions.slice(-2)).toEqual([
      { action: "shell", resource: "*", effect: "deny" },
      { action: "webfetch", resource: "*", effect: "allow" },
    ] as never)
  })
})

describe("category prompt append", () => {
  test("append the generic text and then the configured prompt_append to a new child's prompt", async () => {
    // given
    const { prompt, child } = await setup({ categories: { quick: { prompt_append: "Reply in Korean." } } })
    child("ses_child", "quick")

    // when
    const text = await prompt("ses_child", `${SPAWN_LINE}\nFix the typo.`)

    // then
    expect(text).toBe(`${SPAWN_LINE}\nFix the typo.\n\n${category("quick").promptAppend}\n\nReply in Korean.`)
  })

  test("append the deep text to a child started with a legacy deep name", async () => {
    // given
    const { prompt, child } = await setup()
    child("ses_child", "deep-high")

    // when
    const text = await prompt("ses_child", `${SPAWN_LINE}\nTrace the bug.`)

    // then
    expect(text).toBe(`${SPAWN_LINE}\nTrace the bug.\n\n${category("deep").promptAppend}`)
  })

  test("leave follow-ups, other agents and top-level prompts unchanged", async () => {
    // given
    const { prompt, child } = await setup()
    child("ses_quick", "quick")
    child("ses_explore", "explore")

    // when
    const followUp = await prompt("ses_quick", "Also fix the second typo.")
    const explore = await prompt("ses_explore", `${SPAWN_LINE}\nFind the file.`)
    const top = await prompt("top", `${SPAWN_LINE}\nHello.`)

    // then
    expect(followUp).toBe("Also fix the second typo.")
    expect(explore).toBe(`${SPAWN_LINE}\nFind the file.`)
    expect(top).toBe(`${SPAWN_LINE}\nHello.`)
  })
})

describe("gate-reviewer model", () => {
  test("take the model of the first enabled category with a model among deep and unspecified-high, at variant high", async () => {
    // given
    const categories = (options: Record<string, unknown>) => readSettings({ categories: options }, () => {}).categories
    const model = async (options: Record<string, unknown>) => {
      const host = createFakeServerContext()
      await registerGateReviewerAgent(host.context, [], categories(options))
      return host.agents().get(GATE_REVIEWER)!.model
    }

    // when
    const skipped = await model({ deep: { model: "openai/gpt-6-sol", disable: true }, "unspecified-high": { model: "openai/gpt-6-luna" } })
    const first = await model({ deep: { model: "openai/gpt-6-sol", variant: "low" }, "unspecified-high": { model: "openai/gpt-6-luna" } })
    const none = await model({ quick: { model: "openai/gpt-6-luna-fast" } })

    // then
    expect(skipped).toEqual({ providerID: "openai", id: "gpt-6-luna", variant: "high" } as never)
    expect(first).toEqual({ providerID: "openai", id: "gpt-6-sol", variant: "high" } as never)
    expect(none).toBeUndefined()
  })
})

describe("categories option", () => {
  test("report a malformed entry or an unknown name and leave that category unconfigured", () => {
    // given
    const problems: string[] = []

    // when
    const settings = readSettings({
      categories: {
        quick: { model: "gpt-6-luna" }, deep: { variant: "high" }, writing: { prompt_append: 3 }, artistry: { tools: { shell: "no" } }, nope: {},
      },
    }, (problem) => problems.push(problem))

    // then
    expect(settings.categories).toEqual({})
    const shape = '{ "model": "<provider>/<model>", "variant": "high", "prompt_append": "...", "disable": false, "description": "...", "tools": { "shell": false } }'
    expect(problems).toEqual([
      `option "categories.quick" must be an object like ${shape}`,
      `option "categories.deep" must be an object like ${shape}`,
      `option "categories.writing" must be an object like ${shape}`,
      `option "categories.artistry" must be an object like ${shape}`,
      'option "categories" has an unknown category "nope"',
    ])
  })

  test("report and ignore omo.json keys that have no opencode agent field, and keep the rest", () => {
    // given
    const problems: string[] = []

    // when
    const settings = readSettings({
      categories: { quick: { model: "openai/gpt-6-luna", temperature: 0.2, reasoningEffort: "high" } },
    }, (problem) => problems.push(problem))

    // then
    expect(settings.categories).toEqual({ quick: { model: { providerID: "openai", id: "gpt-6-luna" } } })
    expect(problems).toEqual([
      'option "categories.quick.temperature" is not supported and is ignored',
      'option "categories.quick.reasoningEffort" is not supported and is ignored',
    ])
  })

  test("read models and fallback_models for the memory model ladder like omo's category schema", () => {
    // given
    const problems: string[] = []

    // when: OmoFallbackModelsSchema takes one string or a list; models entries are strings or { model, variant }
    const settings = readSettings({
      categories: {
        quick: { models: ["openai/gpt-6-luna", { model: "google/gemini-3.6-flash", variant: "low" }], fallback_models: "openai/gpt-6-sol" },
        deep: { fallback_models: ["no-slash"] },
      },
      exclude_models: ["openai/gpt-6-luna-fast"],
    }, (problem) => problems.push(problem))

    // then
    expect(settings.categories).toEqual({
      quick: { models: ["openai/gpt-6-luna", { model: "google/gemini-3.6-flash", variant: "low" }], fallbackModels: ["openai/gpt-6-sol"] },
    })
    expect(settings.excludeModels).toEqual(["openai/gpt-6-luna-fast"])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toStartWith('option "categories.deep" must be an object like')
  })
})
