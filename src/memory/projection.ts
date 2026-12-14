// senpi omo-senpi `components/memory/prompt.ts`, `projection-pin.ts`, `status.ts`(`estimateSystemTokens`)와 memory-core
// `compile/changes.ts`(`revisionExists`)(oh-my-openagent ceec5ecc4b)를 opencode `context` 훅으로 옮겼다.
// 바꾼 점:
// - 블록은 system prompt 문자열 끝 대신 표지(`opencode-omo-memory`)가 붙은 system text part 하나이다. 같은 identity의
//   part가 이미 있으면 그 part의 블록을 바꾼다.
// - pin 기록은 senpi 세션 기록(`omo-memory:projection-pin`) 대신 `ctx.storage`의 `memory-pin:<sessionID>`에 둔다.
//   압축 id는 `session.context`의 가장 새 `compaction` 항목이다. `/recompile`(refresh)은 넣지 않는다.
// - pin 뒤의 변경을 알리는 `<memory_notice>` 메시지(변경 목록, 만료 알림, nudge, soul·agreements 알림)는 넣지 않는다.
// - senpi 도구 목록의 promptSnippet 한 줄과 Tool Guidelines 두 줄은 `src/todo/system.ts`처럼 system text part 하나로 넣는다.
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { MemoryBlockCache } from "./core/compile/cache"
import { markMemoryBlock, replaceMemoryBlock } from "./core/compile/render"
import { existsSync } from "./core/fs/resilient"
import { GitCommandError } from "./core/git/errors"
import { GitMemoryRepo } from "./core/git/repo"
import type { MemorySettings } from "../options.ts"
import type { MemorySessions } from "./sessions.ts"
import { MEMORY_PROMPT_GUIDELINES, MEMORY_PROMPT_SNIPPET, MEMORY_TOOL_NAME } from "./tool.ts"

export const MEMORY_PROMPT_TEMPLATE = "opencode-omo:context:v1"
export const MEMORY_PRESSURE_METADATA_TOKEN = "memory pressure:"
export const MEMORY_PRESSURE_SOFT_RATIO = 0.8

// opencode Code Mode에서는 이 도구가 모델에게 직접 보이지 않고 `execute` 안에서만 불린다(실측: `tools`에 memory가 없고 `execute`가 있음).
const CODE_MODE_TOOL_NAME = "execute"
const toolSectionHeading = `## ${MEMORY_TOOL_NAME}\n`
const toolSection = `${toolSectionHeading}${MEMORY_PROMPT_SNIPPET}\n${MEMORY_PROMPT_GUIDELINES.map((line) => `- ${line}`).join("\n")}`

type Storage = Pick<Plugin.Context["storage"], "get" | "set" | "remove">

export interface ProjectionPinRecord {
  readonly version: 1
  readonly sessionId: string
  readonly revision: string | null
  readonly compactionId: string | null
  readonly pinnedAtMs: number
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
  const cache = new MemoryBlockCache()
  // 이 프로세스에서 이미 읽거나 쓴 pin이다. 저장소에서 처음 읽은 pin만 그 revision이 아직 있는지 확인한다(senpi와 같음).
  const live = new Map<string, ProjectionPinRecord>()
  const pressureEstimates = new Map<string, number>()

  const turnRevision = async (repo: GitMemoryRepo, sessionID: string, head: string | null) => {
    const compactionId = latestCompactionId(await deps.session.context({ sessionID: sessionID as never }))
    const cached = live.get(sessionID)
    const state = cached ?? parsePinRecord(await deps.storage.get(pinKey(sessionID)), sessionID)
    const repin =
      state === undefined ||
      state.compactionId !== compactionId ||
      (cached === undefined && state.revision !== null && state.revision !== head && !(await revisionExists(repo, state.revision)))
    if (!repin) {
      live.set(sessionID, state)
      return state
    }
    const fresh: ProjectionPinRecord = { version: 1, sessionId: sessionID, revision: head, compactionId, pinnedAtMs: deps.now() }
    live.set(sessionID, fresh)
    await deps.storage.set(pinKey(sessionID), { ...fresh })
    return fresh
  }

  const estimatePressure = async (repo: GitMemoryRepo, revision: string): Promise<number> => {
    const known = pressureEstimates.get(revision)
    if (known !== undefined) return known
    const paths = (await repo.lsTree(revision)).filter((path) => path.startsWith("system/") && path.endsWith(".md"))
    const contents = await Promise.all(paths.map((path) => repo.show(revision, path)))
    const tokens = Math.floor(contents.reduce((sum, content) => sum + Buffer.byteLength(content, "utf8"), 0) / 4)
    pressureEstimates.set(revision, tokens)
    return tokens
  }

  const block = async (sessionID: string): Promise<{ readonly identity: string; readonly text: string } | undefined> => {
    const session = await deps.sessions.get(sessionID)
    if (session === undefined) return undefined
    const repo = new GitMemoryRepo({ dir: session.paths.repo, agentId: session.identity })
    const hasGit = existsSync(join(repo.dir, ".git"))
    const head = hasGit ? await repo.head() : null
    // 아직 만들지 않은 identity는 정상이다. HEAD가 없는 git repo는 정상이 아니다.
    if (head === null && hasGit) return undefined
    const pin = await turnRevision(repo, sessionID, head)
    const compiled = await cache.compile(
      repo,
      `${MEMORY_PROMPT_TEMPLATE}:${session.identity}`,
      { agentId: session.identity, projection: deps.settings.projection },
      pin.revision,
      pin.pinnedAtMs,
    )
    const text = await addMemoryPressureMetadata(compiled, pin.revision, deps.settings.compileWarnTokens, (revision) =>
      estimatePressure(repo, revision),
    )
    return { identity: session.identity, text }
  }

  return {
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
    forget(sessionID: string): Promise<void> {
      live.delete(sessionID)
      return deps.storage.remove(pinKey(sessionID))
    },
  }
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

/** git이 아직 `revision`을 커밋으로 푸는지 본다. 이력을 다시 쓰면 고정한 커밋이 없어질 수 있다. */
async function revisionExists(repo: GitMemoryRepo, revision: string): Promise<boolean> {
  try {
    await repo.log({ range: revision, limit: 1 })
    return true
  } catch (error) {
    if (error instanceof GitCommandError) return false
    throw error
  }
}

function latestCompactionId(messages: readonly unknown[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (isRecord(message) && message.type === "compaction") return typeof message.id === "string" ? message.id : `index:${index}`
  }
  return null
}

function parsePinRecord(value: unknown, sessionID: string): ProjectionPinRecord | undefined {
  if (!isRecord(value) || value.version !== 1 || value.sessionId !== sessionID) return undefined
  const { revision, compactionId, pinnedAtMs } = value
  if (!isNullableString(revision) || !isNullableString(compactionId)) return undefined
  if (typeof pinnedAtMs !== "number" || !Number.isFinite(pinnedAtMs)) return undefined
  return { version: 1, sessionId: sessionID, revision, compactionId, pinnedAtMs }
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
