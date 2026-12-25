// 이 플러그인이 내부 작업을 위해 만드는 세션의 표시이다(오너 결정, facts 추출 세션).
// opencode는 parentID가 있는 자식 세션이 끝날 때마다 부모 세션에 `<background-result kind="subagent">` 메시지를 넣고 부모를 깨운다.
// 끌 방법은 없다(opencode `packages/protocol/src/groups/session.ts:202`, `packages/core/src/session/subagent-completion.ts:66-95`).
// 그래서 내부 작업 세션은 parentID 없이 만들고 세션 metadata에 이 표시를 둔다. opencode는 metadata를 해석하지 않고 세션과 함께 저장한다.
// 사용자의 최상위 세션에만 하는 처리는 이 표시가 있는 세션을 자식 세션처럼 건너뛴다.
const INTERNAL_SESSION_KEY = "opencode-omo-plugin.internal"

type SessionMarks = { readonly parentID?: string | null | undefined; readonly metadata?: Readonly<Record<string, unknown>> | undefined }

/** `session.create`의 `metadata`이다. 값은 그 세션을 만든 작업의 이름이다. */
export function internalSessionMetadata(purpose: string): Record<string, string> {
  return { [INTERNAL_SESSION_KEY]: purpose }
}

/** `purpose`를 주면 그 작업이 만든 내부 작업 세션인지만 본다. */
export function isInternalSession(session: SessionMarks, purpose?: string): boolean {
  const mark = session.metadata?.[INTERNAL_SESSION_KEY]
  return purpose === undefined ? mark !== undefined : mark === purpose
}

/** 사용자가 직접 쓰는 최상위 세션이다. 자식 세션과 이 플러그인의 내부 작업 세션은 아니다. */
export function isUserTopLevelSession(session: SessionMarks): boolean {
  return (session.parentID ?? undefined) === undefined && !isInternalSession(session)
}
