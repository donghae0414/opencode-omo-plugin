// omo 원본 omo-senpi `components/memory/wiring.test.ts`와 `wiring-reflection-stale-lock.test-support.ts`(oh-my-openagent 2253abb938)의
// 세션 settle fixture를 옮겼다.
// 바꾼 점: senpi 이벤트 대신 실제 reflection wiring의 `input`·`prompted`·`settled`를 부른다(opencode `prompt`·`experimental.idle` 훅).
// 세션은 `createMemorySessions`로 bind한다. 분리된 복구 pass는 `settledAll`로 기다린다.
import { Session } from "@opencode/schema/session"
import { GitMemoryRepo } from "../../src/memory/core/git"
import { createMemoryReflectionWiring } from "../../src/memory/reflection-wiring"
import { createMemorySessions } from "../../src/memory/sessions"
import { readSettings } from "../../src/options"
import { createFakeServerContext } from "../helpers/fake-context"
import { tempRoot } from "./commands/fixture"

export async function settleFixture(agent: string) {
  const root = tempRoot()
  const host = createFakeServerContext({ directory: root })
  const sessionID = Session.ID.create()
  const settings = readSettings({
    memory: { agent, dream: { idle_minutes: 0 }, reflection: { enabled: false } },
  }, (issue) => { throw new Error(issue) })
  const sessions = createMemorySessions({
    storage: host.context.storage, settings: settings.memory, directory: root, memoryRoot: root,
    now: Date.now, log: () => {}, oneShot: async () => false,
  })
  const identity = await sessions.get(sessionID)
  if (identity === undefined) throw new Error("settle session did not bind")
  await new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.identity }).init({
    seedFiles: [{ relativePath: "system/persona.md", content: "---\ndescription: Persona\n---\npersona\n" }],
  })
  const logs: Array<{ readonly level: string; readonly message: string; readonly details?: unknown }> = []
  const wiring = createMemoryReflectionWiring(host.context, {
    sessions, settings, directory: root, pluginID: "fixture", notify: async () => {},
    logger: {
      info: (message, details) => void logs.push({ level: "info", message, details }),
      warn: (message, details) => void logs.push({ level: "warn", message, details }),
      error: (message, details) => void logs.push({ level: "error", message, details }),
    },
    isIdle: async () => true, pressureReached: async () => false,
  })
  /** 사용자 입력 하나와 그 turn의 settle이다. settle만 기다리고, settle이 시작한 복구 pass는 기다리지 않는다. */
  const turn = async (): Promise<void> => {
    wiring.input(sessionID)
    await wiring.prompted(sessionID)
    await wiring.settled(sessionID)
  }
  return { root, identity, sessionID, wiring, logs, turn }
}
