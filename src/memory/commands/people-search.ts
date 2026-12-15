// omo 원본 omo-senpi `components/memory/commands/people-search.ts`(oh-my-openagent 2253abb938)를 이식했다.
// 바꾼 점: senpi 세션 디렉터리 대신 opencode 세션을 읽은 provider(`../core/search/opencode-session-provider.ts`)를 받는다.
// omo는 세션 디렉터리가 없으면 빈 결과이다. 여기는 세션이 없으면 provider가 빈 목록을 준다.
// Transcript evidence for `/people <name> --ask`: the same FTS-lite scan `/search`
// runs, narrowed to the person's name and aliases. Read-only; sessions are never
// mutated and the hits only ever reach the dialectic child as inline evidence.

import { searchTranscripts, type TranscriptProvider } from "../core/search/engine"
import { searchableText } from "../core/search/query"

import type { PalacePeopleNode } from "../palace/people"

const MAX_HITS = 10
const SNIPPET_CHARS = 240

export function collectPersonSearchHits(provider: TranscriptProvider, node: PalacePeopleNode): readonly string[] {
  const needles = [node.displayName, ...node.aliases]
    .map((needle) => needle.trim())
    .filter((needle) => needle.length > 0)
  if (needles.length === 0) return []

  const seen = new Set<string>()
  const hits: string[] = []
  for (const needle of needles) {
    for (const result of searchTranscripts(provider, `"${needle}"`, {})) {
      if (hits.length >= MAX_HITS) return hits
      if (seen.has(result.messageId)) continue
      seen.add(result.messageId)
      hits.push(`${result.createdAt} ${snippetOf(searchableText(result.document))}`)
    }
  }
  return hits
}

function snippetOf(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  return collapsed.length <= SNIPPET_CHARS ? collapsed : `${collapsed.slice(0, SNIPPET_CHARS)}...`
}
