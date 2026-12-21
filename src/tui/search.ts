/**
 * 패널이 그리는 결과의 한 줄이다. `lead`는 줄 앞의 공백과 목록 번호(`12. `)이다. 패널은 `lead`를 따로 그린다. 그러면
 * 줄바꿈한 텍스트가 번호와 들여쓰기의 뒤에 맞는다. `text`는 그 뒤의 원문이다.
 */
export type SearchRow = { readonly lead: string; readonly text: string }

/**
 * 패널을 그리는 host 테마 토큰이다. dialog 표면의 값을 쓴다. `faint`, `feedback`, `action`은 task 카드의 줄 색이다
 * (`src/tui/tasks.tsx`).
 */
export type SearchTheme<Color> = {
  readonly text: {
    readonly base: Color
    readonly muted: Color
    readonly faint: Color
    readonly feedback: { readonly error: { readonly base: Color } }
    readonly action: { readonly primary: { readonly selected: Color } }
  }
  readonly background: { readonly base: Color }
  readonly scrollbar: { readonly base: Color }
}

const LEAD = /^\s*(?:\d+\.\s+)?/

/**
 * `/search` 결과 텍스트를 패널의 줄로 나눈다. 글자를 더하지 않고 빼지 않는다. 모든 줄의 `lead`와 `text`를 이으면 원래 텍스트이다.
 * omo는 일치 부분을 `**`로 감싼 텍스트만 보낸다(omo `commands/search.ts:28-34`). 대화에도 `**`가 있으므로 텍스트만으로는 일치 표시와
 * 원래 별표를 구분할 수 없다. 그래서 패널은 일치 부분을 따로 칠하지 않고 원문을 그대로 그린다.
 */
export function searchRows(message: string): readonly SearchRow[] {
  return message.split("\n").map((line) => {
    const text = line.replace(LEAD, "")
    return { lead: line.slice(0, line.length - text.length), text }
  })
}
