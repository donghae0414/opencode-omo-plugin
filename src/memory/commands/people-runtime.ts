// omo 원본 omo-senpi `components/memory/commands/people-runtime.ts`(oh-my-openagent 2253abb938)를 이식했다.
// 바꾼 점:
// - 결과는 다른 memory 명령처럼 `CommandOutput`이다. info는 TUI 알림, error는 명령 오류이다(omo `respond`의 error 수준).
// - `--ask`의 runner와 대화 provider는 명령 포트(`deps.people`, `deps.transcripts`)로 받는다(omo: `deps.peopleAsk`, `deps.sessionsDir`).
// - 대화 목록(`session.list`)을 읽지 못하면 오류를 로그에 남기고 검색 근거 없이 답한다. omo는 세션 디렉터리가 없거나
//   읽지 못하면 검색 근거만 빈 목록이 된다(`people-search.ts:22`, provider의 `try/catch`).
// - 설정은 플러그인의 `MemorySettings`이다. omo처럼 `memory.people`(agent 덮어쓰기가 아닌 값)을 읽는다.
// /people [<name>] [--all] [--ask "<question>"]: roster, relationship graph, and
// dialectic-lite queries over the people records.
//
// The graph is DERIVED on every read from the `RELATIONSHIP: <predicate>: <target>`
// lines of `system/human.md` and `people/*/card.md`; it is never stored. Derivation
// is delegated to the palace collector so the panel and this command share one parser.
// Output is read-only and is pushed through the notify seam, never into model context.

import { readFile } from "../core/fs/resilient"
import { join } from "node:path"

import type { ObservationGroup, PeopleLimits } from "../core/people"

import { collectPeople, type PalacePeople, type PalacePeopleNode } from "../palace/people"
import { parsePeopleCardLines, parsePeopleObservations, renderPersonCard, renderRoster } from "./people-render"
import { ABSTENTION_LINE, hasNoEvidence, type PeopleAskEvidence } from "./people-ask"
import { resolvePersonQuery } from "./people-query"
import { collectPersonSearchHits } from "./people-search"
import { CommandOutput, openRepo, parseCommandArgs, requireIdentity, type MemoryCommandDeps, type MemoryCommandIdentity } from "./shared.ts"

/** Fixed render budget per observation level; deliberately NOT a config knob. */
export const OBSERVATIONS_PER_LEVEL = 20

export { resolvePersonQuery, type PersonQueryResolution } from "./people-query"

/** Derives the roster and the adjacency graph from the person cards in the repository. */
export async function derivePeopleGraph(identity: MemoryCommandIdentity, limits: PeopleLimits): Promise<PalacePeople> {
  const repo = openRepo(identity)
  const head = await repo.head()
  const people = await collectPeople(repo, head, { enabled: true, limits })
  return people ?? { nodes: [], edges: [], diagnostics: [] }
}

/** Newest-first per level, capped at OBSERVATIONS_PER_LEVEL unless `all` is set. */
export async function selectObservations(
  identity: MemoryCommandIdentity,
  slug: string,
  limits: PeopleLimits,
  options: { readonly all: boolean },
): Promise<readonly ObservationGroup[]> {
  const raw = await readPersonFile(identity, `people/${slug}/observations.md`)
  if (raw === undefined) return []
  const groups = parsePeopleObservations(raw, limits)
  return groups.map((group) => {
    const sorted = [...group.entries].sort(byDateDescending)
    return { section: group.section, entries: options.all ? sorted : sorted.slice(0, OBSERVATIONS_PER_LEVEL) }
  })
}

export async function runPeopleCommand(deps: MemoryCommandDeps, sessionID: string, args: string): Promise<void> {
  const out = new CommandOutput(deps, sessionID, "/people")
  const identity = await requireIdentity(deps, out, sessionID)

  const people = deps.settings.people
  if (!people.enabled) return out.fail("people records are disabled (memory.people.enabled)")
  const limits: PeopleLimits = {
    maxEntries: people.max_entries,
    maxEntryChars: people.max_entry_chars,
  }

  const { question, rest } = extractAsk(args)
  const parsed = parseCommandArgs(rest, { booleans: ["all"] })
  const graph = await derivePeopleGraph(identity, limits)
  const name = parsed.positionals.join(" ").trim()
  if (name.length === 0) return out.respond(renderRoster(graph))

  const resolved = resolvePersonQuery(graph.nodes, name)
  if (resolved.kind === "miss") {
    const close =
      resolved.close.length === 0 ? "no people records exist yet" : `closest slugs: ${resolved.close.join(", ")}`
    return out.fail(`no person matches "${name}"; ${close}`)
  }

  const node = graph.nodes.find((candidate) => candidate.slug === resolved.slug)
  if (node === undefined) return out.fail(`no person matches "${name}"`)
  // `--ask` reasons over the capped evidence set, so the `--all` widening is a render-only flag.
  const observations = await selectObservations(identity, node.slug, limits, {
    all: question === undefined && parsed.flags.get("all") === true,
  })
  const cardBody = await readPersonFile(identity, node.path)

  if (question !== undefined) {
    return out.respond(await askAboutPerson(deps, node, question, limits, cardBody, observations))
  }

  return out.respond(renderPersonCard(node, parsePeopleCardLines(cardBody, limits), observations, graph.edges))
}

async function askAboutPerson(
  deps: MemoryCommandDeps,
  node: PalacePeopleNode,
  question: string,
  limits: PeopleLimits,
  cardBody: string | undefined,
  observations: readonly ObservationGroup[],
): Promise<string> {
  const ask = deps.people?.ask
  const transcripts = deps.transcripts
  const evidence: PeopleAskEvidence = {
    card: parsePeopleCardLines(cardBody, limits),
    observations: observations.flatMap((group) =>
      group.entries.map((entry) => `[${group.section}] ${entry.date} ${entry.content}`),
    ),
    searchHits: ask === undefined || transcripts === undefined ? [] : await personSearchHits(transcripts, node),
  }
  if (hasNoEvidence(evidence) || ask === undefined) return ABSTENTION_LINE
  return ask({ slug: node.slug, displayName: node.displayName, question, evidence })
}

async function personSearchHits(port: NonNullable<MemoryCommandDeps["transcripts"]>, node: PalacePeopleNode): Promise<readonly string[]> {
  const transcripts = await port.load().catch((error: unknown) => {
    port.warn(new Error("/people --ask could not read the conversation list; answering without search hits", { cause: error }))
    return undefined
  })
  return transcripts === undefined ? [] : collectPersonSearchHits(transcripts, node)
}

async function readPersonFile(identity: MemoryCommandIdentity, path: string): Promise<string | undefined> {
  const working = await readFile(join(identity.paths.repo, path), "utf8").catch(() => undefined)
  if (working !== undefined) return working
  const repo = openRepo(identity)
  const head = await repo.head()
  if (head === null) return undefined
  return repo.show(head, path).catch(() => undefined)
}

/**
 * `--ask` carries a quoted sentence, which the shared whitespace parser would shred,
 * so its value is lifted out of the raw argument string before the rest is parsed.
 */
function extractAsk(args: string): { readonly question: string | undefined; readonly rest: string } {
  const match = args.match(/--ask(?:=|\s+)("[^"]*"|'[^']*'|\S+)/)
  if (match?.[1] === undefined) return { question: undefined, rest: args }
  const raw = match[1]
  const unquoted = /^(["']).*\1$/.test(raw) ? raw.slice(1, -1) : raw
  const question = unquoted.trim()
  const rest = `${args.slice(0, match.index)} ${args.slice((match.index ?? 0) + match[0].length)}`
  return { question: question.length === 0 ? undefined : question, rest }
}

function byDateDescending(left: { readonly date: string }, right: { readonly date: string }): number {
  return right.date.localeCompare(left.date)
}
