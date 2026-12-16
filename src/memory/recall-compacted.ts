// senpi omo-senpi `components/memory/prompt.ts`의 `countCompactedMessages`(oh-my-openagent 3be31222a0)와 같은 수를 opencode에서 센다.
// omo의 수는 가지의 마지막 압축이 남긴 첫 항목(`firstKeptEntryId`) 앞에 있는 `message` 항목의 수이다. 그 id가 가지에 없으면 압축 항목
// 앞의 수이다. 압축하지 않은 세션은 0이다.
// 바꾼 점(오너 결정 Q8):
// - senpi는 매 턴 가지 전체를 읽어 센다. opencode 공개 API(`session.context`)는 마지막 압축 뒤의 메시지만 준다(`core/src/session/
//   history.ts:224-265`). 그래서 압축마다 압축 전 문맥과 압축 후 문맥의 메시지 ID를 보고 수를 쌓는다.
//   - 압축 전: `compaction` 훅(요약 요청 전, `core/src/session/model-request.ts:645`)에서 `session.context`를 읽어 메모리에 둔다.
//   - 압축 후: `session.compaction.ended` 이벤트(`core/src/session/compaction.ts:973-985`)에서 다시 읽는다. 첫 메시지가 새 압축이고,
//     그 `metadata.keepID`가 그대로 남긴 첫 메시지이다(`compaction.ts:583-585`). 압축 전 문맥에서 그 앞의 대화 메시지가 이번에
//     빠진 수이다. 지난 압축이 그대로 남긴 메시지도 이번 압축으로 빠진다(새 압축은 그 메시지의 글을 다시 만들지 않음,
//     `history.ts:283-306`). `keepID`가 없으면(native 압축, 미리 만든 요약) omo처럼 압축 앞의 모든 대화 메시지를 센다.
//   - 결과는 `ctx.storage`의 `recall-compacted:<sessionID>`에 둔다(AGENTS.md 규칙 2). 압축 전 문맥은 메모리에만 둔다(규칙 3).
//   - `ended` 사건은 구독으로 늦게 올 수 있다. 그래서 주 요청을 준비할 때도 같은 확인(`observe`)을 한다. 기록의 압축 ID가 지금
//     문맥 맨 앞 압축과 같으면 이미 처리한 압축이다. 두 경로는 세션마다 한 줄로 돈다. recall 설정과 상관없이 센다.
// - 수를 확정할 수 없으면 줄을 뺀다(`count`가 undefined). 다음 경우이다.
//   - 이 플러그인이 보지 못한 압축이 있는 세션(플러그인 전의 세션, 압축 전 문맥을 읽기 전에 서버가 멈춘 경우, fork로 압축을 물려받은 세션).
//   - 압축 전 문맥을 너무 늦게 읽어 이미 새 압축이 보이는 경우, 또는 `keepID`가 압축 전 문맥에 없는 경우.
//   - 지금 문맥의 첫 압축이 기록한 압축과 다른 경우(revert 등).
// - senpi `message` 항목에는 user, assistant와 따로 된 toolResult 메시지가 있다. opencode의 도구 결과는 assistant 메시지 안의
//   `tool` 조각이다(`schema/src/session-message.ts` `AssistantTool`). senpi와 같은 수가 되도록 user 메시지는 1, assistant 메시지는
//   1에 결과가 있는 도구 조각(상태 `completed`, `error`) 수를 더해 센다(오너 결정 d47). senpi는 실패한 도구에도 toolResult 항목을 쓴다.
//   `streaming`, `running` 조각은 아직 결과가 없어 세지 않는다.
// - 압축 전 문맥을 읽은 뒤 압축이 끝나기 전에 들어온 메시지는 두 읽기 모두에 보이지 않는다. 그 메시지가 남으면 다음 압축에서 덜 센다.
import type { Plugin } from "@opencode/plugin"

const KEY_PREFIX = "recall-compacted:"

/** `ctx.storage`에 둔 세션 기록이다. `unknown`이면 이 세션의 수를 확정할 수 없다. */
type CompactedRecord =
  | { readonly version: 1; readonly compactionId: string; readonly dropped: number; readonly kept: number }
  | { readonly version: 1; readonly unknown: true; readonly compactionId?: string }

interface ContextView {
  /** 문맥 맨 앞의 끝난 압축이다. 없으면 이 세션은 (보이는 범위에서) 압축하지 않았다. */
  readonly leading: { readonly id: string; readonly keepID: string | undefined } | undefined
  /** 맨 앞 압축 뒤의 user, assistant 메시지 ID와 senpi 항목 수이다. 순서대로이다. */
  readonly conversation: readonly { readonly id: string; readonly entries: number }[]
}

export interface CompactedMessageCount {
  /** opencode `compaction` 훅이다. 압축 전 문맥을 기억한다. */
  compacting(sessionID: string): Promise<void>
  /**
   * `session.compaction.ended` 이벤트와 주 요청 준비에서 부른다. 처음 보는 압축이면 빠진 수를 쌓는다.
   * `fresh`는 이 호출이 이 플러그인이 본 압축을 처음 처리했다는 뜻이다(압축 전 힌트를 지울 때).
   * `count`는 지금 문맥 앞에서 빠진 메시지 수이다. 압축하지 않았으면 0, 확정할 수 없으면 undefined이다.
   */
  observe(sessionID: string): Promise<{ readonly fresh: boolean; readonly count: number | undefined }>
  /** 세션을 지울 때 기록을 지운다. */
  forget(sessionID: string): Promise<void>
}

export function createCompactedMessageCount(deps: {
  readonly storage: Pick<Plugin.Context["storage"], "get" | "set" | "remove">
  readonly session: Pick<Plugin.Context["session"], "context">
}): CompactedMessageCount {
  const before = new Map<string, ContextView>()
  const key = (sessionID: string) => KEY_PREFIX + sessionID
  const read = async (sessionID: string) => viewOf(await deps.session.context({ sessionID: sessionID as never }))
  const write = (sessionID: string, record: CompactedRecord) => deps.storage.set(key(sessionID), record)
  const tails = new Map<string, Promise<unknown>>()
  function serial<T>(sessionID: string, task: () => Promise<T>): Promise<T> {
    const run = (tails.get(sessionID) ?? Promise.resolve()).then(task)
    const tail = run.catch(() => undefined).finally(() => { if (tails.get(sessionID) === tail) tails.delete(sessionID) })
    tails.set(sessionID, tail)
    return run
  }

  return {
    async compacting(sessionID) {
      before.set(sessionID, await read(sessionID))
    },
    observe: (sessionID) => serial(sessionID, async () => {
      const view = await read(sessionID)
      if (view.leading === undefined) return { fresh: false, count: 0 }
      let record = decode(await deps.storage.get(key(sessionID)))
      let fresh = false
      if (record?.compactionId !== view.leading.id) {
        const pre = before.get(sessionID)
        before.delete(sessionID)
        // 압축 전 문맥도 이전 기록도 없으면 이 플러그인이 보지 못한 압축이다(플러그인 전의 세션, fork). 힌트는 지우지 않는다.
        fresh = pre !== undefined || record !== undefined
        record = (pre === undefined ? undefined : advance(pre, view.leading, record)) ?? { version: 1, unknown: true, compactionId: view.leading.id }
        await write(sessionID, record)
      }
      return { fresh, count: "unknown" in record ? undefined : record.dropped }
    }),
    async forget(sessionID) {
      before.delete(sessionID)
      await deps.storage.remove(key(sessionID))
    },
  }
}

/** 압축 전 문맥과 새 압축으로 다음 기록을 만든다. 확정할 수 없으면 undefined이다. */
function advance(
  pre: ContextView,
  compaction: NonNullable<ContextView["leading"]>,
  previous: CompactedRecord | undefined,
): CompactedRecord | undefined {
  // 압축 전 문맥을 새 압축이 끝난 뒤에 읽었다.
  if (pre.leading?.id === compaction.id) return undefined
  const base = baseOf(pre, previous)
  if (base === undefined) return undefined
  const boundary = compaction.keepID === undefined ? pre.conversation.length : pre.conversation.findIndex((message) => message.id === compaction.keepID)
  if (boundary < 0) return undefined
  return {
    version: 1,
    compactionId: compaction.id,
    dropped: base.dropped + base.kept + entriesOf(pre.conversation.slice(0, boundary)),
    kept: entriesOf(pre.conversation.slice(boundary)),
  }
}

/** 압축 전 문맥 앞에서 이미 빠진 수와 지난 압축이 그대로 남긴 메시지이다. */
function baseOf(pre: ContextView, previous: CompactedRecord | undefined) {
  if (pre.leading === undefined) return { dropped: 0, kept: 0 }
  if (previous === undefined || "unknown" in previous || previous.compactionId !== pre.leading.id) return undefined
  return previous
}

function viewOf(messages: unknown): ContextView {
  const list = Array.isArray(messages) ? messages.filter(isRecord) : []
  const first = list[0]
  const leading =
    first?.type === "compaction" && first.status === "completed" && typeof first.id === "string"
      ? { id: first.id, keepID: isRecord(first.metadata) && typeof first.metadata.keepID === "string" ? first.metadata.keepID : undefined }
      : undefined
  const conversation = list.flatMap((message) =>
    (message.type === "user" || message.type === "assistant") && typeof message.id === "string" ? [{ id: message.id, entries: 1 + toolResultsOf(message) }] : [],
  )
  return { leading, conversation }
}

function entriesOf(messages: readonly { readonly entries: number }[]): number {
  return messages.reduce((sum, message) => sum + message.entries, 0)
}

/** senpi가 toolResult 항목을 쓰는, 결과가 있는 도구 조각의 수이다. */
function toolResultsOf(message: Readonly<Record<string, unknown>>): number {
  if (message.type !== "assistant" || !Array.isArray(message.content)) return 0
  return message.content.filter((part) =>
    isRecord(part) && part.type === "tool" && isRecord(part.state) && (part.state.status === "completed" || part.state.status === "error"),
  ).length
}

function decode(value: unknown): CompactedRecord | undefined {
  if (!isRecord(value) || value.version !== 1) return undefined
  if (value.unknown === true) return { version: 1, unknown: true, ...(typeof value.compactionId === "string" ? { compactionId: value.compactionId } : {}) }
  if (typeof value.compactionId !== "string" || typeof value.dropped !== "number" || typeof value.kept !== "number") return undefined
  return { version: 1, compactionId: value.compactionId, dropped: value.dropped, kept: value.kept }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
