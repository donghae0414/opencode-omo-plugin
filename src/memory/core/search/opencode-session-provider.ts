// omo 원본 memory-core `search/senpi-session-provider.ts`(oh-my-openagent 2253abb938)와 같은 일을 opencode 세션에 한다(오너 결정 B4-Q2).
// senpi는 세션 JSONL 파일을 읽는다. opencode 세션은 DB에 있고 플러그인은 공개 API로만 읽는다.
// - 세션 목록은 필터 없는 `session.list`의 모든 페이지이다. 필터가 없으면 모든 디렉터리의 모든 세션이다(opencode
//   `core/src/session/session.ts:440-465`, `store.ts:160-200`). 페이지는 빈 페이지에서 끝난다(데이터가 있으면 `cursor.next`가 늘 있음).
// - 대화는 세션마다 `session.context`이다. 이것은 마지막 압축 뒤의 메시지이다(`store.ts:209`). 압축 앞의 메시지는 읽지 못한다.
// - 메시지: `user`는 user 문서이다. `assistant`의 text·reasoning·tool 조각은 senpi의 text·thinking·toolCall 블록과 같고, 끝난 도구
//   결과는 senpi `toolResult` 메시지처럼 따로 문서이다. synthetic·system·skill(플러그인과 하네스가 넣은 메시지)과 compaction·shell은
//   senpi가 custom·compaction 항목을 건너뛰는 것처럼 뺀다.
// - 보관한 세션은 senpi `.archived` 파일처럼 hidden이다. 이 플러그인의 내부 작업 세션(facts 추출, `/people --ask`, kibitzer)은 대화가 아니므로
//   hidden이 아니라 아예 싣지 않는다. `/search --include-hidden`도 내부 세션과 감사 기록을 돌려주면 안 된다(오너 결정 Q10). 내부 세션 제외는
//   사용자 hidden 필터와 따로이며 그보다 먼저 한다.
// - TranscriptProvider는 동기 인터페이스이다. 그래서 `load`가 모든 대화를 한 번 읽어 스냅숏을 만든다. 세션을 바꾸지 않는다.
// - senpi는 파일을 하나씩 읽는다(`listConversations`). 여기서는 `session.context`를 한 번에 8개까지 같이 부른다(오너 결정).
//   호출마다 서버 왕복을 기다리기 때문이다. 결과는 목록 순서대로 모은다. 그래서 대화 순서와 결과는 하나씩 읽을 때와 같다.
//   senpi처럼 원래 결과는 읽은 worker 안에서 바로 문서로 바꾸고 문서만 둔다. 그래서 원래 결과는 한 번에 8개까지만 메모리에 있다.
import type { Plugin } from "@opencode/plugin"
import { isInternalSession } from "../../../internal-session.ts"
import type { TranscriptConversation, TranscriptProvider } from "./engine"
import type { SearchDocument } from "./query"

export type OpencodeSessionReader = Pick<Plugin.Context["session"], "list" | "context">

type Session = Awaited<ReturnType<OpencodeSessionReader["list"]>>["data"][number]

/** 같이 부르는 `session.context` 호출의 최대 수이다. */
const CONTEXT_CONCURRENCY = 8

export class OpencodeSessionProvider implements TranscriptProvider {
  private constructor(private readonly conversations: readonly TranscriptConversation[]) {}

  static async load(reader: OpencodeSessionReader): Promise<OpencodeSessionProvider> {
    const sessions: Session[] = []
    let cursor: string | undefined
    do {
      const page = await reader.list(cursor === undefined ? {} : { cursor })
      // 내부 작업 세션은 목록에서 먼저 뺀다. 그 대화는 읽지 않는다(읽기 슬롯을 쓰지 않음).
      sessions.push(...page.data.filter((session) => !isInternalSession(session)))
      cursor = page.data.length === 0 ? undefined : (page.cursor.next ?? undefined)
    } while (cursor !== undefined)
    const documentsBySession: (SearchDocument[] | undefined)[] = new Array(sessions.length)
    let next = 0
    const worker = async () => {
      while (next < sessions.length) {
        const index = next++
        const id = sessions[index]!.id
        // senpi는 읽지 못한 파일을 건너뛴다. 목록을 읽은 뒤 지워진 세션도 같이 건너뛴다.
        const messages = await reader.context({ sessionID: id }).catch(() => undefined)
        documentsBySession[index] = messages === undefined ? undefined : toDocuments(messages, id)
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONTEXT_CONCURRENCY, sessions.length) }, worker))
    const conversations: TranscriptConversation[] = []
    for (const [index, session] of sessions.entries()) {
      const documents = documentsBySession[index]
      if (documents === undefined || documents.length === 0) continue
      const hidden = session.time.archived !== undefined
      conversations.push({ id: session.id, messages: documents, ...(hidden ? { hidden } : {}) })
    }
    return new OpencodeSessionProvider(conversations)
  }

  listConversations(): TranscriptConversation[] {
    return [...this.conversations]
  }
}

function toDocuments(messages: readonly unknown[], conversationId: string): SearchDocument[] {
  const seen = new Set<string>()
  const documents: SearchDocument[] = []
  for (const message of messages) {
    if (!isRecord(message) || typeof message.id !== "string") continue
    for (const document of messageDocuments(message, message.id, conversationId)) {
      if (seen.has(document.id)) continue
      seen.add(document.id)
      documents.push(document)
    }
  }
  return documents
}

function messageDocuments(message: Readonly<Record<string, unknown>>, id: string, conversationId: string): SearchDocument[] {
  const date = dateOf(message.time)
  const base = { id, conversationId, ...(date === undefined ? {} : { date }) }
  if (message.type === "user") return [{ ...base, messageType: "user", content: typeof message.text === "string" ? message.text : "" }]
  if (message.type !== "assistant") return []
  const parts = Array.isArray(message.content) ? message.content.filter(isRecord) : []
  const texts = parts.flatMap((part) => (part.type === "text" && typeof part.text === "string" && part.text.length > 0 ? [part.text] : []))
  const thoughts = parts.flatMap((part) => (part.type === "reasoning" && typeof part.text === "string" && part.text.length > 0 ? [part.text] : []))
  const tools = parts.filter((part) => part.type === "tool")
  const toolCalls = tools.map((part) => {
    const state = isRecord(part.state) ? part.state : {}
    const args = state.input === undefined ? undefined : stringify(state.input)
    return { ...(typeof part.name === "string" && part.name.length > 0 ? { name: part.name } : {}), ...(args ? { arguments: args } : {}) }
  })
  const assistant: SearchDocument = {
    ...base,
    messageType: "assistant",
    content: texts.join("\n"),
    ...(thoughts.length > 0 ? { reasoning: thoughts.join("\n") } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  }
  return [assistant, ...tools.flatMap((part) => toolResult(part, base))]
}

/** senpi `toolResult` 메시지처럼 끝난 도구 호출의 결과 문서이다. id는 메시지 id와 호출 id이다. */
function toolResult(
  part: Readonly<Record<string, unknown>>,
  base: { readonly id: string; readonly conversationId: string; readonly date?: string },
): SearchDocument[] {
  const state = isRecord(part.state) ? part.state : {}
  if ((state.status !== "completed" && state.status !== "error") || typeof part.id !== "string") return []
  const text = Array.isArray(state.content) ? textOf(state.content) : ""
  const output = text.length > 0 ? text : state.status === "error" ? errorText(state.error) : ""
  return [{
    ...base,
    id: `${base.id}:${part.id}`,
    messageType: "toolResult",
    ...(output.length > 0 ? { toolReturn: output } : {}),
    ...(typeof part.name === "string" && part.name.length > 0 ? { toolCalls: [{ name: part.name }] } : {}),
  }]
}

function textOf(content: readonly unknown[]): string {
  return content.flatMap((block) => (isRecord(block) && block.type === "text" && typeof block.text === "string" && block.text.length > 0 ? [block.text] : [])).join("\n")
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error
  if (isRecord(error) && typeof error.message === "string") return error.message
  return stringify(error) ?? ""
}

/** opencode 메시지의 `time.created`(밀리초)를 senpi 항목의 `timestamp`처럼 ISO 문자열로 바꾼다. */
function dateOf(time: unknown): string | undefined {
  if (!isRecord(time)) return undefined
  const created = time.created
  if (typeof created === "number" && Number.isFinite(created)) return new Date(created).toISOString()
  return typeof created === "string" ? created : undefined
}

function stringify(value: unknown): string | undefined {
  if (typeof value === "string") return value
  try {
    return JSON.stringify(value) ?? undefined
  } catch {
    return String(value)
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
