// senpi omo-senpi `components/memory/prompt.ts`, `projection-pin.ts`, `projection-expiry.ts`, `status.ts`(`estimateSystemTokens`)
// (oh-my-openagent ceec5ecc4b)를 opencode `context`·`prompt` 훅으로 옮겼다.
// 바꾼 점:
// - 블록은 system prompt 문자열 끝 대신 표지(`opencode-omo-memory`)가 붙은 system text part 하나이다. 같은 identity의
//   part가 이미 있으면 그 part의 블록을 바꾼다.
// - pin 기록은 senpi 세션 기록(`omo-memory:projection-pin`) 대신 `ctx.storage`의 `memory-pin:<sessionID>`에 둔다.
//   압축 id는 `session.context`의 가장 새 `compaction` 항목이다.
// - senpi `advance`(다시 고정, pin 뒤 변경, 만료 알림)는 사용자 메시지의 `prompt` 훅에서 한다(`advance`). 그 메시지 없이 실행되는
//   요청(합성 메시지, 도구 반복)의 `context` 훅은 다시 고정만 한다(`pin`). 같은 기록을 쓰므로 고정 결과는 senpi와 같다.
//   두 훅은 pin 기록 전용의 세션별 직렬화(`sessions.pinSerial`) 안에서 pin 기록을 읽고 쓴다. memory 도구 호출의 queue와는 따로이다.
// - senpi는 실제로 시작한 실행(`before_agent_start`)에서 알린 지점을 앞으로 보낸다. opencode에는 입력을 받아들인 뒤의 훅이 없어
//   `prompt` 훅에서 보낸다. 그래서 그 뒤에 입력이 실패하면 그 메시지의 변경·만료 줄은 다시 나오지 않는다(docs/senpi-parity.md).
// - pin 뒤 변경 줄의 sync 출처(`synced from`)는 sync가 없어서 항상 비어 있다.
// - senpi 도구 목록의 promptSnippet 한 줄과 Tool Guidelines 두 줄은 `src/todo/system.ts`처럼 system text part 하나로 넣는다.
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { MemoryBlockCache } from "./core/compile/cache"
import { memoryBlockBuild } from "./memory-block-build"
import { loadRecallStoreRuntime } from "./recall-store-runtime-loader"
import { isEmptyProjectedChanges, projectedChangesBetween, revisionExists, type ProjectedChanges } from "./core/compile/changes"
import type { MemoryExpiry } from "./core/compile/compile"
import { markMemoryBlock, replaceMemoryBlock } from "./core/compile/render"
import { existsSync } from "./core/fs/resilient"
import { GitMemoryRepo } from "./core/git/repo"
import type { MemorySettings } from "../options.ts"
import type { MemorySession, MemorySessions } from "./sessions.ts"
import { MEMORY_PROMPT_GUIDELINES, MEMORY_PROMPT_SNIPPET, MEMORY_TOOL_NAME } from "./tool.ts"

export const MEMORY_PROMPT_TEMPLATE = "opencode-omo:context:v1"
export const MEMORY_PRESSURE_METADATA_TOKEN = "memory pressure:"
export const MEMORY_PRESSURE_SOFT_RATIO = 0.8
export const MEMORY_CHANGES_METADATA_TOKEN = "Memory changed after this session's prompt was pinned to"
export const MEMORY_EXPIRED_METADATA_TOKEN = "Expired since this prompt was pinned"
const MAX_LISTED_PATHS = 20

// opencode Code Mode에서는 이 도구가 모델에게 직접 보이지 않고 `execute` 안에서만 불린다(실측: `tools`에 memory가 없고 `execute`가 있음).
const CODE_MODE_TOOL_NAME = "execute"
const toolSectionHeading = `## ${MEMORY_TOOL_NAME}\n`
const toolSection = `${toolSectionHeading}${MEMORY_PROMPT_SNIPPET}\n${MEMORY_PROMPT_GUIDELINES.map((line) => `- ${line}`).join("\n")}`

type Storage = Pick<Plugin.Context["storage"], "get" | "set" | "remove">

export interface ProjectionPinRecord {
  readonly version: 1
  readonly sessionId: string
  readonly revision: string | null
  /** pin 뒤 변경을 이 커밋까지 알렸다. */
  readonly noticedThrough: string | null
  readonly compactionId: string | null
  readonly pinnedAtMs: number
  /** 이 시각까지의 만료를 알렸다. 없으면 pin 뒤에 알린 만료가 없다. */
  readonly expiryNoticedThroughMs?: number
}

type RepinReason = "first-turn" | "compaction" | "refresh" | "missing-revision"

/** 사용자 메시지 한 번의 `<memory_notice>` 입력이다. */
export interface ProjectionTurn {
  readonly revision: string | null
  readonly changes?: ProjectedChanges
  readonly expired: readonly MemoryExpiry[]
}

const pinKey = (sessionID: string) => `memory-pin:${sessionID}`

export function createMemoryProjection(deps: {
  readonly sessions: MemorySessions
  readonly session: Pick<Plugin.Context["session"], "context">
  readonly storage: Storage
  readonly settings: Pick<MemorySettings, "projection" | "compileWarnTokens">
  readonly now: () => number
  readonly warn: (error: unknown) => void
}) {
  // omo `wiring.ts:69-90`처럼 컴파일한 블록을 빌드 ID와 함께 디스크에 둔다. 재시작한 프로세스는 같은 revision의 블록을 다시 컴파일하지 않는다.
  const build = memoryBlockBuild()
  const cache = new MemoryBlockCache(build === undefined ? {} : {
    store: loadRecallStoreRuntime,
    build,
    onStoreError: (error) => deps.warn(new Error("persisted memory block unavailable; compiling instead", { cause: error })),
    onDegraded: ({ revision, reasons }) =>
      deps.warn(new Error(`memory block compiled from incomplete git reads; used for this turn only, not persisted: ${revision} ${reasons.join(", ")}`)),
  })
  // 이 프로세스에서 이미 읽거나 쓴 pin과 그때의 refresh epoch이다. 저장소에서 처음 읽은 pin만 그 revision이 아직 있는지 확인한다(senpi와 같음).
  const live = new Map<string, { readonly record: ProjectionPinRecord; readonly epoch: number }>()
  const pressureEstimates = new Map<string, number>()
  let refreshEpoch = 0
  let refreshRequestedAtMs = Number.NEGATIVE_INFINITY

  const record = async (sessionID: string, pin: ProjectionPinRecord) => {
    live.set(sessionID, { record: pin, epoch: refreshEpoch })
    await deps.storage.set(pinKey(sessionID), { ...pin })
  }

  /** senpi `resolve`: 지금 pin과, 다시 고정해야 하면 그 이유이다. */
  const resolve = async (repo: GitMemoryRepo, sessionID: string, head: string | null) => {
    const compactionId = latestCompactionId(await deps.session.context({ sessionID: sessionID as never }))
    const cached = live.get(sessionID)
    const state = cached?.record ?? parsePinRecord(await deps.storage.get(pinKey(sessionID)), sessionID)
    const staleByRefresh = cached === undefined ? state !== undefined && state.pinnedAtMs < refreshRequestedAtMs : cached.epoch < refreshEpoch
    const reason: RepinReason | undefined = staleByRefresh ? "refresh" : await repinReason(repo, state, cached === undefined, compactionId, head)
    return { compactionId, state, reason }
  }

  const pin = async (repo: GitMemoryRepo, sessionID: string, head: string | null) => {
    const { compactionId, state, reason } = await resolve(repo, sessionID, head)
    if (state !== undefined && reason === undefined) {
      if (live.get(sessionID)?.record !== state) live.set(sessionID, { record: state, epoch: refreshEpoch })
      return { pin: state, repinned: false }
    }
    const fresh: ProjectionPinRecord = { version: 1, sessionId: sessionID, revision: head, noticedThrough: head, compactionId, pinnedAtMs: deps.now() }
    await record(sessionID, fresh)
    return { pin: fresh, repinned: true }
  }

  const compile = (repo: GitMemoryRepo, session: MemorySession, current: ProjectionPinRecord) =>
    cache.compileWithExpiries(
      repo,
      `${MEMORY_PROMPT_TEMPLATE}:${session.identity}`,
      { agentId: session.identity, projection: deps.settings.projection },
      current.revision,
      current.pinnedAtMs,
    )

  const estimatePressure = async (repo: GitMemoryRepo, revision: string): Promise<number> => {
    const known = pressureEstimates.get(revision)
    if (known !== undefined) return known
    const paths = (await repo.lsTree(revision)).filter((path) => path.startsWith("system/") && path.endsWith(".md"))
    const contents = await Promise.all(paths.map((path) => repo.show(revision, path)))
    const tokens = Math.floor(contents.reduce((sum, content) => sum + Buffer.byteLength(content, "utf8"), 0) / 4)
    pressureEstimates.set(revision, tokens)
    return tokens
  }

  /** 바인딩된 세션의 repo와 HEAD이다. HEAD가 없는 git repo는 정상이 아니므로 undefined이다. */
  const open = async (sessionID: string) => {
    const session = await deps.sessions.get(sessionID)
    if (session === undefined) return undefined
    const repo = new GitMemoryRepo({ dir: session.paths.repo, agentId: session.identity })
    const hasGit = existsSync(join(repo.dir, ".git"))
    const head = hasGit ? await repo.head() : null
    if (head === null && hasGit) return undefined
    return { session, repo, head }
  }

  /** omo `status.ts:250-262` `systemPressureReached`: HEAD의 system/ 추정이 pressure 목표(0.8 x compile_warn_tokens)에 닿았는지이다. */
  const pressureReached = async (sessionID: string): Promise<boolean> => {
    const opened = await open(sessionID)
    if (opened === undefined || opened.head === null) return false
    return (await estimatePressure(opened.repo, opened.head)) >= Math.floor(MEMORY_PRESSURE_SOFT_RATIO * deps.settings.compileWarnTokens)
  }

  const block = async (sessionID: string): Promise<{ readonly identity: string; readonly text: string } | undefined> => {
    const opened = await open(sessionID)
    if (opened === undefined) return undefined
    const current = (await deps.sessions.pinSerial(sessionID, () => pin(opened.repo, sessionID, opened.head))).pin
    const compiled = await compile(opened.repo, opened.session, current)
    const text = await addMemoryPressureMetadata(compiled.block, current.revision, deps.settings.compileWarnTokens, (revision) =>
      estimatePressure(opened.repo, revision),
    )
    return { identity: opened.session.identity, text }
  }

  const advanceOpened = async (
    sessionID: string,
    opened: { readonly session: MemorySession; readonly repo: GitMemoryRepo; readonly head: string | null },
  ): Promise<ProjectionTurn> => {
    const { repo, head } = opened
    const resolved = await pin(repo, sessionID, head)
    if (resolved.repinned) return { revision: resolved.pin.revision, expired: [] }
    let current = resolved.pin
    const nowMs = deps.now()
    const { expiries } = await compile(repo, opened.session, current)
    const expired = newlyExpired(expiries, {
      pinnedAtMs: current.pinnedAtMs,
      noticedThroughMs: current.expiryNoticedThroughMs ?? current.pinnedAtMs,
      nowMs,
    })
    const changes =
      current.noticedThrough === head ? undefined : await projectedChangesBetween(repo, current.noticedThrough, head, { excludeSessionId: sessionID })
    if (current.noticedThrough !== head) current = { ...current, noticedThrough: head }
    if (expired.length > 0) current = { ...current, expiryNoticedThroughMs: nowMs }
    if (current !== resolved.pin) await record(sessionID, current)
    return {
      revision: current.revision,
      ...(changes === undefined || isEmptyProjectedChanges(changes) ? {} : { changes }),
      expired,
    }
  }

  return {
    pressureReached,
    /** 디스크에 남기는 블록 저장이 끝날 때까지 기다린다. 플러그인 stop이 부른다. */
    settled: () => cache.settled(),
    async context(event: Pick<SessionContext, "sessionID" | "system" | "tools">): Promise<void> {
      // senpi처럼 projection 실패는 경고만 남기고 블록 없이 요청을 보낸다.
      const projected = await block(event.sessionID).catch((error: unknown) => {
        deps.warn(error)
        return undefined
      })
      if (projected !== undefined) {
        const marked = markMemoryBlock(projected.identity, projected.text)
        const begin = marked.slice(0, marked.indexOf("\n"))
        const index = event.system.findIndex((part) => part.type === "text" && part.text.includes(begin))
        const part = event.system[index]
        if (part?.type === "text") event.system[index] = { ...part, text: replaceMemoryBlock(part.text, marked) }
        else event.system.push({ type: "text", text: marked })
      }
      // senpi는 활성 도구와 eval 안에 숨긴 도구의 지침을 넣는다(senpi#5335). 그래서 memory가 직접 도구일 때와 Code Mode의
      // `execute`가 있을 때(memory는 그 안에서 불림) 넣는다. 둘 다 없는 요청(도구를 막은 agent 등)에는 넣지 않는다.
      // 이 플러그인이 넣은 도구 섹션만 본다. memory 파일이나 다른 system part에 snippet과 같은 줄이 있어도 섹션은 넣는다.
      const reachable = Object.hasOwn(event.tools, MEMORY_TOOL_NAME) || Object.hasOwn(event.tools, CODE_MODE_TOOL_NAME)
      if (reachable && !event.system.some((part) => part.type === "text" && part.text.startsWith(toolSectionHeading)))
        event.system.push({ type: "text", text: toolSection })
    },
    /**
     * senpi `advance`: 다시 고정해야 하면 고정하고 알릴 것이 없다. 아니면 이 세션 밖에서 생긴 pin 뒤 변경과 pin 뒤에 지난 만료를
     * 한 번씩만 알린다. 바인딩되지 않았거나 repo를 읽을 수 없으면 undefined이다.
     */
    async advance(sessionID: string): Promise<ProjectionTurn | undefined> {
      const opened = await open(sessionID)
      if (opened === undefined) return undefined
      // `context` 훅의 `pin`과 같은 pin 기록을 읽고 쓴다. 실행 중에 다음 메시지가 들어오면 두 훅이 겹칠 수 있으므로
      // pin 기록 전용의 세션별 직렬화 안에서 실행한다. 새 pin을 옛 기록으로 덮거나 같은 변경 줄을 두 번 알리지 않는다.
      // memory 도구 호출의 queue에는 넣지 않는다. 진행 중인 memory 호출이 사용자 메시지를 막지 않게 한다.
      return deps.sessions.pinSerial(sessionID, () => advanceOpened(sessionID, opened))
    },
    /** senpi `/recompile`(`bustPromptCache`): 캐시를 비우고, 모든 세션이 다음 turn에 HEAD로 다시 고정한다. 나중에 다시 연 세션도 같다. */
    refresh(): void {
      cache.clear()
      refreshEpoch += 1
      refreshRequestedAtMs = deps.now()
    },
    forget(sessionID: string): Promise<void> {
      live.delete(sessionID)
      return deps.storage.remove(pinKey(sessionID))
    },
  }
}

async function repinReason(
  repo: GitMemoryRepo,
  state: ProjectionPinRecord | undefined,
  loadedFromStorage: boolean,
  compactionId: string | null,
  head: string | null,
): Promise<RepinReason | undefined> {
  if (state === undefined) return "first-turn"
  if (state.compactionId !== compactionId) return "compaction"
  if (!loadedFromStorage) return undefined
  // HEAD는 방금 읽었으므로 HEAD와 같은 revision은 있다. 그보다 오래된 revision만 찾아본다.
  for (const revision of new Set([state.revision, state.noticedThrough]))
    if (revision !== null && revision !== head && !(await revisionExists(repo, revision))) return "missing-revision"
  return undefined
}

/** pin 때 살아 있었고, `nowMs`까지 지났고, 아직 알리지 않은 만료이다. */
function newlyExpired(
  expiries: readonly MemoryExpiry[],
  window: { readonly pinnedAtMs: number; readonly noticedThroughMs: number; readonly nowMs: number },
): MemoryExpiry[] {
  const after = Math.max(window.pinnedAtMs, window.noticedThroughMs)
  return expiries.filter((expiry) => expiry.expiresAtMs > after && expiry.expiresAtMs <= window.nowMs)
}

export function renderExpiredLine(expired: readonly MemoryExpiry[]): string {
  const hidden = expired.length - MAX_LISTED_PATHS
  const listed = expired
    .slice(0, MAX_LISTED_PATHS)
    .map((expiry) => expiry.path)
    .join(", ")
  return `- ${MEMORY_EXPIRED_METADATA_TOKEN} (no longer true): ${listed}${hidden > 0 ? `, ${hidden} more` : ""}.`
}

export function renderProjectedChangesLine(changes: ProjectedChanges, pinnedRevision: string | null): string {
  const groups = [
    ["added", changes.added],
    ["updated", changes.updated],
    ["removed", changes.removed],
  ] as const
  let budget = MAX_LISTED_PATHS
  const parts: string[] = []
  for (const [verb, paths] of groups) {
    if (paths.length === 0) continue
    const shown = paths.slice(0, Math.max(0, budget))
    budget -= shown.length
    const hidden = paths.length - shown.length
    parts.push(`${verb} ${[...shown, ...(hidden > 0 ? [`${hidden} more`] : [])].join(", ")}`)
  }
  const pinned = pinnedRevision === null ? "an empty memory repo" : pinnedRevision.slice(0, 7)
  return `- ${MEMORY_CHANGES_METADATA_TOKEN} ${pinned}: ${parts.join("; ")}. The prompt keeps the pinned copy; read a file when it matters now.`
}

async function addMemoryPressureMetadata(
  block: string,
  revision: string | null,
  compileWarnTokens: number,
  estimate: (revision: string) => Promise<number>,
): Promise<string> {
  if (revision === null) return block
  const tokens = await estimate(revision)
  const softThreshold = Math.floor(MEMORY_PRESSURE_SOFT_RATIO * compileWarnTokens)
  if (tokens < softThreshold) return block
  const percentage = Math.floor((tokens / compileWarnTokens) * 100)
  const line = `- ${MEMORY_PRESSURE_METADATA_TOKEN} system/ ~${tokens}/${compileWarnTokens} tokens (${percentage}% of advisory); trim or demote stale system/ blocks via the memory tool or run /dream`
  const metadataEnd = block.lastIndexOf("</memory_metadata>")
  if (metadataEnd < 0) return `${block}\n${line}`
  return `${block.slice(0, metadataEnd)}${line}\n${block.slice(metadataEnd)}`
}

function latestCompactionId(messages: readonly unknown[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (isRecord(message) && message.type === "compaction") return typeof message.id === "string" ? message.id : `index:${index}`
  }
  return null
}

/** #17·#19가 남긴 기록에는 `noticedThrough`가 없다. 그때는 고정한 revision까지 알린 것으로 본다. */
function parsePinRecord(value: unknown, sessionID: string): ProjectionPinRecord | undefined {
  if (!isRecord(value) || value.version !== 1 || value.sessionId !== sessionID) return undefined
  const { revision, compactionId, pinnedAtMs } = value
  const noticedThrough = value.noticedThrough === undefined ? revision : value.noticedThrough
  if (!isNullableString(revision) || !isNullableString(noticedThrough) || !isNullableString(compactionId)) return undefined
  if (typeof pinnedAtMs !== "number" || !Number.isFinite(pinnedAtMs)) return undefined
  const pin: ProjectionPinRecord = { version: 1, sessionId: sessionID, revision, noticedThrough, compactionId, pinnedAtMs }
  const noticed = value.expiryNoticedThroughMs
  return typeof noticed === "number" && Number.isFinite(noticed) ? { ...pin, expiryNoticedThroughMs: noticed } : pin
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
