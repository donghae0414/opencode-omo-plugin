// senpi omo-senpi `components/memory/journal-wiring.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 세션마다의 transcript journal(`<identity runtime>/transcripts/<sessionId>/`)에 대화를 reconcile한다. 줄 모양과 중복 제거는
// memory-core(`projectTranscriptEntries`, `source_line_id` 키)에 있다.
// 바꾼 점:
// - senpi branch 항목 대신 opencode `session.context`의 메시지를 `transcript.ts`의 projection으로 바꾸어 넣는다. memory가 넣는
//   숨은 메시지(synthetic, system)는 `transcript.ts`가 이미 뺀다(omo `EXCLUDED_CUSTOM_TYPES`와 같은 목적).
// - 이벤트 등록(`session_start`, `agent_settled`)은 `register.ts`가 한다. opencode에는 `session_start`가 없으므로 세션을 처음
//   바인딩할 때, `experimental.idle`, `compaction` 훅에서 reconcile한다. `session.context`는 마지막 압축 뒤의 메시지만 주므로
//   압축 직전에도 reconcile해서 압축 전 줄을 남긴다.
import { join } from "node:path"

import { JournalLockTimeoutError } from "./core/journal/lock"
import { TranscriptJournal, type AppendResult } from "./core/journal/store"
import type { MemoryIdentityPaths } from "./core/identity/layout"
import type { ComponentLogger } from "./component-logger"
import { createJournalResidency } from "./journal-residency"
import { transcriptProjections } from "./transcript.ts"

export interface MemoryJournalWiringOptions {
  readonly identityPaths: MemoryIdentityPaths
  readonly createJournal?: (journalDir: string) => TranscriptJournal
  readonly now?: () => number
  readonly logger?: ComponentLogger
}

export interface MemoryJournalWiring {
  journalFor(sessionId: string): TranscriptJournal
  /** 세션이 끝나면 캐시한 transcript를 놓는다. 디스크의 journal은 남는다. */
  release(sessionId: string): void
  /** opencode `session.context`의 메시지를 그 세션의 journal에 reconcile한다. */
  reconcileSession(sessionId: string, messages: readonly unknown[], signal?: AbortSignal): Promise<AppendResult>
}

const NOOP_APPEND: AppendResult = { appended: 0, skipped: 0 }

function isJournalLockFailure(error: unknown): boolean {
  if (error instanceof JournalLockTimeoutError) return true
  if (error instanceof Error && "code" in error && error.code === "EEXIST") return true
  return false
}

export function createMemoryJournalWiring(options: MemoryJournalWiringOptions): MemoryJournalWiring {
  const createJournal =
    options.createJournal ??
    ((journalDir: string) =>
      new TranscriptJournal({
        journalDir,
        warn: (message, fields) => options.logger?.warn(message, { ...fields }),
      }))
  const residency = createJournalResidency(
    (sessionId) => createJournal(join(options.identityPaths.transcripts, sessionId)),
    options.now ?? Date.now,
  )
  const journalFor = residency.journalFor

  async function reconcileSession(sessionId: string, messages: readonly unknown[], signal?: AbortSignal): Promise<AppendResult> {
    try {
      return await journalFor(sessionId).reconcile(transcriptProjections(messages), signal)
    } catch (error: unknown) {
      // A contended journal lock is best-effort bookkeeping: the next settle or session_start
      // reconcile is idempotent (keyed by source_line_id), so degrade instead of surfacing an
      // extension error. Covers both the typed timeout and a mixed-version raw EEXIST.
      if (isJournalLockFailure(error)) {
        options.logger?.warn("transcript journal reconcile skipped: lock contention", {
          sessionId,
          error: String(error),
        })
        return NOOP_APPEND
      }
      throw error
    }
  }

  return { journalFor, release: residency.release, reconcileSession }
}
