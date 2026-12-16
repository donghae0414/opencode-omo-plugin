// senpi omo-senpi `components/memory/recall-wiring.test-support.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 바꾼 점:
// - senpi 가지 항목과 hook ctx(`eventContext`) 대신 opencode 메시지(`userMessage`, `assistantMessage`)와 가짜 서버의
//   `session.context`(`createFakeServerContext`)를 쓴다. 세션 내용은 `sessions.set`으로 넣는다.
// - omo `memorySettings()`는 `readSettings({ memory })`로 만든다(값은 omo 스키마와 같은 기본값).
// - omo `createMemoryIdentityContext`와 binding 대신 플러그인 `MemoryIdentityContext`(identity, identityPaths, durableRoot)를 쓴다.
import { mkdtemp } from "node:fs/promises"
import { realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { MemoryIdentityContext } from "../../src/memory/context"
import { GitMemoryRepo } from "../../src/memory/core/git/repo"
import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import type { RecallSessionReader } from "../../src/memory/recall-session-read"
import { readSettings, type MemorySettings } from "../../src/options.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"

export const IDENTITY = "recall-agent"
export const SESSION_ID = "session-recall-1"

export const ROLLOUTS_PATH = "reference/kubernetes-rollouts.md"
export const ROLLOUTS_DESCRIPTION = "How the team ships kubernetes rollouts"
export const ROLLOUTS_BODY =
  "Always drain kubernetes nodes before a rollout, then verify the deployment health endpoint.\n"
export const DRAINS_PATH = "notes/kubernetes-drains.md"
export const DRAINS_DESCRIPTION = "Kubernetes drain checklist"
export const DRAINS_BODY = "Drain kubernetes nodes and check the deployment health endpoint before any rollout.\n"
export const KUBERNETES_PROMPT = "how do we handle kubernetes rollouts here"

export interface Fixture {
  readonly repo: GitMemoryRepo
  readonly context: MemoryIdentityContext
}

export async function fixture(
  tempDirs: string[],
  extraSeedFiles: readonly { relativePath: string; content: string }[] = [],
): Promise<Fixture> {
  const dir = realpathSync.native(await mkdtemp(join(tmpdir(), "memory-recall-")))
  tempDirs.push(dir)
  const repo = new GitMemoryRepo({ dir: join(dir, "repo"), agentId: IDENTITY })
  await repo.init({
    seedFiles: [
      {
        relativePath: "system/persona.md",
        content: "---\ndescription: Persona\n---\nsystem text\n",
      },
      {
        relativePath: ROLLOUTS_PATH,
        content: `---\ndescription: ${ROLLOUTS_DESCRIPTION}\n---\n${ROLLOUTS_BODY}`,
      },
      ...extraSeedFiles,
    ],
  })
  const identityPaths = buildIdentityPaths(join(dir, "memory"), IDENTITY)
  return { repo, context: { identity: IDENTITY, identityPaths, durableRoot: identityPaths.root } }
}

/** omo `memorySettings(overrides)`이다. 키는 omo.json `memory`와 같은 snake_case이다. */
export function memorySettings(memory: Record<string, unknown> = {}): MemorySettings {
  return readSettings({ memory }, (problem) => {
    throw new Error(problem)
  }).memory
}

export type SessionMessage = Record<string, unknown>

export function userMessage(id: string, text: string, metadata?: Record<string, unknown>): SessionMessage {
  return { type: "user", id, text, time: { created: 0 }, ...(metadata === undefined ? {} : { metadata }) }
}

export function assistantMessage(id: string, text: string): SessionMessage {
  return { type: "assistant", id, content: [{ type: "text", text }], time: { created: 0 } }
}

/** 도구 하나를 부른 assistant 메시지이다. opencode tool 조각(`state.input`, `state.content`, `state.metadata`)이다. */
export function toolMessage(
  id: string,
  input: Record<string, unknown>,
  result?: { readonly text?: string; readonly metadata?: Record<string, unknown> },
): SessionMessage {
  const state =
    result === undefined
      ? { status: "running", input, metadata: {} }
      : {
          status: "completed",
          input,
          content: [{ type: "text", text: result.text ?? "" }],
          ...(result.metadata === undefined ? {} : { metadata: result.metadata }),
        }
  return {
    type: "assistant",
    id,
    content: [{ type: "tool", id: `call-${id}`, name: "read", state, time: { created: 0 } }],
    time: { created: 0 },
  }
}

export function syntheticMessage(id: string, text: string): SessionMessage {
  return { type: "synthetic", id, text, time: { created: 0 } }
}

/** 세션별 메시지를 돌려주는 가짜 `session.context`이다. omo `eventContext`의 자리이다. */
export function fakeSessions() {
  const host = createFakeServerContext()
  return {
    reader: host.context.session as RecallSessionReader,
    set(messages: readonly SessionMessage[], sessionId = SESSION_ID): void {
      host.setMessages(sessionId, messages as never)
    },
  }
}
