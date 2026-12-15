// omo 원본 omo-senpi `components/memory/dream-trigger-manual.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: 세션 id를 수동 요청에 전달하고 settled 메서드를 직접 부른다.
import { describe, expect, test } from "bun:test"
import { CONVERSATION, NOW_MS, fireTimer, fixture, writeConversation } from "./dream-trigger.test-support"

describe("manual dream origin", () => {
  test("#given a fresh sub-floor transcript and a recent dream #when a manual dream is requested #then it launches past every gate", async () => {
    const f = await fixture({
      conversationText: "hello memory",
      lastDreamAt: new Date(NOW_MS - 3_600_000).toISOString(),
    })
    const outcome = await f.wiring.requestManualDream(CONVERSATION)
    expect(outcome).toEqual({ fired: true, runId: "run-1", status: "active" })
    expect(f.launches).toHaveLength(1)
    expect(f.launches[0]?.request.trigger).toBe("dream")
    expect(f.launches[0]?.request.origin).toBe("manual")
    expect(f.launches[0]?.request.conversationIds).toEqual([CONVERSATION])
  })

  test("#given dream disabled #when a manual dream is requested #then it still launches", async () => {
    const f = await fixture({ settings: { enabled: false } })
    const outcome = await f.wiring.requestManualDream(CONVERSATION)
    expect(outcome.fired).toBe(true)
    expect(f.launches[0]?.request.origin).toBe("manual")
  })

  test("#given explicit conversation ids #when a manual dream is requested #then those conversations are reserved", async () => {
    const f = await fixture({ conversationText: null })
    await writeConversation(f.identity.paths.transcripts, "conversation-b", "second conversation")
    const outcome = await f.wiring.requestManualDream(CONVERSATION, {
      conversationIds: ["conversation-b"],
      targetDoc: "reference/style.md",
    })
    expect(outcome).toEqual({ fired: true, runId: "run-1", status: "active" })
    expect(f.launches[0]?.request.conversationIds).toEqual(["conversation-b"])
    expect(f.launches[0]?.request.snapshots).toHaveLength(1)
    expect(f.launches[0]?.request.targetDoc).toBe("reference/style.md")
  })

  test("#given no unreflected content anywhere #when a manual dream is requested #then it declines to reserve", async () => {
    const f = await fixture({ conversationText: null })
    const outcome = await f.wiring.requestManualDream(CONVERSATION)
    expect(outcome).toEqual({ fired: false, rejection: "no_unreflected_content" })
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })
})

describe("dream reservation integration", () => {
  test("#given an active reflection run #when the idle timer fires #then the dream queues as pending and does not launch", async () => {
    const f = await fixture()
    await f.store.tryReserve({ trigger: "manual", conversationIds: ["other"], snapshots: [] })
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(0)
    const state = await f.store.readState()
    expect(state.active?.request.trigger).toBe("manual")
    expect(state.pending?.request.trigger).toBe("dream")
    expect(state.pending?.request.origin).toBe("idle")
  })
})
