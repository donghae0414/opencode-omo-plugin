import { describe, expect, test } from "bun:test"
import { currentBoot } from "../../src/goal/store"
import { internalSessionMetadata } from "../../src/internal-session"
import { setupPlugin } from "../../src/server"
import { SKILL_POINTERS_MARK } from "../../src/skill-pointers/inject"
import { matchedSkillPointerNames, skillPointerBlocks } from "../../src/skill-pointers/pointers"
import { bundledSkillPath } from "../../src/skills/register"
import { ULTRAWORK_DIRECTIVE } from "../../src/ultrawork/directive"
import { ULTRAWORK_MARK } from "../../src/ultrawork/inject"
import { createFakeServerContext } from "../helpers/fake-context"
import type { SessionHookInput, SessionInfo } from "../helpers/fake-context"

// omo `skill-pointers.test.ts`, `skill-pointers-suppression.test.ts`(커밋 e702578)의 표에서 이 플러그인이 싣는 세 스킬만 옮겼다.

const blocksOf = (text: string) =>
  skillPointerBlocks(text, { sessionID: "ses_1", loaded: () => false, hiddenPath: () => undefined })
const modesOf = (text: string) => blocksOf(text).flatMap((block) => /^<(omo-[a-z-]+-mode)>/.exec(block)?.[1] ?? [])

describe("skill pointer keyword table", () => {
  test.each([
    ...["mass ulw", "massulw", "MASS ULW", "Mass-Ulw", "mass  ulw", "run mass ulw now", "mass-ulw", "ulw mass", "ulwmass", "mulw", "meth"]
      .map((text) => [text, ["mass-ulw"]] as const),
    ...["ulw plan", "ulw-plan", "ulwplan", "ULW PLAN", "Ulw-Plan", "go ulw plan the migration"].map((text) => [text, ["ulw-plan"]] as const),
    ...["ulw loop", "ulw-loop", "ulwloop", "ULW LOOP", "ulw  loop", "go ulw loop"].map((text) => [text, ["ulw-loop"]] as const),
    ["mass ulw loop", ["mass-ulw", "ulw-loop"]],
    ["mass ulw-loop", ["mass-ulw", "ulw-loop"]],
    ["mass ulw plan it out", ["mass-ulw", "ulw-plan"]],
    ["make pr work until gets merged go ulw loop", ["ulw-loop"]],
    ["mass-ulw the migration", ["mass-ulw"]],
    ["ulw-plan.", ["ulw-plan"]],
  ] as const)("%p matches %p", (text, matched) => {
    expect(matchedSkillPointerNames(text)).toEqual([...matched])
  })

  test.each([
    "ulw", "ultrawork", "the mass of ulw", "ulw massive", "ulwmassive", "simulw", "mulwark", "method", "methane", "amethyst",
    "ulw-looper", "ulwloops go brr", "ulw planning session", "loop ulw", "kulw loop of yarn", "just loop it",
    "what happened in the mass-ulw-refactor session?", "the senpi-ulw-loop lane finished", "notes are in .omo/ulw-plan/draft.md",
    "the mass-ulw-loop-runner session finished", "Do not load mass-ulw or ulw-research or launch your own workflow.",
    "explain `ulw-loop` without running it", "review this log:\n```text\nulw-loop\n```", "<omo-ulw-loop-pointer>ulw-loop</omo-ulw-loop-pointer>",
    "<omo-mass-ulw-mode>mass ulw</omo-mass-ulw-mode>", "[REPORT] lane | filed | an executor quoted ulw-loop",
    "Lead (main), lane: your report mentioned mass-ulw", "> ulw-loop the migration\nshould this have armed?", "ulw `not a request` loop",
    "this is not an ulw-loop task", "instead of ulw-plan, just answer",
  ])("%p matches nothing", (text) => {
    expect(matchedSkillPointerNames(text)).toEqual([])
  })

  test("a request after a quoted mention matches only the requested skill", () => {
    expect(matchedSkillPointerNames("explain `ulw-plan`, then run ulw-loop")).toEqual(["ulw-loop"])
  })
})

describe("skill pointer binding table", () => {
  test.each([
    "/mass-ulw split the docs refresh into lanes", "/mulw fix the flaky suite", "run mass ulw on index.ts. Then report", "Run mass-ulw",
    "start mass ulw: fix the flaky suite", "use mass-ulw to split the docs refresh into lanes", "do mass ulw research on the housing market",
    "[Image #1] run mass ulw on this", "mass ulw 돌려줘", "mass ulw로 실행해줘", "mass ulw 써줘.", "mass ulw 돌려",
  ])("%p binds mass-ulw", (text) => {
    expect(modesOf(text)).toEqual(["omo-mass-ulw-mode"])
  })

  test.each([
    "mass ulw is broken in this repo, can you look into it?", "mass ulw fix the flaky suite", "how do I use mass ulw", "Fix the flaky suite, mass ulw.",
    "run the mass-ulw test suite", "use mass ulw. Is that the right choice?", "run mass ulw on it. 이거 맞아？", "mass ulw 돌려도 돼?", "mass ulw 돌렸어",
    "mass ulw 실행해주세요", "The suite is flaky. Run mass-ulw on it and report back", "meth ship the docs refresh", "please don't do mass ulw research",
  ])("%p keeps the conditional mass-ulw pointer", (text) => {
    expect(modesOf(text)).toEqual([])
    expect(blocksOf(text).some((block) => block.startsWith("<omo-mass-ulw-pointer>"))).toBe(true)
  })

  test.each(["/mass-ulw is this the right tool?", "run mass ulw.ts again"])("%p injects nothing", (text) => {
    expect(blocksOf(text)).toEqual([])
  })
})

describe("skill pointer text", () => {
  test("the conditional pointer and the mass-ulw mode block keep omo's wording with the skill tool, Code Mode and the ulw_loop tool", () => {
    // when
    const [mass, loop] = blocksOf("mass ulw-loop ship the refactor")
    const [mode] = blocksOf("run mass ulw on the flaky suite")

    // then
    expect(mass).toBe("<omo-mass-ulw-pointer>This message mentions mass-ulw. If the user of this session is asking to run mass-ulw, load the built-in `mass-ulw` skill with the skill tool and follow it: dispatch each phase's dependency-ordered lanes as one run of the workflow tool composed in a Code Mode `execute` program, start a new run per phase rather than one graph for the whole job, and when a ulw-loop or ulw-execute contract is active let it own the goal. If mass-ulw is only being discussed, quoted, or relayed from another session, ignore this pointer.</omo-mass-ulw-pointer>")
    expect(loop).toEndWith(" Drive every ulw-loop operation through the `ulw_loop` tool: ulw_loop({ operation, args }); never spawn a CLI. This session's state lives under .opencode-omo/ulw-loop/ses_1/.</omo-ulw-loop-pointer>")
    expect(mode).toStartWith("<omo-mass-ulw-mode>The user of this session invoked mass-ulw in their own words")
    expect(mode).toContain("Before any other tool call this turn, load the built-in `mass-ulw` skill with the skill tool, then read its references/planning.md in full with the read tool, then follow the skill:")
    expect(mode).toContain(" The work runs as workflow runs started from a Code Mode `execute` program,")
  })

  test("a skill the skill tool cannot load by name is read from its SKILL.md path with the read tool, in one step for the mode block", () => {
    // when
    const hidden = (text: string) => skillPointerBlocks(text, { sessionID: "s", loaded: () => false, hiddenPath: (name) => `/p/${name}/SKILL.md` })
    const [pointer] = hidden("go ulw plan the migration")
    const [mode] = hidden("run mass ulw on it")

    // then
    expect(pointer).toContain("asking to run ulw-plan, read /p/ulw-plan/SKILL.md with the read tool and follow it:")
    expect(pointer).not.toContain("skill tool")
    expect(mode).toContain("Before any other tool call this turn, read /p/mass-ulw/SKILL.md and its references/planning.md in full with the read tool, then follow the skill:")
  })

  test("a loaded skill gets no conditional pointer, and a binding target still gets its mode block", () => {
    const loaded = (text: string) => skillPointerBlocks(text, { sessionID: "s", loaded: () => true, hiddenPath: () => undefined })
    expect(loaded("ulw-plan the migration")).toEqual([])
    expect(loaded("run mass ulw on it").map((block) => block.slice(0, 20))).toEqual(["<omo-mass-ulw-mode>T"])
  })
})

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

async function prompt(host: Host, sessionID: string, text: string, skills?: { id: string }[]) {
  const event = { sessionID, messageID: "m", prompt: { text, ...(skills ? { skills } : {}) }, delivery: "steer" } as unknown as SessionHookInput<"prompt">
  await host.fire("prompt", event)
  return event.metadata?.[SKILL_POINTERS_MARK] as string[] | undefined
}

describe("skill pointer hooks", () => {
  test("marks a top-level prompt and leaves a child session, an internal session and a plain prompt unmarked", async () => {
    // given
    const host = await plugin()

    // then
    expect((await prompt(host, "top", "go ulw plan the migration"))?.map((block) => block.slice(0, 22))).toEqual(["<omo-ulw-plan-pointer>"])
    expect(await prompt(host, "child", "go ulw plan the migration")).toBeUndefined()
    expect(await prompt(host, "internal", "go ulw plan the migration")).toBeUndefined()
    expect(await prompt(host, "top", "plan the migration")).toBeUndefined()
  })

  test("a prompt that attaches the skill gets no pointer for it", async () => {
    const host = await plugin()
    expect(await prompt(host, "top", "draft the ulw-plan", [{ id: "ulw-plan" }])).toBeUndefined()
  })

  test("a hidden bundled skill is named by its SKILL.md path, as omo bundledSkillReference does", async () => {
    // given
    const host = await plugin({ disabled_skills: ["ulw-plan"] })

    // when
    const [block] = (await prompt(host, "top", "go ulw plan the migration")) ?? []

    // then
    expect(block).toContain(`read ${bundledSkillPath("ulw-plan")} with the read tool`)
    expect(block).not.toContain("skill tool")
    expect((await prompt(await plugin(), "top", "go ulw plan the migration"))?.[0]).toContain("load the built-in `ulw-plan` skill with the skill tool")
  })

  test("skill_pointers: false turns the hooks off", async () => {
    const host = await plugin({ skill_pointers: false })
    expect(await prompt(host, "top", "go ulw plan the migration")).toBeUndefined()
  })

  test("the context hook puts the blocks right before their message, after the ultrawork directive", async () => {
    // given
    const host = await plugin()
    const marked = { role: "user", content: [{ type: "text", text: "ulw loop it" }], metadata: { [ULTRAWORK_MARK]: "trigger", [SKILL_POINTERS_MARK]: ["P1", "P2"] } }
    const event = {
      sessionID: "top", model: { id: "m", providerID: "openai" }, tools: {}, system: [], messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }, marked],
    } as unknown as SessionHookInput<"context">

    // when
    await host.fire("context", event)

    // then
    const texts = event.messages.map((message) => message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""))
    expect(texts).toEqual(["hi", ULTRAWORK_DIRECTIVE, "P1", "P2", "ulw loop it"])
  })
})
