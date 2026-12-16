// opencode 세션 provider(오너 결정 B4-Q2)를 확인한다. omo 원본 memory-core `search/senpi-session-provider.test.ts`(oh-my-openagent 2253abb938)와
// 같은 것을 본다: 메시지 문서 모양, 도구 결과 문서, hidden 대화, 읽지 못한 대화 건너뛰기.
// 세션·메시지 모양은 실제 opencode serve에서 본 값이다(QA E55 영수증 `observedSessionList`, `observedTalkContext`): 세션의
// `time.created/updated/busy/idle`(ms), user 메시지의 `text`, assistant의 `content` 조각(`tool`의 `state.status/input/content`, `text`의
// `native`), 메시지 사이의 `idle` 항목. 페이지 동작은 가짜 서버 컨텍스트의 `session.list`(QA E54 실측)이다.
import { describe, expect, test } from "bun:test"
import { internalSessionMetadata } from "../../../../src/internal-session.ts"
import { searchTranscripts } from "../../../../src/memory/core/search/engine"
import { OpencodeSessionProvider } from "../../../../src/memory/core/search/opencode-session-provider"
import { createFakeServerContext, type SessionInfo } from "../../../helpers/fake-context.ts"

const observedTalk = [
  {
    id: "msg_278ef20b8001OblgyYRpYboBP0",
    time: { created: 1797325267156 },
    text: "My coworker Priya Raman is the release manager for the billing service.",
    type: "user",
  },
  {
    id: "msg_278ef20dd001Qe4ALVkmYlyGKK",
    time: { created: 1797325267172, firstToken: 1797325268433, streamed: 1797325268941, completed: 1797325268951 },
    type: "assistant",
    agent: "build",
    model: { id: "gpt-6-luna", providerID: "openai" },
    content: [
      { type: "reasoning", text: "Plan the reply." },
      {
        type: "tool",
        id: "call_4f35c84598494d83bad4de91c5cd13df",
        name: "todo",
        executed: false,
        native: { itemId: "fc_00ef438f44ac402c016b2101d46d2887d0b80c2e38d432e1b9" },
        state: {
          status: "completed",
          input: { op: "init", list: [{ phase: "Reply", items: ["Acknowledge Priya's preference"] }] },
          content: [{ type: "text", text: "Ask: reply about Priya Raman" }],
        },
      },
    ],
  },
  {
    id: "msg_278ef2f200013rwBvyvci57Rza",
    time: { created: 1797325270824, completed: 1797325272507 },
    type: "assistant",
    agent: "build",
    model: { id: "gpt-6-luna", providerID: "openai" },
    content: [{ type: "text", text: "Priya prefers written status updates.", native: { itemId: "msg_00ef", phase: "final_answer" } }],
  },
  { id: "msg_278ef35e3001SccpEqxMAQqgqm", time: { created: 1797325272547 }, type: "idle" },
]

function session(id: string, updated: number, extra: Readonly<Record<string, unknown>> = {}): SessionInfo {
  return { id, title: id, time: { created: updated, updated, busy: updated, idle: updated }, ...extra } as unknown as SessionInfo
}

describe("opencode session provider", () => {
  test("#given an observed conversation #when it loads #then user, assistant and finished tool results become search documents", async () => {
    // given
    const host = createFakeServerContext()
    host.setSession("ses_talk", session("ses_talk", 1797325272507))
    host.setMessages("ses_talk", observedTalk as never)

    // when
    const provider = await OpencodeSessionProvider.load(host.context.session)

    // then
    expect(provider.listConversations()).toEqual([{
      id: "ses_talk",
      messages: [
        { id: "msg_278ef20b8001OblgyYRpYboBP0", conversationId: "ses_talk", date: "2026-12-15T09:01:07.156Z", messageType: "user",
          content: "My coworker Priya Raman is the release manager for the billing service." },
        { id: "msg_278ef20dd001Qe4ALVkmYlyGKK", conversationId: "ses_talk", date: "2026-12-15T09:01:07.172Z", messageType: "assistant", content: "",
          reasoning: "Plan the reply.",
          toolCalls: [{ name: "todo", arguments: '{"op":"init","list":[{"phase":"Reply","items":["Acknowledge Priya\'s preference"]}]}' }] },
        { id: "msg_278ef20dd001Qe4ALVkmYlyGKK:call_4f35c84598494d83bad4de91c5cd13df", conversationId: "ses_talk", date: "2026-12-15T09:01:07.172Z",
          messageType: "toolResult", toolReturn: "Ask: reply about Priya Raman", toolCalls: [{ name: "todo" }] },
        { id: "msg_278ef2f200013rwBvyvci57Rza", conversationId: "ses_talk", date: "2026-12-15T09:01:10.824Z", messageType: "assistant",
          content: "Priya prefers written status updates." },
      ],
    }])
  })

  test("#given more sessions than one list page #when it loads #then every session is read", async () => {
    // given
    const host = createFakeServerContext()
    for (let index = 0; index < 55; index += 1) {
      host.setSession(`ses_${index}`, session(`ses_${index}`, 1000 + index))
      host.setMessages(`ses_${index}`, [{ id: `msg_${index}`, type: "user", text: `note ${index}`, time: { created: 1000 + index } }] as never)
    }

    // when
    const provider = await OpencodeSessionProvider.load(host.context.session)

    // then
    expect(provider.listConversations().length).toBe(55)
  })

  test("#given reads that finish out of order #when it loads #then at most eight run at once and conversations keep the list order", async () => {
    // given: 뒤 세션의 읽기가 먼저 끝난다(마이크로태스크 수로 순서를 정한다)
    const host = createFakeServerContext()
    for (let index = 0; index < 20; index += 1) {
      host.setSession(`ses_${index}`, session(`ses_${index}`, 1000 + index))
      host.setMessages(`ses_${index}`, [{ id: `msg_${index}`, type: "user", text: `note ${index}`, time: { created: 1000 + index } }] as never)
    }
    let inFlight = 0
    let maxInFlight = 0
    const reader = {
      list: host.context.session.list,
      context: async (input: { readonly sessionID: string }) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        for (let tick = 0; tick < 1000 - Number(input.sessionID.slice(4)) * 40; tick += 1) await Promise.resolve()
        inFlight -= 1
        return host.context.session.context(input)
      },
    }
    const listed = (await host.context.session.list({})).data.map((item) => item.id)

    // when
    const provider = await OpencodeSessionProvider.load(reader)

    // then
    expect(maxInFlight).toBe(8)
    expect(provider.listConversations().map((conversation) => conversation.id)).toEqual(listed)
  })

  test("#given many sessions #when it loads #then at most eight read results wait to become documents", async () => {
    // given: 결과 배열의 반복자를 감싸서 문서로 바뀐 시점을 기록한다. 새 읽기가 시작될 때 문서로 바뀌지 않은 결과는
    // 다른 worker 7개의 결과까지만 있어야 한다(새 읽기와 합쳐 8개).
    const host = createFakeServerContext()
    for (let index = 0; index < 20; index += 1) {
      host.setSession(`ses_${index}`, session(`ses_${index}`, 1000 + index))
      host.setMessages(`ses_${index}`, [{ id: `msg_${index}`, type: "user", text: `note ${index}`, time: { created: 1000 + index } }] as never)
    }
    let unconverted = 0
    let maxUnconverted = 0
    const reader = {
      list: host.context.session.list,
      context: async (input: { readonly sessionID: string }) => {
        maxUnconverted = Math.max(maxUnconverted, unconverted)
        const messages = [...(await host.context.session.context(input))]
        const values = messages[Symbol.iterator].bind(messages)
        messages[Symbol.iterator] = () => {
          unconverted -= 1
          return values()
        }
        unconverted += 1
        return messages
      },
    }

    // when
    const provider = await OpencodeSessionProvider.load(reader)

    // then
    expect(maxUnconverted).toBeLessThan(8)
    expect(provider.listConversations().length).toBe(20)
  })

  test("#given many sessions #when it loads #then read results converted to documents are released", async () => {
    // given: 결과 배열마다 WeakRef를 둔다. 새 읽기가 시작될 때 GC를 실행하고 살아 있는 결과를 센다. 문서로 바꾼 결과를 놓으면
    // 다른 worker 7개의 결과까지만 살아 있다. provider가 결과를 계속 붙잡으면 읽은 세션 수만큼 늘어난다.
    const host = createFakeServerContext()
    for (let index = 0; index < 40; index += 1) {
      host.setSession(`ses_${index}`, session(`ses_${index}`, 1000 + index))
      host.setMessages(`ses_${index}`, [{ id: `msg_${index}`, type: "user", text: `note ${index}`, time: { created: 1000 + index } }] as never)
    }
    const results: WeakRef<object>[] = []
    let maxAlive = 0
    const reader = {
      list: host.context.session.list,
      context: async (input: { readonly sessionID: string }) => {
        await Promise.resolve()
        Bun.gc(true)
        maxAlive = Math.max(maxAlive, results.filter((result) => result.deref() !== undefined).length)
        const messages = [...(await host.context.session.context(input))]
        results.push(new WeakRef(messages))
        return messages
      },
    }

    // when
    const provider = await OpencodeSessionProvider.load(reader)

    // then
    expect(maxAlive).toBeLessThan(8)
    expect(provider.listConversations().length).toBe(40)
  })

  test("#given archived and internal sessions #when a search runs #then archived is hidden unless asked for and internal never appears", async () => {
    // given
    const host = createFakeServerContext()
    host.setSession("ses_live", session("ses_live", 3))
    host.setSession("ses_archived", session("ses_archived", 2, { time: { created: 1, updated: 2, archived: 2 } }))
    host.setSession("ses_internal", session("ses_internal", 1, { metadata: internalSessionMetadata("memory-people-ask") }))
    for (const id of ["ses_live", "ses_archived", "ses_internal"])
      host.setMessages(id, [{ id: `msg_${id}`, type: "user", text: "Priya Raman", time: { created: 1 } }] as never)

    const reads: string[] = []
    const reader = { list: host.context.session.list, context: (input: { sessionID: string }) => { reads.push(input.sessionID); return host.context.session.context(input as never) } }

    // when
    const provider = await OpencodeSessionProvider.load(reader as never)

    // then
    expect(reads.sort()).toEqual(["ses_archived", "ses_live"])
    expect(searchTranscripts(provider, '"Priya Raman"').map((result) => result.conversationId)).toEqual(["ses_live"])
    expect(searchTranscripts(provider, '"Priya Raman"', { includeHidden: true }).map((result) => result.conversationId).sort())
      .toEqual(["ses_archived", "ses_live"])
  })

  test("#given plugin-injected and compaction messages #when it loads #then only conversation messages remain", async () => {
    // given
    const host = createFakeServerContext()
    host.setSession("ses_mixed", session("ses_mixed", 1))
    host.setMessages("ses_mixed", [
      { id: "msg_s", type: "synthetic", text: "Priya Raman synthetic", time: { created: 1 } },
      { id: "msg_y", type: "system", text: "Priya Raman system", time: { created: 1 } },
      { id: "msg_c", type: "compaction", status: "completed", reason: "auto", summary: "Priya Raman summary", time: { created: 1 } },
      { id: "msg_u", type: "user", text: "Priya Raman", time: { created: 1 } },
    ] as never)

    // when
    const provider = await OpencodeSessionProvider.load(host.context.session)

    // then
    expect(provider.listConversations()[0]?.messages.map((message) => message.id)).toEqual(["msg_u"])
  })

  test("#given a session that cannot be read #when it loads #then the other sessions still load", async () => {
    // given
    const host = createFakeServerContext()
    host.setSession("ses_gone", session("ses_gone", 2))
    host.setSession("ses_kept", session("ses_kept", 1))
    host.setMessages("ses_kept", [{ id: "msg_k", type: "user", text: "kept", time: { created: 1 } }] as never)
    host.failNext("session.context")

    // when
    const provider = await OpencodeSessionProvider.load(host.context.session)

    // then
    expect(provider.listConversations().map((conversation) => conversation.id)).toEqual(["ses_kept"])
  })
})
