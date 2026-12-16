// omo 원본 omo-senpi `components/memory/commands/people-ask.test.ts`(oh-my-openagent 2253abb938)를 이식했다.
// 바꾼 점: senpi CLI prefix 인자 테스트는 senpi 자식 프로세스에만 있는 경로이다. 대신 opencode 내부 작업 세션 runner를 가짜 서버 컨텍스트로
// 확인한다. 세션 `outcome`과 메시지 모양은 실제 opencode serve에서 본 값이다(QA E36·E55 영수증, `test/memory/extractor.test.ts`와 같음).
import { describe, expect, test } from "bun:test"
import { internalSessionMetadata } from "../../../src/internal-session.ts"
import {
  ABSTENTION_LINE,
  buildAskPrompt,
  hasNoEvidence,
  PEOPLE_ASK_AGENT,
  PEOPLE_ASK_PERSONA,
  registerPeopleAsk,
  type PeopleAskEvidence,
  type PeopleAskRequest,
} from "../../../src/memory/commands/people-ask"
import type { TranscriptProvider } from "../../../src/memory/core/search/engine"
import { readSettings } from "../../../src/options.ts"
import { createFakeServerContext, type SessionInfo } from "../../helpers/fake-context.ts"
import { fakeDeps, invoke, peopleFixture } from "./people.test-support"

const NO_TRANSCRIPTS: TranscriptProvider = { listConversations: () => [] }
const luna = { id: "gpt-6-luna", modelID: "gpt-6-luna", providerID: "openai", enabled: true, limit: { context: 400000, output: 128000 }, cost: [] }

function recorder(answer: string) {
  const asked: PeopleAskRequest[] = []
  return { asked, ask: async (request: PeopleAskRequest) => (asked.push(request), answer) }
}

describe("/people --ask", () => {
  test("#given no evidence for the person #when --ask runs #then it abstains without launching a child", async () => {
    // given
    const identity = await peopleFixture()
    const { asked, ask } = recorder("never reached")
    const harness = fakeDeps(identity, { people: { ask }, transcripts: { load: async () => NO_TRANSCRIPTS, warn: () => {} } })

    // when
    const result = await invoke(harness, 'nia-blank --ask "does nia ship on fridays?"')

    // then
    expect(hasNoEvidence({ card: [], observations: [], searchHits: [] })).toBe(true)
    expect(asked).toEqual([])
    expect(result).toEqual({ text: ABSTENTION_LINE, level: "info" })
  }, 30_000)

  test("#given card and observation evidence #when --ask runs #then the quick child receives that evidence and its answer renders", async () => {
    // given
    const identity = await peopleFixture(3)
    const { asked, ask } = recorder("Jane reviews small diffs.")
    const harness = fakeDeps(identity, { people: { ask }, transcripts: { load: async () => NO_TRANSCRIPTS, warn: () => {} } })

    // when
    const result = await invoke(harness, 'jane-doe --ask "how does jane review?"')

    // then
    expect(asked.length).toBe(1)
    expect(asked[0]?.question).toBe("how does jane review?")
    expect(asked[0]?.slug).toBe("jane-doe")
    const evidence = asked[0]?.evidence as PeopleAskEvidence
    expect(evidence.card).toEqual([
      "IDENTITY: staff engineer",
      "ATTRIBUTE: prefers small diffs",
      "RELATIONSHIP: reports-to: human",
    ])
    expect(evidence.observations.length).toBe(4)
    expect(hasNoEvidence(evidence)).toBe(false)
    expect(result).toEqual({ text: "Jane reviews small diffs.", level: "info" })
  }, 30_000)

  test("#given only a past conversation names the person #when --ask runs #then the child receives that transcript hit as evidence", async () => {
    // given
    const identity = await peopleFixture()
    const { asked, ask } = recorder("Nia ships on Fridays.")
    const transcripts: TranscriptProvider = {
      listConversations: () => [{
        id: "ses_past",
        messages: [{ id: "msg_u1", conversationId: "ses_past", date: "2026-03-02T10:00:00.000Z", messageType: "user", content: "Nia Blank   ships\non Fridays." }],
      }],
    }
    const harness = fakeDeps(identity, { people: { ask }, transcripts: { load: async () => transcripts, warn: () => {} } })

    // when
    await invoke(harness, 'nia-blank --ask "does nia ship on fridays?"')

    // then
    expect(asked[0]?.evidence).toEqual({ card: [], observations: [], searchHits: ["2026-03-02T10:00:00.000Z user Nia Blank ships on Fridays."] })
  }, 30_000)

  test("#given the conversation list cannot be read #when --ask runs #then it warns once and answers from the card and observations", async () => {
    // given: omo는 세션 디렉터리가 없으면 검색 근거만 빈 목록으로 하고 답한다(people-search.ts:22)
    const identity = await peopleFixture(3)
    const { asked, ask } = recorder("Jane reviews small diffs.")
    const warnings: unknown[] = []
    const failure = new Error("session.list failed")
    const harness = fakeDeps(identity, { people: { ask }, transcripts: { load: async () => { throw failure }, warn: (error) => void warnings.push(error) } })

    // when
    const result = await invoke(harness, 'jane-doe --ask "how does jane review?"')

    // then
    expect(result).toEqual({ text: "Jane reviews small diffs.", level: "info" })
    expect(asked[0]?.evidence.searchHits).toEqual([])
    expect(asked[0]?.evidence.card.length).toBe(3)
    expect(warnings.length).toBe(1)
    expect((warnings[0] as Error).cause).toBe(failure)
  }, 30_000)

  test("#given the all flag with --ask #when it runs #then the evidence keeps the capped observation set", async () => {
    // given
    const identity = await peopleFixture(25)
    const { asked, ask } = recorder("ok")
    const harness = fakeDeps(identity, { people: { ask }, transcripts: { load: async () => NO_TRANSCRIPTS, warn: () => {} } })

    // when
    await invoke(harness, 'jane-doe --all --ask "anything?"')

    // then
    expect(asked[0]?.evidence.observations.length).toBe(21)
  }, 30_000)
})

describe("people-ask runner", () => {
  const request: PeopleAskRequest = {
    slug: "jane-doe",
    displayName: "Jane Doe",
    question: "how does jane review?",
    evidence: { card: ["IDENTITY: staff engineer"], observations: [], searchHits: [] },
  }
  const settings = readSettings({ categories: { quick: { model: "openai/gpt-6-luna" } } }, (problem) => { throw new Error(problem) })

  async function harness(deadlineMs?: number) {
    const host = createFakeServerContext({ directory: "/work" })
    host.setModels([luna] as never)
    const warnings: unknown[] = []
    const ask = await registerPeopleAsk(host.context, { settings, warn: (error) => void warnings.push(error), ...(deadlineMs === undefined ? {} : { deadlineMs }) })
    return { host, ask, warnings }
  }

  test("#given a resolved quick model #when the runner asks #then one bare internal session answers and is removed", async () => {
    // given
    const { host, ask } = await harness()
    let toolsSeen: string[] = []
    let systemSeen: unknown[] = []
    let messagesSeen: unknown[] = []
    host.setWait(async ({ sessionID }) => {
      // 다른 훅이 먼저 넣은 메시지이다(QA E55 실측: todo 첫 턴 리마인더가 질문 뒤에 들어옴).
      const event = {
        sessionID,
        tools: { read: {}, memory: {}, todo: {} },
        system: [{ type: "text", text: "opencode base prompt" }, { type: "text", text: PEOPLE_ASK_PERSONA }],
        messages: [
          { role: "user", content: [{ type: "text", text: buildAskPrompt(request) }] },
          { role: "user", content: [{ type: "text", text: "<system-reminder>\nThis is the first request of the session.\n</system-reminder>" }] },
        ],
      }
      await host.fire("context", event as never)
      toolsSeen = Object.keys(event.tools)
      systemSeen = event.system
      messagesSeen = event.messages
      host.setSession(sessionID, { ...(await host.context.session.get({ sessionID })), outcome: "succeeded" } as SessionInfo)
      host.setMessages(sessionID, [
        { id: "msg_u", type: "user", text: buildAskPrompt(request), time: { created: 1 } },
        { id: "msg_a", type: "assistant", agent: PEOPLE_ASK_AGENT, model: { id: "gpt-6-luna", providerID: "openai" }, time: { created: 2 },
          content: [{ type: "reasoning", text: "thinking" }, { type: "text", text: "  Jane is a staff engineer.  " }] },
      ] as never)
    })

    // when
    const answer = await ask.runner(request)

    // then
    expect(answer).toBe("Jane is a staff engineer.")
    expect(host.creates).toEqual([{
      agent: PEOPLE_ASK_AGENT,
      model: { providerID: "openai", id: "gpt-6-luna", variant: "low" },
      title: "memory people ask",
      location: { directory: "/work" },
      metadata: internalSessionMetadata(PEOPLE_ASK_AGENT),
    }])
    expect(host.prompts).toEqual([{ sessionID: "ses_child1", text: buildAskPrompt(request) }])
    expect(toolsSeen).toEqual([])
    expect(systemSeen).toEqual([{ type: "text", text: PEOPLE_ASK_PERSONA }])
    expect(messagesSeen).toEqual([{ role: "user", content: [{ type: "text", text: buildAskPrompt(request) }] }])
    expect(host.removes).toEqual([{ sessionID: "ses_child1" }])
    expect(ask.isAsking("ses_child1")).toBe(false)
    const agent = host.agents().get(PEOPLE_ASK_AGENT) as unknown as { readonly hidden: boolean; readonly system: string; readonly permissions: unknown }
    expect({ hidden: agent.hidden, system: agent.system, permissions: agent.permissions }).toEqual({
      hidden: true, system: PEOPLE_ASK_PERSONA, permissions: [{ action: "*", resource: "*", effect: "deny" }],
    })
  })

  test("#given text parts past the 32K limit #when the runner reads the answer #then it appends whole parts while under the limit and never cuts one", async () => {
    // given: omo `runChild`처럼 길이가 한도 미만인 동안 조각을 통째로 붙인다
    const { host, ask } = await harness()
    const first = "a".repeat(32 * 1024 - 1)
    const second = "답".repeat(100)
    host.setWait(async ({ sessionID }) => {
      host.setSession(sessionID, { ...(await host.context.session.get({ sessionID })), outcome: "succeeded" } as SessionInfo)
      host.setMessages(sessionID, [
        { id: "msg_a", type: "assistant", agent: PEOPLE_ASK_AGENT, model: { id: "gpt-6-luna", providerID: "openai" }, time: { created: 2 },
          content: [{ type: "text", text: first }, { type: "text", text: second }, { type: "text", text: "dropped" }] },
      ] as never)
    })

    // when
    const answer = await ask.runner(request)

    // then
    expect(answer).toBe(first + second)
  })

  test("#given another session #when its context hook runs #then the people-ask hook leaves it alone", async () => {
    // given
    const { host } = await harness()
    const event = { sessionID: "ses_user", tools: { read: {} }, system: [{ type: "text", text: "opencode base prompt" }], messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }

    // when
    await host.fire("context", event as never)

    // then
    expect(event).toEqual({ sessionID: "ses_user", tools: { read: {} }, system: [{ type: "text", text: "opencode base prompt" }], messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] })
  })

  test("#given no available quick model #when the runner asks #then it abstains without creating a session", async () => {
    // given
    const { host, ask } = await harness()
    host.setModels([])

    // when
    const answer = await ask.runner(request)

    // then
    expect(answer).toBe(ABSTENTION_LINE)
    expect(host.creates).toEqual([])
  })

  test("#given a turn that does not succeed #when the runner asks #then it abstains and removes the session", async () => {
    // given
    const { host, ask } = await harness()
    host.setWait(async ({ sessionID }) => {
      host.setSession(sessionID, { ...(await host.context.session.get({ sessionID })), outcome: "failed" } as SessionInfo)
    })

    // when
    const answer = await ask.runner(request)

    // then
    expect(answer).toBe(ABSTENTION_LINE)
    expect(host.removes).toEqual([{ sessionID: "ses_child1" }])
  })

  test("#given a child that outlives the deadline #when the runner asks #then it interrupts, abstains and removes the session", async () => {
    // given
    const { host, ask } = await harness(20)
    const never = Promise.withResolvers<void>()
    host.setWait(() => never.promise)

    // when
    const answer = await ask.runner(request)

    // then
    expect(answer).toBe(ABSTENTION_LINE)
    expect(host.interrupts).toEqual([{ sessionID: "ses_child1" }])
    expect(host.removes).toEqual([{ sessionID: "ses_child1" }])
    never.resolve()
  })

  test("#given the people-ask agent #when a permission is evaluated #then it is denied", async () => {
    // given
    const { host } = await harness()

    // when
    const evaluated = await host.evaluate({ agent: PEOPLE_ASK_AGENT, action: "read", resources: ["x"], effect: "allow" } as never)

    // then
    expect(evaluated.effect).toBe("deny")
  })
})
