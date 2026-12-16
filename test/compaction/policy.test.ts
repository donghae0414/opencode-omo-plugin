import { describe, expect, test } from "bun:test"
import { TOOL_ADMISSION_MARKER_PREFIX, admitResultBlocks } from "../../src/compaction/admission"
import { CLOSED, COOLDOWN_MS, isTripped, recordFailure, recordSuccess } from "../../src/compaction/breaker"
import { findKeepPoint } from "../../src/compaction/cut-point"
import { createContextReductionState, readContextReductionState, reduceContextWithFrontier } from "../../src/compaction/frontier"
import type { HookMessage } from "../../src/compaction/messages"
import { computeEffectiveKeepRecentTokens, computeEffectiveThreshold, isAtHardLimit } from "../../src/compaction/policy"
import { hardLimitEmergencyPrune } from "../../src/compaction/prune"
import { isRetryableErrorMessage, retryTransientCall } from "../../src/compaction/retry"
import { extractTaskIntent, inheritedTaskIntent } from "../../src/compaction/task-intent"

// 훅 메시지 모양은 opencode 2.5.1 `compaction`·`context` 훅에서 본 것이다(1단계 실측 M1): user·assistant는 저장 메시지 `id`가 있고,
// 도구 결과는 `id` 없는 `tool` 메시지의 `tool-result` part이다.
const user = (id: string, text: string) => ({ id, role: "user", content: [{ type: "text", text }] }) as unknown as HookMessage
const assistant = (id: string, text: string) => ({ id, role: "assistant", content: [{ type: "text", text }] }) as unknown as HookMessage
const call = (id: string, callID: string, path: string) =>
  ({ id, role: "assistant", content: [{ type: "tool-call", id: callID, name: "read", input: { path } }] }) as unknown as HookMessage
const result = (callID: string, text: string) =>
  ({ role: "tool", content: [{ type: "tool-result", id: callID, name: "read", result: { type: "text", value: text } }] }) as unknown as HookMessage

describe("compaction policy", () => {
  test("the adaptive threshold follows the window table and moves by the last compaction's yield", () => {
    expect([16_000, 32_000, 64_000, 128_000, 400_000, 1_000_000].map((window) => computeEffectiveThreshold(window))).toEqual([0.45, 0.5, 0.55, 0.6, 0.7, 0.8])
    expect(computeEffectiveThreshold(400_000, { savedTokens: 60, tokensBefore: 100 })).toBeCloseTo(0.65)
    expect(computeEffectiveThreshold(400_000, { savedTokens: 5, tokensBefore: 100 })).toBe(0.7)
    expect(computeEffectiveThreshold(128_000, { savedTokens: 30, tokensBefore: 100 })).toBe(0.6)
  })

  test("the kept tail grows to 5% of a large window and shrinks to fit under the threshold", () => {
    expect(computeEffectiveKeepRecentTokens(20_000, 1_000_000, 0.8)).toBe(50_000)
    expect(computeEffectiveKeepRecentTokens(20_000, 400_000, 0.7)).toBe(20_000)
    expect(computeEffectiveKeepRecentTokens(20_000, 32_000, 0.5)).toBe(14_400)
    expect(isAtHardLimit(380_000, 400_000, 16_384, 4_000)).toBe(true)
    expect(isAtHardLimit(300_000, 400_000, 16_384, 4_000)).toBe(false)
  })

  test("the cut walks back to the keep budget, never starts at a tool result, and splits the last turn only for automatic compaction", () => {
    const big = "x".repeat(40_000)
    const messages = [user("u1", "first"), call("a1", "c1", "/big"), result("c1", big), assistant("a2", "DONE"), user("u2", "second"), assistant("a3", "OK")]
    expect(findKeepPoint(messages, 5_000, false)).toEqual({ index: 3, keepID: "a2", splitTurn: true, turnStart: 0 })
    const longAsk = messages.map((message) => (message.id === "u2" ? user("u2", "word ".repeat(2_000)) : message))
    expect(findKeepPoint(longAsk, 1_000, false)).toEqual({ index: 4, keepID: "u2", splitTurn: false, turnStart: 4 })
    expect(findKeepPoint(messages, 100_000, true)).toEqual({ index: 5, keepID: "a3", splitTurn: true, turnStart: 4 })
    expect(findKeepPoint(messages, 100_000, false)).toBeUndefined()
    const checkpointed = [user("cp", "<conversation-checkpoint>\n<summary>\nS\n</summary>"), assistant("a1", "OK")]
    expect(findKeepPoint(checkpointed, 100_000, true)).toBeUndefined()
  })

  test("task-intent is cut out of the response, capped at 4096 bytes, and inherited from the checkpoint metadata", () => {
    expect(extractTaskIntent("<task-intent>A</task-intent>\n<summary>\nS1\n</summary><summary>S2</summary>")).toEqual({ taskIntent: "A", summaryText: "S1\nS2" })
    expect(Buffer.byteLength(extractTaskIntent(`<task-intent>${"가".repeat(3000)}</task-intent>x`).taskIntent!)).toBeLessThanOrEqual(4096)
    expect(inheritedTaskIntent({ keepID: "m", taskIntent: "  ORIGINAL  " })).toBe("ORIGINAL")
    expect(inheritedTaskIntent({ keepID: "m" })).toBeUndefined()
  })

  test("only transient provider errors retry, three times at most", async () => {
    expect(isRetryableErrorMessage("503 Service Unavailable")).toBe(true)
    expect(isRetryableErrorMessage("Rate limit reached, please try again")).toBe(true)
    expect(isRetryableErrorMessage("429 insufficient_quota: billing")).toBe(false)
    expect(isRetryableErrorMessage("Invalid request: tools.0.function.parameters must be an object")).toBe(false)
    let calls = 0
    const delays: number[] = []
    const failing = retryTransientCall(async () => {
      calls++
      throw new Error("503 Service Unavailable")
    }, () => true, async (ms) => void delays.push(ms), () => 0.5)
    await expect(failing).rejects.toThrow("503")
    expect(calls).toBe(4)
    expect(delays).toEqual([1_000, 2_000, 4_000])
  })

  test("the breaker trips on the third failure and cools down after 60 seconds", () => {
    const tripped = [1, 2, 3].reduce((state, at) => recordFailure(state, at), CLOSED)
    expect(isTripped(recordFailure(recordFailure(CLOSED, 0), 1), 2)).toBe(false)
    expect(isTripped(tripped, 4)).toBe(true)
    expect(isTripped(tripped, 3 + COOLDOWN_MS)).toBe(false)
    expect(isTripped(recordSuccess(), 4)).toBe(false)
  })

  test("admission projects an oversized text block to a head and tail within 5% of the window and keeps small blocks", () => {
    const text = `${"head ".repeat(20_000)}${"tail ".repeat(20_000)}`
    const admitted = admitResultBlocks([{ type: "text", text }], 200_000)!
    const kept = (admitted[0] as { text: string }).text
    expect(kept).toContain(TOOL_ADMISSION_MARKER_PREFIX)
    expect(kept.startsWith("head ")).toBe(true)
    expect(kept.endsWith("tail ")).toBe(true)
    expect(Math.ceil(kept.length / 4)).toBeLessThanOrEqual(10_000)
    expect(admitResultBlocks([{ type: "text", text: "small" }], 200_000)).toBeUndefined()
  })

  test("the reduced prefix stays byte-identical on the next request and clears old tool results", () => {
    const read = (n: number) => [call(`a${n}`, `c${n}`, `/f${n}`), result(`c${n}`, "r".repeat(40_000)), assistant(`d${n}`, "DONE"), user(`u${n + 1}`, `turn ${n + 1}`)]
    const history = [user("u0", "start"), ...[0, 1, 2, 3, 4].flatMap(read)]
    const state = createContextReductionState()
    const input = (messages: HookMessage[]) => ({ unreducedMessages: messages, contextWindow: 100_000, ceilingTokens: 70_000, overheadTokens: 1_000, force: false })
    const first = reduceContextWithFrontier(history, state, input(history))
    expect(state.engaged).toBe(true)
    expect(JSON.stringify(first)).toContain("[tool result cleared]")
    const next = [...history, assistant("x", "OK"), user("y", "more")]
    const second = reduceContextWithFrontier(next, state, input(next))
    expect(JSON.stringify(second.slice(0, state.cutIndex))).toBe(JSON.stringify(first.slice(0, state.cutIndex)))
    expect(readContextReductionState(JSON.parse(JSON.stringify(state)))).toEqual(state)
  })

  test("the emergency prune engages at 95% of the window, truncates results, and releases below 85%", () => {
    const latch = { engaged: false }
    const messages = [user("u0", "start"), call("a0", "c0", "/f"), result("c0", "z".repeat(40_000)), user("u1", "next")]
    const pruned = hardLimitEmergencyPrune(messages, 10_000, latch)
    expect(latch.engaged).toBe(true)
    expect(JSON.stringify(pruned.messages)).toContain("<truncated:40000 bytes original")
    hardLimitEmergencyPrune([user("u0", "small")], 10_000, latch)
    expect(latch.engaged).toBe(false)
  })
})
