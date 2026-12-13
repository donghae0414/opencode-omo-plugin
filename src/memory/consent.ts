// senpi omo-senpi `components/memory/consent-exchange.ts`와 `recall-session-read.ts`(`textOf`)(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: senpi 세션 가지(branch)의 항목 대신 opencode `session.context`의 항목(`user`, `assistant`)을 읽는다. 다른 항목
// (압축, idle 등)은 senpi가 메시지가 아닌 항목을 건너뛰는 것처럼 건너뛴다. 이 도구를 부르는 assistant 메시지는 호출 id 또는 메시지 id로
// 찾는다. Code Mode 안의 호출은 메시지에 `execute` 호출 id만 남기 때문이다.
import type { ConsentExchange } from "./core/provenance/claim"

type ConversationMessage =
  | { readonly role: "user"; readonly text: string }
  | { readonly role: "assistant"; readonly id: unknown; readonly text: string; readonly toolCallIds: readonly string[] }

/**
 * 메모리 쓰기가 동의로 인용할 수 있는 교환 하나이다. 가장 새 user 메시지이고, 그 바로 앞이 assistant 제안일 때만이다. 이 도구
 * 호출을 하는 assistant 메시지는 무시한다.
 */
export function pendingConsentExchange(
  entries: readonly unknown[],
  call: { readonly toolCallId: string; readonly messageID: string },
): ConsentExchange[] {
  const messages = entries.flatMap(conversationMessage)
  const last = messages.at(-1)
  const current = last?.role === "assistant" && (last.id === call.messageID || last.toolCallIds.includes(call.toolCallId))
  const turn = current ? messages.slice(0, -1) : messages
  const reply = turn.at(-1)
  const proposal = turn.at(-2)
  if (reply?.role !== "user" || proposal?.role !== "assistant" || proposal.text.trim().length === 0) return []
  return [{ proposal: proposal.text, reply: reply.text }]
}

function conversationMessage(entry: unknown): ConversationMessage[] {
  if (!isRecord(entry)) return []
  if (entry.type === "user") return [{ role: "user", text: typeof entry.text === "string" ? entry.text : "" }]
  if (entry.type !== "assistant") return []
  const content = Array.isArray(entry.content) ? entry.content : []
  const toolCallIds = content.flatMap((block) =>
    isRecord(block) && block.type === "tool" && typeof block.id === "string" ? [block.id] : [],
  )
  return [{ role: "assistant", id: entry.id, text: textOf(content), toolCallIds }]
}

function textOf(content: readonly unknown[]): string {
  return content.flatMap((block) => (isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : [])).join("\n")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
