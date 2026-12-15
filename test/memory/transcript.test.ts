import { describe, expect, it } from "bun:test"
import { transcriptProjections } from "../../src/memory/transcript.ts"

// 메시지 모양은 실제 opencode serve의 session.context 응답(QA E11 영수증, 2026-12-14)과 schema session-message.ts를 따른다.
const user = { id: "msg_u1", type: "user", text: "Never push to main.", time: { created: 1797210346664 } }
const assistant = {
  id: "msg_a1",
  type: "assistant",
  agent: "build",
  model: { id: "gpt-6-luna", providerID: "openai" },
  time: { created: 1797210346681, completed: 1797210348868 },
  content: [
    { type: "reasoning", text: "Check the branch." },
    {
      type: "tool", id: "call_1", name: "bash", executed: false, time: { created: 1797210348315 },
      state: { status: "completed", input: { command: "git status" }, content: [{ type: "text", text: "On branch dev" }] },
    },
    {
      type: "tool", id: "call_2", name: "read", time: { created: 1797210348316 },
      state: { status: "error", input: { path: "x" }, error: { _tag: "Tool.Error", message: "not found" } },
    },
    { type: "text", text: "Understood, I will use a branch." },
  ],
}

describe("transcriptProjections", () => {
  it("maps user and assistant messages the way senpi projects its branch for the journal", () => {
    // when
    const projections = transcriptProjections([user, assistant])

    // then
    expect(projections).toEqual([
      { kind: "user", messageId: "msg_u1", text: "Never push to main." },
      {
        kind: "assistant",
        messageId: "msg_a1",
        textBlocks: ["Understood, I will use a branch."],
        reasoningBlocks: ["Check the branch."],
        toolCalls: [
          { callId: "call_1", name: "bash", argsText: '{"command":"git status"}', resultText: "On branch dev", resultOk: true },
          { callId: "call_2", name: "read", argsText: '{"path":"x"}', resultText: "not found", resultOk: false },
        ],
      },
    ])
  })

  it("leaves out injected and non-conversation messages, and keeps an assistant error as an error row", () => {
    // given
    const messages = [
      { id: "msg_s1", type: "synthetic", text: "<system-reminder>todo</system-reminder>", time: { created: 1 } },
      { id: "msg_k1", type: "skill", name: "ulw", text: "skill body", time: { created: 2 } },
      { id: "msg_c1", type: "compaction", status: "completed", reason: "auto", summary: "s", time: { created: 3 } },
      { id: "msg_i1", type: "idle", outcome: "succeeded", time: { created: 4 } },
      { id: "msg_a2", type: "assistant", content: [], error: { _tag: "Provider.Error", message: "rate limited" }, time: { created: 5 } },
    ]

    // when
    const projections = transcriptProjections(messages)

    // then
    expect(projections).toEqual([
      { kind: "assistant", messageId: "msg_a2", textBlocks: [], reasoningBlocks: [], toolCalls: [] },
      { kind: "error", messageId: "msg_a2", text: "rate limited" },
    ])
  })
})
