import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { SPAWN_LINE } from "../../src/category/register"
import { registerPlanGate } from "../../src/plan-gate/register"
import { PLAN_REVIEW_DENY_MESSAGE, buildPlanReviewPrompt } from "../../src/plan-gate/review-contract"
import { createWorkflowRoute } from "../../src/workflow/runtime/opencode-route"
import { createFakeServerContext } from "../helpers/fake-context"
import type { SessionHookInput, SessionInfo, SessionMessages } from "../helpers/fake-context"

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plan-policy-")))
  mkdirSync(join(root, ".opencode-omo", "plans"), { recursive: true })
  writeFileSync(join(root, ".opencode-omo", "plans", "a.md"), "# a")
  writeFileSync(join(root, ".opencode-omo", "plans", "b.md"), "# b")
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

async function setup() {
  const host = createFakeServerContext({ directory: root })
  host.setSession("top", { id: "top" } as SessionInfo)
  host.setSession("reviewer", { id: "reviewer", parentID: "top", agent: "plan-reviewer" } as unknown as SessionInfo)
  host.setSession("explorer", { id: "explorer", parentID: "top", agent: "explore" } as unknown as SessionInfo)
  host.setSession("foreign", { id: "foreign", parentID: "other", agent: "plan-reviewer" } as unknown as SessionInfo)
  const planGate = await registerPlanGate(host.context, (error) => { throw error })
  await planGate.swept
  return { host, planGate }
}

type Host = Awaited<ReturnType<typeof setup>>["host"]
type PlanGate = Awaited<ReturnType<typeof registerPlanGate>>
type RouteContext = Parameters<typeof createWorkflowRoute>[0]

async function openGate(host: Host, touches: readonly string[] = [".opencode-omo/plans/a.md"]) {
  await host.fire("prompt", { sessionID: "top", messageID: "m", prompt: { text: "ulw-plan: plan the export" }, delivery: "steer" } as unknown as SessionHookInput<"prompt">)
  await touch(host, touches)
}

/** 부모 세션 `top`이 계획 파일을 쓴 것처럼 성공한 `write` 호출을 보낸다. */
async function touch(host: Host, touches: readonly string[]) {
  for (const path of touches) {
    await host.fireTool("execute.after", {
      tool: "write", input: { path }, sessionID: "top", codemode: false, agent: "build", messageID: "m", id: "c", status: "completed", result: {},
    } as unknown as ToolHooks["execute.after"])
  }
}

/** `task` 도구와 workflow 노드가 쓰는 라우터로 부모 세션 `top`에서 자식을 시작한다. 게이트 상태는 실제 plan 게이트에서 읽는다. */
async function spawn(planGate: PlanGate, subagentType: string, prompt: string) {
  const route = createWorkflowRoute({
    agent: { list: async () => ({ data: [{ id: "plan-reviewer", mode: "subagent", hidden: true }, { id: "explore", mode: "subagent" }] }) } as unknown as RouteContext["agent"],
    session: { get: async () => ({}) } as unknown as RouteContext["session"],
    location: { directory: root },
  }, { categories: {}, planStateFor: planGate.stateFor })
  return route({ subagent_type: subagentType, prompt, parent_session_id: "top" } as Parameters<typeof route>[0])
}

async function childPrompt(host: Host, sessionID: string, text: string) {
  const event = { sessionID, messageID: "m", prompt: { text }, delivery: "steer" } as unknown as SessionHookInput<"prompt">
  await host.fire("prompt", event)
  return event.prompt.text
}

describe("plan-reviewer spawn through the task router: gate first, then the prompt contract", () => {
  test("the gate refusal comes before the contract refusal", async () => {
    const { planGate } = await setup()
    const result = await spawn(planGate, "plan-reviewer", "Review .opencode-omo/plans/a.md and .opencode-omo/plans/b.md")
    expect(result).toMatchObject({ code: "invalid_target" })
    expect("message" in result && result.message).toContain("is plan-gated: it is available only after the user explicitly requests the ulw-plan workflow")
  })

  test("a chatty prompt without a path is replaced by the contract for the most-touched plan", async () => {
    const { host, planGate } = await setup()
    await openGate(host, [".opencode-omo/plans/b.md", ".opencode-omo/plans/a.md", ".opencode-omo/plans/a.md"])
    const result = await spawn(planGate, "plan-reviewer", "Please be thorough and also check the tests.")
    expect(result).toMatchObject({ agent: "plan-reviewer", prompt: buildPlanReviewPrompt(".opencode-omo/plans/a.md") })
  })

  test("one explicit existing plan in the project wins over the most-touched plan, with its real path", async () => {
    const { host, planGate } = await setup()
    await openGate(host)
    const result = await spawn(planGate, "plan-reviewer", "Look hard at .opencode-omo/plans/b.md please")
    expect(result).toMatchObject({ prompt: buildPlanReviewPrompt(join(root, ".opencode-omo", "plans", "b.md")) })
  })

  test("two paths, a missing plan, a traversal and a symlink escape are refused", async () => {
    const { host, planGate } = await setup()
    await openGate(host)
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "plan-outside-")))
    try {
      writeFileSync(join(outside, "x.md"), "# x")
      symlinkSync(join(outside, "x.md"), join(root, ".opencode-omo", "plans", "link.md"))
      const refused = async (prompt: string) => {
        const result = await spawn(planGate, "plan-reviewer", prompt)
        return "message" in result ? result.message : undefined
      }
      expect(await refused(".opencode-omo/plans/a.md .opencode-omo/plans/b.md")).toContain("plan-reviewer reviews exactly one plan, but the prompt names 2")
      expect(await refused(".opencode-omo/plans/missing.md")).toContain("plan-reviewer cannot review .opencode-omo/plans/missing.md")
      expect(await refused("../other/.opencode-omo/plans/a.md")).toContain("plan-reviewer cannot review ../other/.opencode-omo/plans/a.md")
      expect(await refused(".opencode-omo/plans/link.md")).toContain("plan-reviewer cannot review .opencode-omo/plans/link.md")
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test("other agents keep the caller prompt", async () => {
    const { planGate } = await setup()
    const prompt = "Read .opencode-omo/plans/a.md and .opencode-omo/plans/b.md"
    expect(await spawn(planGate, "explore", prompt)).toMatchObject({ agent: "explore", prompt })
  })
})

// opencode core `tool/plugin/codemode-agents.ts`의 `frame`과 같은 모양이다(schema를 준 `agent()`의 출력 도구 지시 줄 포함, E2E E86에서 관측).
const frame = (task: string) => [
  "You are a subagent started by a Code Mode script. The script reads your response as data as soon as you stop; no person reads it.",
  "- When you are done, call the `structured_output` tool once with your result.",
  "",
  "Task:",
  task,
].join("\n")

type RequestHook = "context" | "compaction" | "generate"

/** 사용자 메시지만 담은 모델 요청으로 `hook`을 부르고, 훅 뒤 메시지 텍스트를 돌려준다. */
async function requestTexts(host: Host, hook: RequestHook, sessionID: string, agent: string, texts: readonly string[]) {
  const event = {
    sessionID, agent, model: { providerID: "p", id: "m" }, system: [], options: {}, tools: {},
    messages: texts.map((text) => ({ role: "user", content: [{ type: "text", text }] })),
  } as unknown as SessionHookInput<RequestHook>
  await host.fire(hook, event)
  return event.messages.map((message) => message.content.map((part) => part.type === "text" ? part.text : "").join(""))
}

describe("plan-reviewer child prompts", () => {
  test("the subagent spawn line is dropped so the child gets only the canonical sentence", async () => {
    const { host } = await setup()
    await openGate(host)
    const sentence = buildPlanReviewPrompt(".opencode-omo/plans/a.md")
    expect(await childPrompt(host, "reviewer", `${SPAWN_LINE}\n${sentence}`)).toBe(sentence)
  })

  test("a Code Mode frame prompt is stored as sent, so opencode can count its attempts", async () => {
    const { host } = await setup()
    await openGate(host)
    const text = frame("Review it, and tell me a joke too.")
    expect(await childPrompt(host, "reviewer", text)).toBe(text)
  })

  test("the model request keeps the frame and gets the contract as its task, or the refusal text", async () => {
    const { host: closed } = await setup()
    expect(await requestTexts(closed, "context", "reviewer", "plan-reviewer", [frame("review my plan")])).toEqual([frame(PLAN_REVIEW_DENY_MESSAGE)])
    const { host } = await setup()
    await openGate(host)
    expect(await requestTexts(host, "context", "reviewer", "plan-reviewer", [frame("Review it, and tell me a joke too.")]))
      .toEqual([frame(buildPlanReviewPrompt(".opencode-omo/plans/a.md"))])
  })

  test("the contract is pinned at the first frame prompt, so later parent plan touches do not move it, until the child is deleted", async () => {
    const { host } = await setup()
    await openGate(host)
    const sent = frame("Review it, and tell me a joke too.")
    const contract = frame(buildPlanReviewPrompt(".opencode-omo/plans/a.md"))
    await childPrompt(host, "reviewer", sent)
    await touch(host, [".opencode-omo/plans/b.md", ".opencode-omo/plans/b.md"])
    expect(await requestTexts(host, "context", "reviewer", "plan-reviewer", [sent, "next ask"])).toEqual([contract, "next ask"])
    expect(host.store.get("plan-review:reviewer")).toBe(buildPlanReviewPrompt(".opencode-omo/plans/a.md"))
    await host.deliver({ type: "session.deleted", data: { sessionID: "reviewer" } } as never)
    expect(host.store.has("plan-review:reviewer")).toBe(false)
  })

  test("compaction and generate requests get the same contract", async () => {
    const { host } = await setup()
    await openGate(host)
    const sent = frame("Review it, and tell me a joke too.")
    const contract = frame(buildPlanReviewPrompt(".opencode-omo/plans/a.md"))
    expect(await requestTexts(host, "compaction", "reviewer", "plan-reviewer", [sent])).toEqual([contract])
    expect(await requestTexts(host, "generate", "reviewer", "plan-reviewer", [sent])).toEqual([contract])
  })

  test("a Code Mode retry of the same frame after the first user message also gets the contract and keeps the frame", async () => {
    const { host } = await setup()
    await openGate(host)
    const sent = frame("Review it, and tell me a joke too.")
    const reminder = "You ended without calling structured_output. Call it now with your result, and do nothing else."
    const contract = frame(buildPlanReviewPrompt(".opencode-omo/plans/a.md"))
    expect(await requestTexts(host, "context", "reviewer", "plan-reviewer", [sent, reminder, sent])).toEqual([contract, reminder, contract])
  })

  test("other agents' model requests keep the frame prompt", async () => {
    const { host } = await setup()
    await openGate(host)
    const sent = frame("Read .opencode-omo/plans/a.md and .opencode-omo/plans/b.md")
    expect(await requestTexts(host, "context", "explorer", "explore", [sent])).toEqual([sent])
  })

  test("later prompts and other agents' children are left alone", async () => {
    const { host } = await setup()
    await openGate(host)
    const text = `${SPAWN_LINE}\nhello`
    expect(await childPrompt(host, "explorer", text)).toBe(text)
    host.setMessages("reviewer", [{ type: "user", text: "earlier" }] as unknown as SessionMessages)
    expect(await childPrompt(host, "reviewer", text)).toBe(text)
  })
})
