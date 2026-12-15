// omo 원본 omo-senpi `components/memory/dream-trigger-fire.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: omo는 dream 선택을 memory 명령 sidecar 번들(`commands/runtime-loader.ts`)에서 늦게 불러온다. 이 플러그인은 번들을
// 나누지 않으므로 같은 모듈을 동적 import로 부른다. 동작은 같다.
import type { CapturedConversation, DreamOrigin } from "./core/reflection/machine"

import type { LoadedConversation } from "./dream-selector"
import { evaluateDreamGates, readLastDreamAtMs, type DreamTriggerSettings } from "./dream-trigger-gates"
import type { DreamFireOutcome, DreamTriggerSession, ManualDreamRequest } from "./dream-trigger"

export async function fireDream(input: {
  readonly session: DreamTriggerSession
  readonly origin: DreamOrigin
  readonly settings: DreamTriggerSettings
  readonly request: ManualDreamRequest & {
    readonly signal?: AbortSignal
    readonly deadlineAt?: number
  }
  readonly now: () => number
  readonly isStopping?: () => boolean
  readonly warnLaunchFailure: (error: unknown) => void
  readonly loadConversations?: (transcriptsDir: string) => Promise<readonly LoadedConversation[]>
  /** dream 선택이다. memory 명령 sidecar에 들어 있고, fire가 필요로 할 때만 불러온다. */
  readonly loadSelection?: () => Promise<DreamSelectionModule>
}): Promise<DreamFireOutcome> {
  const { session, origin, settings, request, now } = input
  const shouldLoadConversations = origin !== "pressure" && request.conversationIds === undefined
  const loadSelection = input.loadSelection ?? loadDreamSelection
  const loadConversations =
    input.loadConversations ??
    (async (transcriptsDir: string) =>
      (await loadSelection()).loadConversations(transcriptsDir, Math.max(settings.autoSelectMax * 4, 8)))
  let loadedConversations: readonly LoadedConversation[] | undefined
  const getLoadedConversations = async (): Promise<readonly LoadedConversation[]> => {
    loadedConversations ??= await loadConversations(session.identityPaths.transcripts)
    return loadedConversations
  }
  const expired = () => isAborted(request.signal) || (request.deadlineAt !== undefined && now() >= request.deadlineAt)
  const stopped = () => expired() || input.isStopping?.() === true
  if (stopped()) return { fired: false, rejection: "aborted" }
  const decision = await evaluateDreamGates(origin, settings, {
    nowMs: now(),
    lastDreamAtMs: () => readLastDreamAtMs(session.identityPaths.runtime),
    unreflectedBytes: async () => {
      if (!shouldLoadConversations) return 0
      return (await loadSelection()).computeUnreflectedVolumeFast({
        transcriptsDir: session.identityPaths.transcripts,
        currentConversationId: session.conversationId,
        autoSelectMax: settings.autoSelectMax,
        autoSelectMaxBytes: settings.autoSelectMaxChars,
        now: () => new Date(now()),
      })
    },
  })
  if (!decision.allowed) return { fired: false, rejection: decision.rejection }
  if (stopped()) return { fired: false, rejection: "aborted" }
  // pressure는 정상으로 끝난 turn마다 다시 확인한다(#15054). 이미 실행 중인 run이 먼저 끝나고 다음 turn이 다시 확인한다.
  // 그러므로 그 뒤에 대기시키면 불필요한 dream을 pending 자리에 합칠 뿐이다.
  if (origin === "pressure") {
    const reservation = await session.store.readState()
    if (reservation.active !== undefined || reservation.pending !== undefined)
      return { fired: false, rejection: "run_in_flight" }
  }
  const selected =
    origin === "pressure"
      ? []
      : request.conversationIds === undefined
        ? (await loadSelection()).selectLoadedConversations(
            await getLoadedConversations(),
            {
              transcriptsDir: session.identityPaths.transcripts,
              currentConversationId: session.conversationId,
              autoSelectMax: settings.autoSelectMax,
              autoSelectMaxBytes: settings.autoSelectMaxChars,
              now: () => new Date(now()),
            },
            { ...(request.focus === undefined ? {} : { focus: request.focus }) },
          ).conversationIds
        : request.conversationIds
  if (stopped()) return { fired: false, rejection: "aborted" }
  const conversationIds: string[] = []
  const snapshots: CapturedConversation[] = []
  for (const conversationId of selected) {
    if (stopped()) return { fired: false, rejection: "aborted" }
    let snapshot
    try {
      snapshot = await (await session.getJournal(conversationId)).captureReflectionSnapshot(request.signal)
    } catch (error) {
      if (stopped()) return { fired: false, rejection: "aborted" }
      throw error
    }
    if (stopped()) return { fired: false, rejection: "aborted" }
    if (snapshot === null) continue
    conversationIds.push(conversationId)
    snapshots.push({ conversationId, snapshot })
  }
  if (origin !== "pressure" && conversationIds.length === 0)
    return { fired: false, rejection: "no_unreflected_content" }
  if (stopped()) return { fired: false, rejection: "aborted" }
  let result
  try {
    result = await session.store.tryReserve(
      {
        trigger: "dream",
        origin,
        conversationIds,
        snapshots,
        ...(request.focus === undefined ? {} : { focus: request.focus }),
        ...(request.targetDoc === undefined ? {} : { targetDoc: request.targetDoc }),
      },
      request.signal,
    )
  } catch (error) {
    if (stopped()) return { fired: false, rejection: "aborted" }
    throw error
  }
  if (input.isStopping?.() === true) {
    if (result.status === "active") await session.store.complete(result.run.runId, "failed", { deferPending: true })
    return { fired: false, rejection: "aborted" }
  }
  if (expired()) return { fired: false, rejection: "aborted" }
  if (result.status === "parked") return { fired: false, rejection: "parked" }
  if (result.status === "active") {
    try {
      session.launch(result.run)
    } catch (error: unknown) {
      input.warnLaunchFailure(error)
    }
  }
  return { fired: true, runId: result.run.runId, status: result.status }
}

/** drain signal을 실시간으로 읽는다. AbortSignal.aborted는 외부에서 바뀌므로 타입을 좁히지 않는다. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/** omo `commands/runtime-loader.ts`의 `DreamSelectionRuntimeModule`이다. */
export type DreamSelectionModule = Pick<
  typeof import("./dream-selector"),
  "computeUnreflectedVolumeFast" | "loadConversations" | "selectLoadedConversations"
>

const loadDreamSelection = (): Promise<DreamSelectionModule> => import("./dream-selector")
