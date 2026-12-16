// 세션마다의 memory 상태이다. senpi omo-senpi `components/memory/session-binding.ts`, `context.ts`, `nudge-wiring.ts`
// (`priorUserTurns`)(oh-my-openagent ceec5ecc4b)를 opencode에 맞게 옮겼다.
// - 바인딩 기록과 user turn 수는 재시작 뒤에도 남아야 하므로 `ctx.storage`의 `memory-binding:<sessionID>`,
//   `memory-turns:<sessionID>`에 둔다(AGENTS.md 상태 저장 규칙 2).
// - 읽은 버전 Map은 senpi처럼 메모리에 둔다(규칙 3). 세션을 지우면 같이 지운다.
// - senpi `executionMode: "sequential"`과 같게, 한 세션의 memory 도구 호출은 세션별 Promise 체인으로 차례대로 실행한다.
import type { Plugin } from "@opencode/plugin"
import type { MemoryIdentityPaths } from "./core/identity/layout"
import type { MemoryProjectScope } from "./context"
import { adoptSessionIdentity, createMemoryBinding, isMemorySessionBinding, resolveSettingsIdentity } from "./binding.ts"
import type { MemorySettings } from "../options.ts"
import { resolveIdentityRunPaths, type IdentityRunPaths } from "./transient-identity.ts"

type Storage = Pick<Plugin.Context["storage"], "get" | "set" | "remove">

export interface MemorySession {
  readonly identity: string
  /** 이 실행이 쓰는 경로이다. 일회성 실행이면 transient 경로이다(omo `identityPaths`). */
  readonly paths: MemoryIdentityPaths
  /** `<memory>/agents/<id>`이다. durable 실행이면 `paths.root`와 같다(omo `durableRoot`). */
  readonly durableRoot: string
  readonly run: IdentityRunPaths
  /** 이 세션이 읽은 memory 파일의 버전이다. 쓰기 전에 이 값과 디스크를 비교한다(stale-read). */
  readonly observedVersions: Map<string, string>
  readonly observedAliases: Map<string, string>
  /** omo `session-binding.ts:154`의 `projectScope`이다. 바인딩한 memory 루트와 `auto_identity` 모드이다. */
  readonly projectScope: MemoryProjectScope
}

export interface MemorySessions {
  /** 세션의 identity이다. 처음 부르면 바인딩한다. 바인딩이 충돌하면 undefined이다. */
  get(sessionID: string): Promise<MemorySession | undefined>
  /** 이미 바인딩한 세션만 준다. 저장소를 읽지 않는다. */
  peek(sessionID: string): MemorySession | undefined
  /** 지금 바인딩된 모든 세션이다. 플러그인을 끌 때 transient 실행을 정리하는 데 쓴다. */
  list(): readonly MemorySession[]
  /**
   * synthetic이 아닌 사용자 메시지마다 1 올린다. 같은 세션의 셈은 차례대로 하고(읽기와 쓰기가 섞이지 않음), 마지막으로 센 메시지 id를 다시
   * 받으면 세지 않는다. 도구 호출 queue(`serial`)와는 따로 둔다. 긴 memory 호출이 사용자 입력을 막지 않게 한다.
   */
  countUserTurn(sessionID: string, messageID: string): Promise<void>
  userTurns(sessionID: string): Promise<number>
  /** 같은 세션의 memory 도구 호출을 차례대로 실행한다. */
  serial<T>(sessionID: string, run: () => Promise<T>): Promise<T>
  /**
   * 같은 세션의 pin 기록 읽기·쓰기(`context`·`prompt` 훅)를 차례대로 실행한다. 도구 호출 queue(`serial`)와는 따로 둔다. 도구 호출은
   * pin 기록을 쓰지 않으므로, 긴 memory 호출이 사용자 메시지의 `prompt` 훅을 막지 않게 한다.
   */
  pinSerial<T>(sessionID: string, run: () => Promise<T>): Promise<T>
  forget(sessionID: string): Promise<void>
}

const bindingKey = (sessionID: string) => `memory-binding:${sessionID}`
const turnsKey = (sessionID: string) => `memory-turns:${sessionID}`

type TurnRecord = { readonly turns: number; readonly lastMessageID: string | null }

function isTurnRecord(value: unknown): value is TurnRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const turns = Reflect.get(value, "turns")
  const last = Reflect.get(value, "lastMessageID")
  return typeof turns === "number" && Number.isSafeInteger(turns) && turns >= 0 && (last === null || typeof last === "string")
}

/** 같은 key의 일을 차례대로 실행한다. 앞 일이 실패해도 다음 일은 실행한다. */
function chain<T>(queues: Map<string, Promise<unknown>>, key: string, run: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous.then(run, run)
  const settled = next.catch(() => undefined)
  queues.set(key, settled)
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })
  return next
}

export function createMemorySessions(input: {
  readonly storage: Storage
  readonly settings: Pick<MemorySettings, "agent" | "autoIdentity">
  readonly directory: string
  readonly memoryRoot: string
  readonly now: () => number
  readonly log: (message: string) => void
  /** 세션이 일회성 실행인지이다(omo `isOneShotSurface`). */
  readonly oneShot: (sessionID: string) => Promise<boolean>
}): MemorySessions {
  const bound = new Map<string, MemorySession>()
  const binding = new Map<string, Promise<MemorySession | undefined>>()
  const queues = new Map<string, Promise<unknown>>()
  const turnQueues = new Map<string, Promise<unknown>>()
  const pinQueues = new Map<string, Promise<unknown>>()
  const conflicts = new Set<string>()

  const readTurns = async (sessionID: string): Promise<TurnRecord> => {
    const stored = await input.storage.get(turnsKey(sessionID))
    return isTurnRecord(stored) ? stored : { turns: 0, lastMessageID: null }
  }

  const bind = async (sessionID: string): Promise<MemorySession | undefined> => {
    const resolved = resolveSettingsIdentity(input.settings, input.directory, input.memoryRoot)
    const stored = await input.storage.get(bindingKey(sessionID))
    const recorded = isMemorySessionBinding(stored) ? stored : undefined
    const adoption = adoptSessionIdentity({
      recorded,
      resolved,
      memoryRoot: input.memoryRoot,
      configAgentValue: input.settings.agent,
      verifyRepository: recorded !== undefined,
    })
    if (adoption.kind === "conflict") {
      if (!conflicts.has(sessionID)) {
        conflicts.add(sessionID)
        input.log(
          `memory identity conflict: session is bound to ${recorded?.identity}, but config resolved ${resolved.id}; restart with the original identity or fork a new session`,
        )
      }
      return undefined
    }
    if (adoption.kind === "rebound")
      input.log(`memory identity rebound to the session binding (session ${sessionID}, bound ${adoption.identity.id}, resolved ${resolved.id})`)
    const { identity } = adoption
    if (recorded?.identity !== identity.id)
      await input.storage.set(bindingKey(sessionID), { ...createMemoryBinding({ identity: identity.id, repoPath: identity.paths.repo, boundAt: input.now() }) })
    // omo `session-binding.ts`처럼 바인딩 기록은 durable 경로로 만들고, 실행이 쓸 경로는 일회성 여부로 정한다.
    const run = resolveIdentityRunPaths({ identity: identity.id, identityPaths: identity.paths, memoryRoot: input.memoryRoot, oneShot: await input.oneShot(sessionID) })
    const session: MemorySession = {
      identity: identity.id, paths: run.paths, durableRoot: run.durableRoot, run, observedVersions: new Map(), observedAliases: new Map(),
      projectScope: { memoryRoot: input.memoryRoot, autoIdentity: input.settings.autoIdentity },
    }
    bound.set(sessionID, session)
    return session
  }

  return {
    get(sessionID) {
      const known = bound.get(sessionID)
      if (known !== undefined) return Promise.resolve(known)
      let pending = binding.get(sessionID)
      if (pending === undefined) {
        pending = bind(sessionID).finally(() => binding.delete(sessionID))
        binding.set(sessionID, pending)
      }
      return pending
    },
    peek: (sessionID) => bound.get(sessionID),
    list: () => [...bound.values()],
    countUserTurn(sessionID, messageID) {
      return chain(turnQueues, sessionID, async () => {
        const record = await readTurns(sessionID)
        if (record.lastMessageID === messageID) return
        const next: TurnRecord = { turns: record.turns + 1, lastMessageID: messageID }
        await input.storage.set(turnsKey(sessionID), { ...next })
      })
    },
    async userTurns(sessionID) {
      return (await readTurns(sessionID)).turns
    },
    serial: (sessionID, run) => chain(queues, sessionID, run),
    pinSerial: (sessionID, run) => chain(pinQueues, sessionID, run),
    async forget(sessionID) {
      bound.delete(sessionID)
      conflicts.delete(sessionID)
      await Promise.all([input.storage.remove(bindingKey(sessionID)), input.storage.remove(turnsKey(sessionID))])
    },
  }
}
