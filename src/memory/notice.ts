// senpi omo-senpi `components/memory/prompt-notice.ts`(`renderMemoryNotice`), `wiring-notice-inputs.ts`(`resolveAgreementsNotice`),
// `prompt.ts`의 notice 메시지(oh-my-openagent ceec5ecc4b)를 옮겼다.
// 바꾼 점:
// - senpi는 `before_agent_start`에서 notice 입력을 읽고 notice를 숨은 custom 메시지로 세션 기록에 남긴다. opencode에서는 `prompt` 훅이
//   입력을 읽고 notice 텍스트를 그 사용자 메시지의 메타데이터에 남긴다(메시지와 함께 저장됨). `context` 훅은 표시가 있는
//   사용자 메시지마다 그 바로 뒤에 숨은 사용자 메시지로 notice를 넣는다. 그래서 모델은 senpi처럼 그 턴과 뒤의 요청에서 같은 자리에
//   notice를 보고, 압축으로 그 메시지가 빠지면 notice도 빠진다. 사용자 메시지 없이 실행되는 요청(합성 메시지)에는 notice를 만들지 않고,
//   그동안의 변경과 만료는 다음 사용자 메시지의 notice에 나온다.
// - senpi는 새로 표시된 항목마다 사람에게만 보이는 세션 항목(`agreement-notice.ts`)을 남긴다. opencode에는 그런 항목이 없어 같은 내용을 TUI 경고
//   알림으로 보인다(오너 결정 D3). 알림은 저장되지 않아 나중에 연 TUI에는 보이지 않는다.
// - 압축된 메시지 수 줄은 senpi처럼 맨 앞 줄이다. senpi는 매 턴 가지를 읽어 센다. opencode에서는 `recall-compacted.ts`가 압축마다
//   본 메시지 ID로 쌓은 수를 읽는다. 그 수를 확정할 수 없으면(플러그인 전의 압축 등) 0일 때처럼 줄을 뺀다. 수를 주는 쪽이 연결되지
//   않았으면 줄도 없다. 수는 현재 요청에서만 넣는다. fork가 복사한 과거 notice에서 그 수를 다시 보내지 않는다.
// - 주 요청에서 사용자 메시지의 recall metadata와 저장된 도구 경계 블록을 원래 위치에 다시 넣는다.
// - soul 줄은 senpi `wiring-notice-inputs.ts` `resolveSoulNotice`처럼 memory-core `consumeSoulNoticeDelta`(reflection이 soul 파일을
//   바꾼 커밋)를 읽는다.
import { join } from "node:path"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"
import { consumeAgreementsNoticeDelta } from "./core/agreements/notice-watermark"
import { consumeSoulNoticeDelta } from "./core/soul/watermark"
import type { AgreementItem } from "./core/agreements/types"
import { existsSync } from "./core/fs/resilient"
import { GitMemoryRepo } from "./core/git/repo"
import type { MemorySettings } from "../options.ts"
import type { MemorySessions } from "./sessions.ts"
import type { Notice } from "../goal/notice.ts"
import { renderExpiredLine, renderProjectedChangesLine, type ProjectionTurn } from "./projection.ts"
import { RECALL_CUSTOM_TYPE } from "./recall-notice"
import type { RequestRecall } from "./kibitzer/delivery"

export const MEMORY_NOTICE_MARK = "omo.memory.notice"
export const MEMORY_NUDGE_METADATA_TOKEN = "user turns since your last memory save"
export const MEMORY_SOUL_METADATA_TOKEN = "Soul updated by"
export const MEMORY_AGREEMENT_METADATA_TOKEN = "Agreement NEEDS-HUMAN"

export interface MemoryNoticeInputs {
  /** 마지막 압축이 문맥에서 뺀 메시지 수이다. 0이거나 확정할 수 없으면(undefined) 줄을 뺀다. */
  readonly compactedMessageCount?: number | undefined
  readonly nudgeTurns: number | undefined
  readonly soulNotice: { readonly sha: string } | undefined
  readonly turn: ProjectionTurn | undefined
  readonly flaggedAgreements: readonly AgreementItem[]
}

const COMPACTED_SUFFIX = " earlier messages were compacted out of the live context; what still matters from them arrives on its own as <recalled-memory> blocks"
const compactedLine = (count: number | undefined) => count === undefined || count === 0 ? undefined : `- ${count}${COMPACTED_SUFFIX}`

/** 이 세션의 상태에 대한 줄만 넣는다. 줄이 없으면 notice도 없다. 줄 순서는 senpi와 같다. */
export function renderMemoryNotice(inputs: MemoryNoticeInputs): string | undefined {
  const { compactedMessageCount, nudgeTurns, soulNotice, turn, flaggedAgreements } = inputs
  const count = compactedLine(compactedMessageCount)
  const lines = [
    ...(count === undefined ? [] : [count]),
    ...(nudgeTurns === undefined ? [] : [`- ${nudgeTurns} ${MEMORY_NUDGE_METADATA_TOKEN}. Save durable facts now, or decide nothing qualifies.`]),
    ...(soulNotice === undefined
      ? []
      : [`- ${MEMORY_SOUL_METADATA_TOKEN} reflection ${soulNotice.sha.slice(0, 7)} since your last run`]),
    ...(turn?.changes === undefined ? [] : [renderProjectedChangesLine(turn.changes, turn.revision)]),
    ...(turn === undefined || turn.expired.length === 0 ? [] : [renderExpiredLine(turn.expired)]),
    ...flaggedAgreements.map(
      (item) =>
        `- ${MEMORY_AGREEMENT_METADATA_TOKEN} (broken x${item.n}): "${item.text}" Do not break it again this session; if the task needs it, stop and ask your person.`,
    ),
  ]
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
  readonly projection: { readonly advance: (sessionID: string) => Promise<ProjectionTurn | undefined> }
  readonly nudge: { readonly nudgeTurns: (repo: GitMemoryRepo, sessionID: SessionPrompt["sessionID"], identity: string) => Promise<number | undefined> }
  readonly log: (message: string) => void
  readonly warn: (error: unknown) => void
  readonly notify: (sessionID: string, notice: Notice) => Promise<void>
}) {
  // senpi `noticeInput`: 입력 하나가 실패하면 경고만 남기고 그 입력 없이 notice를 만든다.
  const input = async <T>(read: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await read()
    } catch (error) {
      deps.warn(error)
      return undefined
    }
  }

  return {
    /** pin을 진행하고 nudge와 새 needs-human 항목을 읽어(watermark를 소비한다), 줄이 있으면 이 사용자 메시지에 notice를 남긴다. */
    async prompt(event: Pick<SessionPrompt, "sessionID" | "metadata">): Promise<void> {
      const session = await deps.sessions.get(event.sessionID)
      if (session === undefined) return
      // senpi처럼 projection을 읽지 못하면 notice 없이 보낸다.
      const turn = await deps.projection.advance(event.sessionID)
      if (turn === undefined) return
      const repo = new GitMemoryRepo({ dir: session.paths.repo, agentId: session.identity })
      // senpi처럼 repo가 아직 없어도(첫 저장 전) nudge를 센다. 그때 HEAD는 null이고 마지막 저장 turn은 0이다.
      const nudgeTurns = await input(() => deps.nudge.nudgeTurns(repo, event.sessionID, session.identity))
      const hasRepo = existsSync(join(repo.dir, ".git"))
      const watermark = {
        noticesDir: session.paths.notices,
        locksDir: session.paths.locks,
        onWarn: (message: string, detail?: unknown) => deps.log(`${message} ${String(detail)}`),
      }
      const soulNotice = hasRepo ? await input(() => consumeSoulNoticeDelta(repo, watermark)) : undefined
      const flagged =
        hasRepo && deps.settings.agreements.enabled
          ? ((await input(() =>
              consumeAgreementsNoticeDelta(repo, {
                noticesDir: session.paths.notices,
                locksDir: session.paths.locks,
                onWarn: (message, detail) => deps.log(`${message} ${String(detail)}`),
              }),
            )) ?? [])
          : []
      const notice = renderMemoryNotice({ nudgeTurns, soulNotice, turn, flaggedAgreements: flagged })
      if (notice !== undefined) event.metadata = { ...event.metadata, [MEMORY_NOTICE_MARK]: notice }
      for (const item of flagged) await deps.notify(event.sessionID, flaggedNotice(item))
    },
    context(event: Pick<SessionContext, "messages">, recall?: RequestRecall, count?: number): void {
      const latestUser = event.messages.findLast(message => message.role === "user")
      for (let index = 0; index < event.messages.length; index++) {
        const message = event.messages[index]!
        const block = recall !== undefined && message.role === "user" && !recall.withheld.has(message) ? message.metadata?.[RECALL_CUSTOM_TYPE] : undefined
        if (typeof block === "string") event.messages.splice(++index, 0, hiddenUser(block))
        const notice = contextNotice(message.metadata?.[MEMORY_NOTICE_MARK], message === latestUser ? compactedLine(count) : undefined)
        if (notice !== undefined) event.messages.splice(++index, 0, hiddenUser(notice))
        for (const text of recall?.blocks.get(message) ?? []) event.messages.splice(++index, 0, hiddenUser(text))
      }
    },
  }
}

function contextNotice(stored: unknown, count: string | undefined): string | undefined {
  if (typeof stored !== "string" && count === undefined) return undefined
  // 이전 플러그인이 저장한 수 줄은 fork와 같은 세션의 후속 요청에도 남을 수 있다.
  if (typeof stored === "string" && count === undefined && !stored.includes(COMPACTED_SUFFIX)) return stored
  const lines = typeof stored === "string"
    ? stored.split("\n").slice(1, -1).filter(line => !line.endsWith(COMPACTED_SUFFIX) || !/^- \d+$/.test(line.slice(0, -COMPACTED_SUFFIX.length)))
    : []
  if (count !== undefined) lines.unshift(count)
  return lines.length === 0 ? undefined : ["<memory_notice>", ...lines, "</memory_notice>"].join("\n")
}

function hiddenUser(text: string): SessionContext["messages"][number] {
  return { role: "user", content: [{ type: "text", text }] }
}
