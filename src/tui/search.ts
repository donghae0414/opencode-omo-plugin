/** `/search` 결과 한 줄의 조각이다. `match`는 omo가 `**`로 감싼 일치 부분이고, 그 표시는 `text`에 그대로 있다. */
export type SearchSpan = { readonly text: string; readonly match: boolean }

/**
 * 패널이 그리는 결과의 한 줄이다. `lead`는 줄 앞의 공백과 목록 번호(`12. `)이다. 패널은 `lead`를 따로 그린다. 그러면
 * 줄바꿈한 텍스트가 번호와 들여쓰기의 뒤에 맞는다.
 */
export type SearchRow = { readonly lead: string; readonly spans: readonly SearchSpan[] }

/**
 * 패널을 그리는 host 테마 토큰이다. dialog 표면의 값을 쓴다. 일치 부분의 배경은 host의 찾기 화면이 일치 부분에 쓰는 토큰이다.
 */
export type SearchTheme<Color> = {
  readonly text: { readonly base: Color; readonly muted: Color }
  readonly background: { readonly base: Color }
  readonly scrollbar: { readonly base: Color }
  readonly find: { readonly background: { readonly match: Color } }
}

const LEAD = /^\s*(?:\d+\.\s+)?/
// omo는 일치한 글자를 바로 감싼다. 그래서 여는 `**` 뒤와 닫는 `**` 앞에는 공백이 없다. 대화에 있는 `2 ** 8` 같은 `**`는 짝이 되지 않는다.
const EMPHASIS = /\*\*(?=\S).+?(?<=\S)\*\*/g

/**
 * `/search` 결과 텍스트를 패널의 줄로 나눈다. 글자를 더하지 않고 빼지 않는다. 모든 줄의 `lead`와 `spans`를 이으면 원래 텍스트이다.
 * 일치 표시 `**`도 남긴다. omo의 표시는 겹칠 수 있고 대화에도 `**`가 있다. 그래서 표시를 지우면 대화의 글자도 지울 수 있다.
 */
export function searchRows(message: string): readonly SearchRow[] {
  return message.split("\n").map((line) => {
    const text = line.replace(LEAD, "")
    const spans: SearchSpan[] = []
    let end = 0
    for (const found of text.matchAll(EMPHASIS)) {
      if (found.index > end) spans.push({ text: text.slice(end, found.index), match: false })
      spans.push({ text: found[0], match: true })
      end = found.index + found[0].length
    }
    if (end < text.length) spans.push({ text: text.slice(end), match: false })
    return { lead: line.slice(0, line.length - text.length), spans }
  })
}
