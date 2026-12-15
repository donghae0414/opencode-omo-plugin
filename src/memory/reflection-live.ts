// senpi omo-senpi `components/memory/wiring-reflection-live.ts`(oh-my-openagent ceec5ecc4b)의 live 세션, bind 때의 완료 기록 전달,
// health·park 알림을 이식했다.
// oh-my-openagent 4cda6c98f2까지의 수정(469fed88d5, 32dd432e43)을 반영했다.
// 바꾼 점:
// - 오너 결정 B3-Q6: senpi `appendEntry`(세션 기록의 사람용 항목)와 `registerEntryRenderer` 대신, 등록한 renderer가 그리는 항목을
//   그 자리에서 TUI toast로 보낸다(`worker/notice-box.ts`). omo에서 renderer가 없는 항목(launched, 빈 실행·실패 완료, summary)은
//   그리지 않으므로 toast도 없다. senpi `ui.notify`도 toast이다. 나중에 연 TUI와 세션 기록에는 남지 않는다.
// - live 세션: senpi는 `session_start`에서 bind한다. opencode에는 그 이벤트가 없으므로 이 프로세스에서 세션의 사용자 프롬프트를 받을
//   때 bind한다. 마지막으로 bind한 세션이 live 세션이다(omo와 같음).
// - footer 상태 줄, rpc bridge, sync 상태 알림은 이 번들의 범위가 아니다.
import { join } from "node:path"

import type { Notice } from "../goal/notice.ts"
import type { ComponentLogger } from "./component-logger"
import type { MemoryIdentityContext } from "./context"
import { createOncePerSessionGuard } from "./once-per-session"
import { consumePendingReflectionCompletions } from "./worker/completion-delivery"
import type { ReflectionCompletionApi, ReflectionLiveSession } from "./worker/completion-contracts"
import { registerReflectionCompletionRenderer } from "./worker/completion-renderers"
import type { EntryRenderer } from "./worker/entry-renderers"
import { emitReflectionHealthAlert } from "./worker/health-alert"
import { describeReflectionLauncher } from "./worker/launcher-identity"
import { noticeToast } from "./worker/notice-box"
import { emitReflectionParkAlert } from "./worker/park-alert"

export interface MemoryReflectionLive {
  currentSession(): ReflectionLiveSession | undefined
  /** 세션을 live로 만들고, 그 identity의 남은 완료 기록과 health·park 알림을 보낸다(omo `bind`). */
  bind(sessionId: string, identity: MemoryIdentityContext): Promise<void>
  /** 세션이 끝나면 live에서 뺀다(omo `retire`). */
  retire(sessionId: string): void
  /** live 세션이 아닌 세션에 항목 하나를 보낸다(soul 알림). */
  completionApi(sessionId: string): ReflectionCompletionApi
}

export function createMemoryReflectionLive(input: {
  readonly notify: (sessionID: string, notice: Notice) => Promise<void>
  readonly logger?: ComponentLogger
  readonly now?: () => number
}): MemoryReflectionLive {
  const renderers = new Map<string, EntryRenderer<unknown>>()
  const healthAlertOnce = createOncePerSessionGuard()
  const liveSession: { current?: ReflectionLiveSession } = {}

  const completionApi = (sessionId: string): ReflectionCompletionApi => ({
    appendEntry: (customType, data) => {
      const spec = renderers.get(customType)?.({ data })
      if (spec !== undefined) void input.notify(sessionId, noticeToast(spec))
    },
    registerEntryRenderer: (customType, renderer) => {
      renderers.set(customType, renderer as EntryRenderer<unknown>)
    },
  })

  return {
    currentSession: () => liveSession.current,
    completionApi,
    async bind(sessionId, identity): Promise<void> {
      const api = completionApi(sessionId)
      registerReflectionCompletionRenderer(api)
      liveSession.current = {
        sessionId,
        api,
        identityContext: identity,
        ui: {
          notify: (message, level) =>
            void input.notify(sessionId, { variant: level === "info" ? "info" : "warning", title: "memory reflection", message }),
        },
        ...(input.logger === undefined ? {} : { logger: input.logger }),
      }
      try {
        await drainCompletions(identity, liveSession.current, {
          healthAlertOnce,
          currentLauncher: describeReflectionLauncher({ env: process.env, execPath: process.execPath, pid: process.pid, sessionId }),
          now: (input.now ?? Date.now)(),
        })
      } catch (error) {
        input.logger?.warn("memory reflection completion drain failed", { error: describe(error) })
      }
    },
    retire(sessionId): void {
      if (liveSession.current?.sessionId === sessionId) liveSession.current = undefined
    },
  }
}

async function drainCompletions(
  identity: MemoryIdentityContext,
  liveSession: ReflectionLiveSession,
  context: {
    readonly healthAlertOnce: (key: string) => boolean
    readonly currentLauncher: ReturnType<typeof describeReflectionLauncher>
    readonly now: number
  },
): Promise<void> {
  const completionsDir = join(identity.identityPaths.reflection, "completions")
  const consumed = await consumePendingReflectionCompletions(completionsDir, identity.identity, liveSession, context.now)
  await emitReflectionHealthAlert(completionsDir, identity.identity, liveSession, context.healthAlertOnce, {
    observedRunIds: consumed.map((record) => record.runId),
    currentLauncher: context.currentLauncher,
    now: context.now,
  })
  await emitReflectionParkAlert(identity.identityPaths.reflection, identity.identity, liveSession, context.healthAlertOnce)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
