// senpi omo-senpi `components/memory/commands/search.ts`(oh-my-openagent 2253abb938)를 옮겼다.
// /search <query> [--include-hidden]: 지난 세션 대화를 훑어 점수순 번호 목록을 보인다. 읽기 전용이고 메모리 identity와 무관하다.
// 인자, 순위, 구절 검색, 강조, 줄 모양, 스니펫 길이는 omo와 같다. 세션에 메모리가 묶이지 않아도 동작한다(omo와 같음).
// 바꾼 점:
// - senpi는 세션 JSONL 폴더를 읽는다. 여기서는 opencode 세션 provider(오너 결정 B4-Q2)를 `deps.transcripts`로 받는다.
//   senpi의 "no senpi sessions directory" 오류는 폴더가 없을 때의 문구이다. opencode에는 폴더가 없으므로 provider를 읽지 못한
//   진짜 오류는 별도 문구로 알리고 서버 로그에도 남긴다.
// - senpi `respond`는 `ctx.ui.notify`이다. 여기서는 `CommandOutput`이다: 결과는 TUI 알림, 오류는 명령 오류이다.
// - 결과 목록의 알림에는 `kind: "search"` 표시가 있다. 50건의 토스트는 201줄이고, 화면을 넘으며, 스크롤할 수 없다.
//   그래서 TUI는 이 표시가 있는 알림을 스크롤 패널로 보인다(오너 결정 Q10). 텍스트는 omo와 같다. 표시를 모르는 클라이언트는
//   전처럼 같은 텍스트의 알림을 받는다. 결과 없음은 한 줄이므로 표시가 없고 토스트이다.
// - `--include-hidden`은 보관한 세션만 더 보인다. 내부 작업 세션(kibitzer 포함)과 감사 기록은 provider가 먼저 빼므로 절대 나오지 않는다(오너 결정 Q10).
import { searchTranscripts, type SearchResult } from "../core/search/engine"
import { parseQuery, searchableText } from "../core/search/query"
import { CommandOutput, parseCommandArgs, type MemoryCommandDeps } from "./shared.ts"

export const SEARCH_DESCRIPTION = "Search past session transcripts and show scored, numbered results."
export const SEARCH_HINT = "<query> [--include-hidden]"

const SNIPPET_BEFORE = 60
const SNIPPET_AFTER = 120

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function highlight(snippet: string, needles: readonly string[]): string {
  let highlighted = snippet
  for (const needle of needles) {
    if (needle.length === 0) continue
    highlighted = highlighted.replace(new RegExp(escapeRegExp(needle), "gi"), (match) => `**${match}**`)
  }
  return highlighted
}

function buildSnippet(result: SearchResult, needles: readonly string[]): string {
  const haystack = searchableText(result.document).replace(/\s+/g, " ").trim()
  const lowered = haystack.toLowerCase()
  let index = -1
  for (const needle of needles) {
    const found = lowered.indexOf(needle.toLowerCase())
    if (found >= 0 && (index === -1 || found < index)) index = found
  }
  const start = Math.max(0, (index === -1 ? 0 : index) - SNIPPET_BEFORE)
  const end = Math.min(haystack.length, (index === -1 ? 0 : index) + SNIPPET_AFTER)
  const core = haystack.slice(start, end)
  const prefix = start > 0 ? "..." : ""
  const suffix = end < haystack.length ? "..." : ""
  return `${prefix}${highlight(core, needles)}${suffix}`
}

export async function runSearch(deps: MemoryCommandDeps, sessionID: string, args: string): Promise<void> {
  const out = new CommandOutput(deps, sessionID, "/search")
  const parsed = parseCommandArgs(args, { booleans: ["include-hidden"] })
  const query = parsed.positionals.join(" ").trim()
  if (query.length === 0) return out.fail("usage: /search <query> [--include-hidden]")

  const transcripts = deps.transcripts
  if (transcripts === undefined) return out.fail("/search could not read opencode sessions: no transcript provider is registered")
  let provider
  try {
    provider = await transcripts.load()
  } catch (error) {
    transcripts.warn(new Error("/search could not read the opencode session list", { cause: error }))
    return out.fail(`/search could not read opencode sessions: ${error instanceof Error ? error.message : String(error)}`)
  }

  const results = searchTranscripts(provider, query, { includeHidden: parsed.flags.get("include-hidden") === true })
  if (results.length === 0) return out.respond(`No matches for "${query}".`)

  const { terms, phrases } = parseQuery(query)
  const needles = [...phrases, ...terms]
  const lines = [`# Search: "${query}" - ${results.length} result${results.length === 1 ? "" : "s"}`, ""]
  results.forEach((result, index) => {
    lines.push(
      `${index + 1}. session ${result.conversationId} · ${result.createdAt} · ${result.document.messageType ?? "unknown"}`,
      `   ${buildSnippet(result, needles)}`,
      `   entry ${result.messageId}`,
      "",
    )
  })
  return out.respond(lines.join("\n").trimEnd(), "info", "search")
}
