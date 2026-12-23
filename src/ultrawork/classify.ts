// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent packages/omo-senpi/src/components/skill-pointers/strip-quoted-regions.ts,
// packages/omo-senpi/src/components/ultrawork/classify-input.ts (커밋 3979885dd1, 가리기 규칙은 커밋 e702578의 #9746까지).
// 수정: 키워드 판정과 지시문 블록 판정만 가져왔다. `/skill:` 경로와 입력 출처(extension, agent) 판정은 뺐다.
// 스킬 포인터(`src/skill-pointers/`)가 omo처럼 같은 가리기와 식별자 경계를 쓴다. 그래서 그 부분을 내보낸다.
// opencode에서는 prompt 훅이 사용자 프롬프트에서만 실행되고, 자식 세션은 hooks.ts가 따로 거른다. 주석을 한국어로 옮겼다.

const INJECTED_BLOCK = /<(omo-[a-z0-9-]+-(?:pointer|mode)|ultrawork-mode|omo-ultrawork-reminder)>[\s\S]*?<\/\1>/gi
const INLINE_CODE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g
// 다른 세션이 전달한 메시지는 보낸 사람 머리말로 시작한다. 머리말은 `[REPORT]`, `[a -> b]` 같은 대괄호 태그이거나
// `Name (id), recipient:` / `Name (id) to recipient:`이다. 그 메시지의 모든 텍스트는 다른 사람의 텍스트이다. 그래서 요청이 아니다.
const RELAY_HEADER =
  /^\s*(?:\[(?:[A-Z][A-Z0-9_-]{2,}|[\w.:@#-]+(?: via [\w.:@#-]+)* -> [\w.:@#-]+[^\]\n]{0,160})\]|[A-Z][\w.-]{0,30} \([^()\s]{1,40}\)(?:, | to )[\w.-]{1,40}:)/
const BLOCK_QUOTE_LINE = /^ {0,3}>[^\n]*/gm
const DOUBLE_QUOTED = /"[^"\n]*"|\u201C[^\u201D\n]*\u201D/g
// 작은따옴표 구간은 단어가 아닌 문자 뒤에서 열리고 단어가 아닌 문자 앞에서 닫힌다. 그래서 "don't", "it's"의
// 아포스트로피는 쌍이 되지 않는다. 따옴표 안의 테스트 이름이나 파일 이름('omo-senpi ultrawork ...')은 언급이다.
const SINGLE_QUOTED = /(?<![\w'])'[^'\n]{1,200}'(?![\w])|\u2018[^\u2019\n]{1,200}\u2019/g
const URL_SPAN = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi
// 금지하려고만 이름을 말한 스킬("Do not load mass-ulw or ulw-research")은 요청이 아니다. 부정된 동사의 목적어를
// 다음 문장 끝이나 절 끝까지 가린다. 쉼표는 절을 끝내지 않는다. 그래서 쉼표로 나눈 금지 목록은 계속 가린다.
// `but`, `then`, `instead`, `however`, 대시는 절을 끝낸다. 그 뒤의 텍스트가 요청이기 때문이다("Do not use tmux, but ulw the fix").
const NEGATED_INVOCATION =
  /\b(?:do\s+not|don['\u2019]t|dont|never)\s+(?:load|use|run|invoke|start|trigger|arm|enable)\b[^.;:!?\n]*?(?=[.;:!?\n]|\s(?:but|then|instead|however)\b|\s[\u2014\u2013-]\s|$)/gi

// "do not use" 동사 없이 모드를 금지하는 조언("avoid ulw", "no ultrawork", "skip ulw-loop", "don't ulw this",
// "not an ulw task", "instead of ulw", 붙여 넣은 규칙 목록)도 요청이 아니다. 금지가 가리키는 키워드 목록만 가린다: "ulw or mass-ulw", "ulw, ulw-loop and ultrawork".
// 이런 목록에 속하지 않는 쉼표는 목록을 끝낸다. 그래서 "No ulw-loop, just ulw this"와 "avoid regressions, ulw the fix"는 무장한다.
const PROHIBITED_ITEM = String.raw`(?:mass[-\s]?)?(?:ultrawork|ulw)(?:[-_](?:loop|plan|research|execute|mass))?\b`
const PROHIBITED_KEYWORD = new RegExp(
  String.raw`\b(?:avoid(?:ing)?|skip(?:ping)?|without|instead\s+of|no|not|never|do\s+not|don['\u2019]t|dont)\s+(?:(?:using|use\s+of|the|an?)\s+)?` +
    String.raw`${PROHIBITED_ITEM}(?:(?:\s*,\s*${PROHIBITED_ITEM})*\s*,?\s*(?:or|and|nor|\/)\s*${PROHIBITED_ITEM})?`,
  "gi",
)

// 앞의 식별자 조각에 붙은 키워드(`mass-ulw`, `senpi-ulw-loop`, `.omo/ulw/`, `v1.ulw`)는 다른 것의 이름이다.
// 경로를 시작하는 키워드(`ulw-execute/ledger.jsonl`)도 같다.
export const NOT_AFTER_IDENTIFIER = String.raw`(?<![A-Za-z0-9][-_.]|[/\\])`
export const NOT_BEFORE_PATH = String.raw`(?![-_.]?[A-Za-z0-9]*[/\\])`
// 키워드는 자기 단어에서 끝나야 한다. 더 긴 식별자나 파일 이름(`ulw-plan-refactor`, `ulw-plan.md`)으로 이어지면 안 된다.
// 뒤에 붙는 스킬 단어도 거기서 끝나면 올 수 있다(`mass ulw-loop`, `ulw-mass`). 그래서 `mass-ulw-loop-runner`는 식별자이다.
const SEGMENT_END = String.raw`(?![-_.]?[A-Za-z0-9])`
export const NOT_INTO_IDENTIFIER = String.raw`(?![-_](?!(?:loop|plan|research|execute|mass)${SEGMENT_END})[A-Za-z0-9]|\.[A-Za-z0-9])`

// 키워드는 독립된 단어일 때만 무장한다. "ulw", "ulw loop", 앞에 오는 "ulw-loop", "ulw-plan."은 무장한다.
// "ulwfoo", "ulw_helper", "mass-ulw-refactor", "ulw-plan.md", ".omo/ulw/"는 무장하지 않는다. 이 패턴을 실행하기 전에
// 따옴표, 주입된 블록, 전달된 메시지, 부정된 구간을 가린다.
const ULTRAWORK_CURRENT_PROMPT_PATTERN = new RegExp(
  String.raw`${NOT_AFTER_IDENTIFIER}\b(?:ultrawork|ulw)\b${NOT_INTO_IDENTIFIER}${NOT_BEFORE_PATH}`,
  "i",
)
const ULTRAWORK_MODE_OPEN_TAG = "<ultrawork-mode>"
const ULTRAWORK_MODE_CLOSE_TAG = "</ultrawork-mode>"

// 줄바꿈 외의 문자를 가려서 위치를 유지한다. 그래서 가린 텍스트를 가로질러 키워드가 만들어지지 않는다
// (예: "ulw `not a request` loop").
function mask(region: string): string {
  return region.replace(/[^\r\n]/g, "\0")
}

function stripQuotedSpans(text: string): string {
  if (RELAY_HEADER.test(text)) return mask(text)
  let visible = text.replace(INJECTED_BLOCK, mask)
  const fenceStart = /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/gm
  while (true) {
    const opening = fenceStart.exec(visible)
    if (opening === null) break
    const fence = opening[1]!
    const fenceEnd = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*\\r?$`, "gm")
    fenceEnd.lastIndex = fenceStart.lastIndex
    const closing = fenceEnd.exec(visible)
    const end = closing === null ? visible.length : fenceEnd.lastIndex
    visible = visible.slice(0, opening.index) + mask(visible.slice(opening.index, end)) + visible.slice(end)
    fenceStart.lastIndex = end
  }
  return visible
    .replace(INLINE_CODE, mask)
    .replace(BLOCK_QUOTE_LINE, mask)
    .replace(DOUBLE_QUOTED, mask)
    .replace(SINGLE_QUOTED, mask)
    .replace(URL_SPAN, mask)
}

export function stripQuotedRegions(text: string): string {
  return stripQuotedSpans(text).replace(NEGATED_INVOCATION, mask).replace(PROHIBITED_KEYWORD, mask)
}

export function isUltraworkInput(text: string): boolean {
  return ULTRAWORK_CURRENT_PROMPT_PATTERN.test(stripQuotedRegions(text))
}

/**
 * 붙여 넣은 기록(또는 앞의 주입)에는 이미 지시문 블록이 있다. senpi는 태그 쌍을 요구한다. 질문에서 "<ultrawork-mode>"를
 * 언급만 했다고 정당한 키워드를 조용히 끄면 안 된다.
 */
export function carriesDirective(text: string): boolean {
  return text.includes(ULTRAWORK_MODE_OPEN_TAG) && text.includes(ULTRAWORK_MODE_CLOSE_TAG)
}
