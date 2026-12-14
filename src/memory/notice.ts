// senpi omo-senpi `components/memory/prompt-notice.ts`(`renderMemoryNotice`), `wiring-notice-inputs.ts`(`resolveAgreementsNotice`),
// `prompt.ts`의 notice 메시지(oh-my-openagent ceec5ecc4b)를 옮겼다.
// 바꾼 점:
// - senpi는 `before_agent_start`에서 watermark를 읽고 notice를 숨은 custom 메시지로 세션 기록에 남긴다. opencode에서는 `prompt` 훅이
//   watermark를 읽고 notice 텍스트를 그 사용자 메시지의 메타데이터에 남긴다(메시지와 함께 저장됨). `context` 훅은 표시가 있는
//   사용자 메시지마다 그 바로 뒤에 숨은 사용자 메시지로 notice를 넣는다. 그래서 모델은 senpi처럼 그 턴과 뒤의 요청에서 같은 자리에
//   notice를 보고, 압축으로 그 메시지가 빠지면 notice도 빠진다.
// - senpi는 새로 표시된 항목마다 사람에게만 보이는 세션 항목(`agreement-notice.ts`)을 남긴다. opencode에는 그런 항목이 없어 같은 내용을 TUI 경고
//   알림으로 보인다(오너 결정 D3). 알림은 저장되지 않아 나중에 연 TUI에는 보이지 않는다.
// - notice의 다른 줄(압축된 메시지 수, nudge, soul, pin 뒤 변경, 만료)은 그 기능이 이 플러그인에 없어서 넣지 않는다. agreements 줄만 있다.
import { join } from "node:path"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"
import { consumeAgreementsNoticeDelta } from "./core/agreements/notice-watermark"
import type { AgreementItem } from "./core/agreements/types"
import { existsSync } from "./core/fs/resilient"
import { GitMemoryRepo } from "./core/git/repo"
import type { MemorySettings } from "../options.ts"
import type { MemorySessions } from "./sessions.ts"
import type { Notice } from "../goal/notice.ts"

export const MEMORY_NOTICE_MARK = "omo.memory.notice"
export const MEMORY_AGREEMENT_METADATA_TOKEN = "Agreement NEEDS-HUMAN"

export function renderMemoryNotice(flaggedAgreements: readonly AgreementItem[]): string | undefined {
  const lines = flaggedAgreements.map(
    (item) =>
      `- ${MEMORY_AGREEMENT_METADATA_TOKEN} (broken x${item.n}): "${item.text}" Do not break it again this session; if the task needs it, stop and ask your person.`,
  )
  if (lines.length === 0) return undefined
  return ["<memory_notice>", ...lines, "</memory_notice>"].join("\n")
}

/** senpi `agreement-notice.ts`의 `renderAgreementFlaggedEntry`와 같은 제목과 줄이다. */
export function flaggedNotice(item: AgreementItem): Notice {
  return {
    variant: "warning",
    title: "Agreement · keeps being broken",
    message: [
      `"${item.text}" was broken ${item.n} times.`,
      `/agreements ack ${item.id} resets it; /agreements drop ${item.id} removes it.`,
      `${item.id} · ${item.by === "human" ? "written by you" : "learned by the agent"}`,
    ].join("\n"),
  }
}

export function createMemoryNotice(deps: {
  readonly sessions: Pick<MemorySessions, "get">
  readonly settings: Pick<MemorySettings, "agreements">
  readonly log: (message: string) => void
  readonly notify: (sessionID: string, notice: Notice) => Promise<void>
}) {
  return {
    /** 새로 needs-human이 된 항목을 한 번만 읽고(watermark를 소비한다), 있으면 이 사용자 메시지에 notice를 남긴다. */
    async prompt(event: Pick<SessionPrompt, "sessionID" | "metadata">): Promise<void> {
      if (!deps.settings.agreements.enabled) return
      const session = await deps.sessions.get(event.sessionID)
      if (session === undefined || !existsSync(join(session.paths.repo, ".git"))) return
      const repo = new GitMemoryRepo({ dir: session.paths.repo, agentId: session.identity })
      const flagged = await consumeAgreementsNoticeDelta(repo, {
        noticesDir: session.paths.notices,
        locksDir: session.paths.locks,
        onWarn: (message, detail) => deps.log(`${message} ${String(detail)}`),
      })
      const notice = renderMemoryNotice(flagged)
      if (notice !== undefined) event.metadata = { ...event.metadata, [MEMORY_NOTICE_MARK]: notice }
      for (const item of flagged) await deps.notify(event.sessionID, flaggedNotice(item))
    },
    context(event: Pick<SessionContext, "messages">): void {
      for (let index = 0; index < event.messages.length; index++) {
        const notice = event.messages[index]!.metadata?.[MEMORY_NOTICE_MARK]
        if (typeof notice !== "string") continue
        event.messages.splice(index + 1, 0, { role: "user", content: [{ type: "text", text: notice }] })
        index++
      }
    },
  }
}
