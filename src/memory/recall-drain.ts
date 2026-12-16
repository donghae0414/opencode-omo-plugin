// senpi omo-senpi `components/memory/recall-drain.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// Delivery half of the kibitzer recall channel. before_agent_start drains the pending
// file the sidecar's delivery wrote and injects one hidden omo-kibitzer:recall message.
// Fail-open: an unreadable ledger or a failed visible trace never suppresses a nudge the
// sidecar already paid for.
//
// 바꾼 점:
// - omo는 `before_agent_start`(입력이 실제로 시작할 때)에서 대기열을 비운다. opencode `session.prompt` 훅은 입력 접수 전이라
//   그 입력이 시작하지 않을 수 있다. 그래서 그 훅은 대기 힌트를 엿보기만 하고(`kibitzer/delivery.ts` `prompt`) 사용자 메시지 metadata에
//   블록과 경로를 남긴다. 대기열은 이 drain이 주 요청을 준비할 때만 비운다. 그 요청으로 시작한 입력이 엿본 힌트를 꺼내면 그 블록을
//   쓰고, 꺼낼 힌트가 없으면 블록을 넣지 않는다. 남은 힌트는 요청의 마지막 메시지 뒤에 넣는다.
// - `notice.ts`는 주 요청마다 저장된 블록을 원래 위치에 숨은 사용자 메시지로 넣는다.
//   preview, title, generate, compaction 요청은 대기열을 읽거나 비우지 않는다(오너 결정 Q7).
// - 시점은 omo와 같다. pending 파일은 블록을 만들기 전에 읽으면서 지우고(`take`), ledger는 블록을 만든 뒤, provider가 받기 전에
//   적는다. ledger에 적었다고 provider가 받았다는 뜻은 아니다(오너 결정 Q7).
// - senpi는 renderer를 등록하고 `appendEntry`로 사람에게 보이는 항목(`NUDGED_ENTRY_TYPE`)을 남긴다. 그 항목 이름과 renderer는
//   kibitzer 쪽(`kibitzer/notice.ts`)에 있으므로, 여기서는 같은 record를 `trace` 포트로 넘긴다. 연결 코드가 그것을 toast로 보인다
//   (오너 결정 Q9). `RECALL_CUSTOM_TYPE`과 옛 `omo-memorian:*` 이름의 renderer 등록은 없다. opencode에는 senpi가 저장한 그 항목이
//   없다. `recall-notice.ts`의 renderer는 옮겨 두었다.
// - senpi는 hook ctx에서 세션을 읽는다. 여기서는 prompt 이벤트의 세션 ID를 쓴다. 세션 내용은 읽지 않는다(omo도 내용을 쓰지 않음).
import type { SessionPrompt } from "@opencode/plugin/promise/session"

import type { MemorySettings } from "../options.ts"
import type { ComponentLogger } from "./component-logger"
import type { MemoryIdentityContext } from "./context"
import type { RecallLedger } from "./core/recall/ledger"
import type { RecallNudge } from "./core/recall/gate"
import { renderNudgeBlock } from "./core/recall/render"
import { RECALL_CUSTOM_TYPE } from "./recall-notice"

/** The pending handoff delivery writes and this turn drains; `take` is read-and-delete. */
export interface PendingNudgesPort {
  take(sessionId: string): Promise<RecallNudge[]>
}

/** omo `KibitzerNudgedRecord`(`kibitzer/notice.ts`)와 같은 모양이다. 사람에게 보이는 흔적의 record이다. */
export interface RecallNudgedTrace {
  readonly version: 1
  readonly nudges: readonly { readonly path: string; readonly hint: string }[]
  readonly via: "prompt"
}

export interface RecallDrainOptions {
  readonly resolveContext: (sessionId: string) => MemoryIdentityContext | undefined
  readonly resolveSettings: () => MemorySettings
  readonly env: Record<string, string | undefined>
  readonly ledgerFor: (context: MemoryIdentityContext) => RecallLedger
  readonly pendingFor: (context: MemoryIdentityContext) => PendingNudgesPort
  readonly drainQueued?: (sessionId: string, context: MemoryIdentityContext) => RecallNudge[]
  /** senpi `pi.appendEntry(NUDGED_ENTRY_TYPE, record)`의 자리이다. 던져도 힌트는 전달된다. */
  readonly trace?: (sessionId: string, record: RecallNudgedTrace) => void
  readonly logger?: ComponentLogger
}

export interface RecallDrain {
  /** 주 요청을 조합하기 전에 대기열을 비운다. 꺼낸 힌트를 돌려주고 블록을 임시 metadata에 남긴다. */
  prompt(event: Pick<SessionPrompt, "sessionID" | "metadata">): Promise<readonly RecallNudge[]>
}

// A memory worker child must never receive recall hints: it reasons ABOUT memory, and an injected
// hint would both pollute its transcript and re-enter memory on the next extraction pass. The
// reflection and facts sentinels are here for the sharper reason: those children must not judge
// or consume the hints produced by the Kibitzer sidecar.
const CHILD_SENTINELS = ["SENPI_MEMORY_REFLECTION", "SENPI_MEMORY_FACTS"] as const

/**
 * Provenance recorded next to a surfaced path. The ledger keys on the path alone - the hash exists
 * so a reader can tell a Kibitzer-delivered hint from a lexically matched one. The value predates
 * the resident sidecar and stays as it is: stored ledgers carry it.
 */
export const GATE_SURFACE_HASH = "kibitzer-gate"

export function createRecallDrain(options: RecallDrainOptions): RecallDrain {
  /** Drain the pending nudges for this turn. Returns undefined when there is nothing to say. */
  async function inject(sessionId: string): Promise<RecallInjection | undefined> {
    if (CHILD_SENTINELS.some((sentinel) => options.env[sentinel] === "1")) return undefined
    const context = options.resolveContext(sessionId)
    if (context === undefined) return undefined
    if (resolveAgentRecallSettings(options.resolveSettings(), context.identity).enabled === false) return undefined
    let fromFile: RecallNudge[] = []
    try {
      fromFile = await options.pendingFor(context).take(sessionId)
    } catch (error) {
      options.logger?.warn("omo-senpi memory recall pending take skipped", {
        sessionId,
        error: describe(error),
      })
    }
    let fromQueue: RecallNudge[] = []
    try {
      fromQueue = options.drainQueued?.(sessionId, context) ?? []
    } catch (error) {
      options.logger?.warn("omo-senpi memory recall queued drain skipped", {
        sessionId,
        error: describe(error),
      })
    }
    const nudges = dedupeByPath([...fromQueue, ...fromFile])
    if (nudges.length === 0) return undefined

    // Composed BEFORE any bookkeeping: marking is advisory, so its failure must never consume or
    // suppress a nudge the sidecar already paid for.
    const injection: RecallInjection = {
      content: nudges.map(renderNudgeBlock).join("\n"),
      paths: nudges.map((nudge) => nudge.path),
      nudges,
      sessionId,
    }

    try {
      await options.ledgerFor(context).markSurfaced(
        sessionId,
        nudges.map((nudge) => ({ path: nudge.path, hash: GATE_SURFACE_HASH })),
      )
    } catch (error) {
      // Fail-open: an unrecorded path simply stays eligible for a later wake.
      options.logger?.warn("omo-senpi memory recall ledger mark skipped", {
        sessionId,
        error: describe(error),
      })
    }
    return injection
  }

  return {
    async prompt(event): Promise<readonly RecallNudge[]> {
      try {
        const injection = await inject(event.sessionID)
        if (injection === undefined) return []
        event.metadata = { ...event.metadata, [RECALL_CUSTOM_TYPE]: injection.content }
        try {
          // Visible half: the model-facing message is display:false, so without this entry the
          // user would see a memory-shaped answer with no trace of where it came from.
          options.trace?.(injection.sessionId, {
            version: 1,
            nudges: injection.nudges.map(({ path, hint }) => ({ path, hint })),
            via: "prompt",
          })
        } catch (error) {
          // Fail-open: the visible trace is bookkeeping - its failure must never suppress a
          // nudge the ledger already recorded as delivered.
          options.logger?.warn("omo-senpi memory recall trace entry skipped", { error: describe(error) })
        }
        return injection.nudges
      } catch (error) {
        // Read-only advice: any failure skips the injection and leaves the turn untouched.
        options.logger?.warn("omo-senpi memory recall skipped", { error: describe(error) })
        return []
      }
    },
  }
}

interface RecallInjection {
  readonly content: string
  readonly paths: readonly string[]
  readonly nudges: readonly RecallNudge[]
  readonly sessionId: string
}

function resolveAgentRecallSettings(settings: MemorySettings, agentId: string): { readonly enabled: boolean } {
  return { ...settings.recall, ...settings.agents[agentId]?.recall }
}

function dedupeByPath(nudges: readonly RecallNudge[]): RecallNudge[] {
  const seen = new Set<string>()
  return nudges.filter((nudge) => {
    if (seen.has(nudge.path)) return false
    seen.add(nudge.path)
    return true
  })
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
