// senpi omo-senpi `components/memory/recall-wiring.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// Kibitzer recall wiring (plan .omo/plans/memorian-m3-gate.md todo 1).
//
// The lexical auto-injection path is GONE: nothing is injected from a plain corpus match. Candidate
// collection runs over a plain session snapshot (captured at a prompt or tool_call hook by the
// Kibitzer composition) and offers its candidates to the session's resident sidecar, whose validated
// nudges are what a later turn injects. The drain is the delivery half: it only drains the pending
// file delivery wrote. Every step stays fail-open: an unreadable memory repo or a corrupt corpus drops
// the collection and logs, and the turn proceeds untouched.
//
// 바꾼 점:
// - senpi는 recall이 따로 `before_agent_start` 처리기를 등록한다(`register(pi)`). opencode에는 그 이벤트가 없다. 그래서 등록하지 않고
//   `drain`을 내보낸다. 연결 코드는 `session.prompt`와 주 요청의 `session.context`에서 대기열을 비운다.
// - senpi는 hook ctx(`eventCtx`)에서 세션을 읽는다. 여기서는 세션 ID와 `RecallSessionReader` 포트(opencode `session.context`)로
//   읽는다(`recall-session-read.ts`). `collectCandidates`와 `snapshotSession`의 첫 인자가 ctx가 아니라 세션 ID이다.
// - 설정은 플러그인 `MemorySettings`(`src/options.ts`)를 읽는다. 값은 이미 기본값이 채워져 있으므로 omo `resolveMemorySettings` 단계가
//   없다. agent 덮어쓰기와 `event_caps` 필드별 병합은 omo와 같다.
// - 프로젝트 corpus(`projectCorpora`, `projectSource`)는 omo와 같은 선택 옵션이다. 연결 코드는 project scope(`project-memory-nudge.ts`)의 값을 넘긴다.
import type { MemorySettings, ResolvedMemoryRecallSettings } from "../options.ts"
import type { ComponentLogger } from "./component-logger"
import type { MemoryIdentityContext } from "./context"
import { GitMemoryRepo } from "./core/git/repo"
import { RecallLedger } from "./core/recall/ledger"
import { planRecallQueries } from "./core/recall/planner"
import { RecallCorpusCache } from "./core/recall/provider"
import { PendingNudges, type RecallNudge } from "./core/recall/gate"
import { selectRecallCandidates, type RecallCandidate } from "./core/recall/select"
import { withProjectDocuments } from "./project-memory-nudge"
import { createProjectSourceMentions } from "./project-recall-mentions"
import { projectDocumentsOf, selectWithProjectSeats, type ProjectRecallCorpus } from "./project-recall-seats"
import { createRecallDrain, type PendingNudgesPort, type RecallDrain, type RecallNudgedTrace } from "./recall-drain"
import { loadRecallStoreRuntime } from "./recall-store-runtime-loader"
import { createTranscriptMentionIndex } from "./recall-transcript-mentions"
import {
  judgeTranscript,
  readSession,
  userTexts,
  type RecallSession,
  type RecallSessionReader,
  type RecallSessionSnapshot,
  type RecallTranscriptTurn,
} from "./recall-session-read"

export {
  RECALL_CUSTOM_TYPE,
  type RecallSession,
  type RecallSessionReader,
  type RecallSessionSnapshot,
  type RecallTranscriptTurn,
} from "./recall-session-read"
export type { PendingNudgesPort, RecallNudgedTrace }

export type { ResolvedMemoryRecallSettings }

/**
 * Base recall block under the bound agent's layer override, mirroring the nudge/reflection pattern.
 * `event_caps` merges per field, so an agent that tightens one cap keeps the root's other three.
 */
export function resolveAgentRecallSettings(settings: MemorySettings, agentId: string): ResolvedMemoryRecallSettings {
  const base = settings.recall
  const override = settings.agents[agentId]?.recall
  return { ...base, ...override, event_caps: { ...base.event_caps, ...override?.event_caps } }
}

export interface MemoryRecallWiringOptions {
  readonly resolveContext: (sessionId: string) => MemoryIdentityContext | undefined
  /** Full memory settings; the bound agent's recall override is applied internally. */
  readonly resolveSettings: () => MemorySettings
  readonly env: Record<string, string | undefined>
  /** opencode `session.context`이다. senpi hook ctx의 가지 읽기 자리이다. */
  readonly session: RecallSessionReader
  readonly createRepo?: (context: MemoryIdentityContext) => GitMemoryRepo
  readonly corpusCache?: RecallCorpusCache
  /** Each child project this session touched, its notes under `@project/` paths (#10044); ranked apart from the bound memory. */
  readonly projectCorpora?: (sessionId: string) => Promise<readonly ProjectRecallCorpus[]>
  /** The readable file behind a qualified project note path; a note the transcript names there is not recalled again. */
  readonly projectSource?: (sessionId: string, path: string) => string | undefined
  readonly ledgerFor?: (context: MemoryIdentityContext) => RecallLedger
  readonly pendingFor?: (context: MemoryIdentityContext) => PendingNudgesPort
  readonly drainQueued?: (sessionId: string, context: MemoryIdentityContext) => RecallNudge[]
  /** 전달한 힌트의 사람에게 보이는 흔적이다(`recall-drain.ts`의 `trace`). */
  readonly trace?: (sessionId: string, record: RecallNudgedTrace) => void
  readonly logger?: ComponentLogger
}

/** Everything the Kibitzer sidecar needs about one hook's lexical candidates. */
export interface CollectedRecallCandidates {
  readonly sessionId: string
  readonly context: MemoryIdentityContext
  readonly candidates: readonly RecallCandidate[]
  /** Already-surfaced paths: the persona sees them, the parent validator re-checks them. */
  readonly surfaced: ReadonlySet<string>
  /** Authoritative cap (memory.recall.max_items) resolved for the bound agent. */
  readonly maxItems: number
  /**
   * The judge's window. USER+ASSISTANT, unlike the planner's user-only input: matching keys on
   * user intent, but judging needs to see what the agent already said to avoid nudging a fact the
   * turn has covered.
   */
  readonly transcript: readonly RecallTranscriptTurn[]
}

export interface MemoryRecallWiring {
  /** 전달 쪽이다. 연결 코드가 `drain.prompt`를 `session.prompt` 훅으로 건다(senpi `register(pi)`의 자리). */
  readonly drain: RecallDrain
  /** Settle-time seam: lexical candidates for the completed turn, or undefined when there are none. */
  collectCandidates(sessionId: string, extraTexts?: readonly string[]): Promise<CollectedRecallCandidates | undefined>
  /**
   * 세션의 지금 문맥을 한 번 읽는다. 쓸 수 있는 세션이 없으면 undefined이다. 던지지 않으므로, 지워진 세션은 턴 실패가 아니라
   * "후보 없음"이 된다.
   */
  snapshotSession(sessionId: string): Promise<RecallSessionSnapshot | undefined>
  /** Collection over an already-captured snapshot; touches no session read at all. */
  collectCandidatesFromSnapshot(
    snapshot: RecallSessionSnapshot,
    extraTexts?: readonly string[],
  ): Promise<CollectedRecallCandidates | undefined>
}

// A memory worker child must never receive recall hints: it reasons ABOUT memory, and an injected
// hint would both pollute its transcript and re-enter memory on the next extraction pass. The
// reflection and facts sentinels are here for the sharper reason: those children must not judge
// or consume the hints produced by the Kibitzer sidecar.
const CHILD_SENTINELS = ["SENPI_MEMORY_REFLECTION", "SENPI_MEMORY_FACTS"] as const

export function createMemoryRecallWiring(options: MemoryRecallWiringOptions): MemoryRecallWiring {
  const corpusCache = options.corpusCache ?? new RecallCorpusCache()
  const transcriptMentions = createTranscriptMentionIndex()
  const projectSourceMentions =
    options.projectSource === undefined ? undefined : createProjectSourceMentions(options.projectSource)
  const createRepo = options.createRepo ?? defaultCreateRepo
  const ledgerFor = options.ledgerFor ?? ((context) => new RecallLedger(context.identityPaths.recallLedger))
  const pendingFor = options.pendingFor ?? ((context) => new PendingNudges(context.identityPaths.recallPending))
  const drain = createRecallDrain({
    resolveContext: options.resolveContext,
    resolveSettings: options.resolveSettings,
    env: options.env,
    ledgerFor,
    pendingFor,
    ...(options.drainQueued === undefined ? {} : { drainQueued: options.drainQueued }),
    ...(options.trace === undefined ? {} : { trace: options.trace }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  })

  async function collect(
    sessionId: string,
    extraTexts: readonly string[] = [],
  ): Promise<CollectedRecallCandidates | undefined> {
    if (CHILD_SENTINELS.some((sentinel) => options.env[sentinel] === "1")) return undefined
    const session = await readSession(options.session, sessionId)
    if (session === undefined) return undefined
    return await collectFrom(session, extraTexts)
  }

  /** The ctx-free remainder of collection: everything below runs off plain captured values. */
  async function collectFrom(
    session: RecallSession,
    extraTexts: readonly string[] = [],
  ): Promise<CollectedRecallCandidates | undefined> {
    if (CHILD_SENTINELS.some((sentinel) => options.env[sentinel] === "1")) return undefined
    const context = options.resolveContext(session.id)
    if (context === undefined) return undefined

    const recall = resolveAgentRecallSettings(options.resolveSettings(), context.identity)
    if (recall.enabled === false) return undefined

    // USER-role texts only: candidates are keyed on user intent, and assistant prose (which often
    // paraphrases memory back at the user) would skew matching. Tool-arg harvests get their own
    // newest-first slots so a filename can score even when user chatter owns both default singles.
    const texts = userTexts(session.entries)
    if (texts.length === 0 && extraTexts.length === 0) return undefined
    const queries =
      extraTexts.length === 0
        ? planRecallQueries(texts)
        : planRecallQueries(texts, { toolTexts: [...extraTexts].reverse() })
    if (queries.length === 0) return undefined

    const repo = createRepo(context)
    const own = await corpusCache.load(repo)
    const projects = (await options.projectCorpora?.(session.id)) ?? []
    const projectDocuments = projects.length === 0 ? [] : projectDocumentsOf(projects)
    const allDocuments = withProjectDocuments(own.documents, projectDocuments)
    if (allDocuments.length === 0) return undefined

    // Raw entries include tool calls/results that the judge's text-only window omits. The index
    // scans the bounded window per entry and caches by entry id, so a trigger costs only the new
    // entries; see recall-transcript-mentions.ts for the equivalence with the whole-window scan.
    const excludePaths = transcriptMentions.excludedPaths({
      sessionId: session.id,
      entries: session.entries,
      documents: allDocuments,
    })
    for (const path of projectSourceMentions?.excludedPaths(session.id, session.entries, projectDocuments) ?? [])
      excludePaths.add(path)

    const ledger = ledgerFor(context)
    const surfaced = await ledger.surfacedPaths(session.id)
    const candidates = selectWithProjectSeats(
      own.documents,
      projects,
      recall.max_items,
      (documents, extraQueries, identityId) =>
        selectRecallCandidates(documents, [...queries, ...extraQueries], {
          maxItems: recall.max_items,
          surfaced: pathsInCorpus(surfaced, identityId),
          excludePaths: pathsInCorpus(excludePaths, identityId),
        }),
    )
    if (candidates.length === 0) return undefined
    return {
      sessionId: session.id,
      context,
      candidates,
      surfaced,
      maxItems: recall.max_items,
      transcript: judgeTranscript(session.entries),
    }
  }

  return {
    drain,
    async collectCandidates(sessionId, extraTexts = []): Promise<CollectedRecallCandidates | undefined> {
      try {
        return await collect(sessionId, extraTexts)
      } catch (error) {
        // Read-only advice: any failure drops the collection and leaves the turn untouched.
        options.logger?.warn("omo-senpi memory recall candidate collection skipped", { error: describe(error) })
        return undefined
      }
    },
    async snapshotSession(sessionId): Promise<RecallSessionSnapshot | undefined> {
      try {
        return await readSession(options.session, sessionId)
      } catch (error) {
        // 지워졌거나 읽지 못한 세션은 조용히 건너뛴다. 턴 실패가 아니다.
        options.logger?.warn("omo-senpi memory recall session snapshot skipped", { error: describe(error) })
        return undefined
      }
    },
    async collectCandidatesFromSnapshot(snapshot, extraTexts = []): Promise<CollectedRecallCandidates | undefined> {
      try {
        return await collectFrom(snapshot, extraTexts)
      } catch (error) {
        options.logger?.warn("omo-senpi memory recall candidate collection skipped", { error: describe(error) })
        return undefined
      }
    },
  }
}

function defaultCreateRepo(context: MemoryIdentityContext): GitMemoryRepo {
  return new GitMemoryRepo({ dir: context.identityPaths.repo, agentId: context.identity })
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
function pathsInCorpus(paths: ReadonlySet<string>, identityId: string | undefined): ReadonlySet<string> {
  if (identityId === undefined) return paths
  const prefix = `@project/${identityId}/`
  return new Set([...paths].filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length)))
}

/**
 * The corpus cache recall and the Kibitzer memory tool share. Shared: every session on a multi-session host
 * registers this component, and a private cache per session held one parsed corpus and BM25 index per live
 * session (senpi#3110). A term-store save that fails is logged and never fails recall.
 * 서버를 멈출 때는 이 캐시의 `settled()`를 기다려서 저장 중인 term을 끝낸다(omo `wiring-shutdown.ts`).
 */
export function createSharedRecallCorpusCache(logger: ComponentLogger | undefined): RecallCorpusCache {
  return new RecallCorpusCache({
    shared: true,
    onTermStoreError: (error) => logger?.warn("omo-senpi memory recall term store skipped", { error: String(error) }),
    termStore: loadRecallStoreRuntime,
  })
}
