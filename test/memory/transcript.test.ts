import { describe, expect, it } from "bun:test"
import { transcriptEntries } from "../../src/memory/transcript.ts"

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

describe("transcriptEntries", () => {
  it("maps user and assistant messages the way senpi journals its branch", () => {
    // when
    const entries = transcriptEntries([user, assistant])

    // then
    expect(entries).toEqual([
      { kind: "user", text: "Never push to main.", captured_at: "2026-12-14T01:05:46.664Z", source_line_id: "msg_u1:user", source_message_id: "msg_u1" },
      { kind: "assistant", text: "Understood, I will use a branch.", captured_at: "2026-12-14T01:05:46.681Z", source_line_id: "msg_a1:assistant", source_message_id: "msg_a1" },
      { kind: "reasoning", text: "Check the branch.", captured_at: "2026-12-14T01:05:46.681Z", source_line_id: "msg_a1:reasoning:0", source_message_id: "msg_a1" },
      {
        kind: "tool_call", name: "bash", argsText: '{"command":"git status"}', resultText: "On branch dev", resultOk: true,
        captured_at: "2026-12-14T01:05:46.681Z", source_line_id: "msg_a1:tool:call_1", source_message_id: "msg_a1",
      },
      {
        kind: "tool_call", name: "read", argsText: '{"path":"x"}', resultText: "not found", resultOk: false,
        captured_at: "2026-12-14T01:05:46.681Z", source_line_id: "msg_a1:tool:call_2", source_message_id: "msg_a1",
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
    const entries = transcriptEntries(messages)

    // then
    expect(entries.map((entry) => [entry.kind, entry.source_line_id])).toEqual([["error", "msg_a2:error"]])
  })
})
