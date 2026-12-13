// 세션마다의 memory 상태이다. senpi omo-senpi `components/memory/session-binding.ts`, `context.ts`, `nudge-wiring.ts`
// (`priorUserTurns`)(oh-my-openagent ceec5ecc4b)를 opencode에 맞게 옮겼다.
// - 바인딩 기록과 user turn 수는 재시작 뒤에도 남아야 하므로 `ctx.storage`의 `memory-binding:<sessionID>`,
//   `memory-turns:<sessionID>`에 둔다(AGENTS.md 상태 저장 규칙 2).
// - 읽은 버전 Map은 senpi처럼 메모리에 둔다(규칙 3). 세션을 지우면 같이 지운다.
// - senpi `executionMode: "sequential"`과 같게, 한 세션의 memory 도구 호출은 세션별 Promise 체인으로 차례대로 실행한다.
import type { Plugin } from "@opencode/plugin"
import type { MemoryIdentityPaths } from "./core/identity/layout"
import { adoptSessionIdentity, createMemoryBinding, isMemorySessionBinding, resolveSettingsIdentity } from "./binding.ts"
import type { MemorySettings } from "../options.ts"

type Storage = Pick<Plugin.Context["storage"], "get" | "set" | "remove">

export interface MemorySession {
  readonly identity: string
  readonly paths: MemoryIdentityPaths
  /** 이 세션이 읽은 memory 파일의 버전이다. 쓰기 전에 이 값과 디스크를 비교한다(stale-read). */
  readonly observedVersions: Map<string, string>
  readonly observedAliases: Map<string, string>
}

export interface MemorySessions {
  /** 세션의 identity이다. 처음 부르면 바인딩한다. 바인딩이 충돌하면 undefined이다. */
  get(sessionID: string): Promise<MemorySession | undefined>
  /** 이미 바인딩한 세션만 준다. 저장소를 읽지 않는다. */
  peek(sessionID: string): MemorySession | undefined
  /** synthetic이 아닌 사용자 메시지마다 1 올린다. */
  countUserTurn(sessionID: string): Promise<void>
  userTurns(sessionID: string): Promise<number>
  /** 같은 세션의 호출을 차례대로 실행한다. */
  serial<T>(sessionID: string, run: () => Promise<T>): Promise<T>
  forget(sessionID: string): Promise<void>
}

const bindingKey = (sessionID: string) => `memory-binding:${sessionID}`
const turnsKey = (sessionID: string) => `memory-turns:${sessionID}`

export function createMemorySessions(input: {
  readonly storage: Storage
  readonly settings: Pick<MemorySettings, "agent" | "autoIdentity">
  readonly directory: string
  readonly memoryRoot: string
  readonly now: () => number
  readonly log: (message: string) => void
}): MemorySessions {
  const bound = new Map<string, MemorySession>()
  const binding = new Map<string, Promise<MemorySession | undefined>>()
  const queues = new Map<string, Promise<unknown>>()
  const conflicts = new Set<string>()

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
    const session: MemorySession = { identity: identity.id, paths: identity.paths, observedVersions: new Map(), observedAliases: new Map() }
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
    async countUserTurn(sessionID) {
      await input.storage.set(turnsKey(sessionID), (await this.userTurns(sessionID)) + 1)
    },
    async userTurns(sessionID) {
      const turns = await input.storage.get(turnsKey(sessionID))
      return typeof turns === "number" && Number.isSafeInteger(turns) && turns >= 0 ? turns : 0
    },
    serial(sessionID, run) {
      const previous = queues.get(sessionID) ?? Promise.resolve()
      const next = previous.then(run, run)
      const settled = next.catch(() => undefined)
      queues.set(sessionID, settled)
      void settled.then(() => {
        if (queues.get(sessionID) === settled) queues.delete(sessionID)
      })
      return next
    },
    async forget(sessionID) {
      bound.delete(sessionID)
      conflicts.delete(sessionID)
      await Promise.all([input.storage.remove(bindingKey(sessionID)), input.storage.remove(turnsKey(sessionID))])
    },
  }
}
