// senpi omo-senpi `components/memory/nudge-wiring.ts`의 `nudgeTurns`, `latestSaveTurn`(oh-my-openagent ceec5ecc4b)를 옮겼다.
// 이 세션의 마지막 memory 쓰기 뒤에 user turn이 `memory.nudge.every_user_turns` 이상 쌓이면 그 수를 준다. `<memory_notice>`의 nudge 줄이다.
// 바꾼 점:
// - user turn 수는 senpi `omo-memory:accepted-turns` 세션 항목 대신 `ctx.storage`의 `memory-turns:<sessionID>`(Omo-Turn 트레일러와
//   같은 수)이다(Q23). senpi의 기준값 `sessionBaselineTurns`는 새 세션에서 늘 0이므로 따로 저장하지 않는다.
// - `prompt` 훅이 이번 사용자 메시지를 먼저 세므로 senpi의 `pendingTurn`(받았지만 아직 세지 않은 입력)은 없다.
// - 첫 검사의 세션 시작 시각은 senpi 세션 기록의 첫 시각 대신 opencode 세션의 생성 시각(`session.get`의 `time.created`)이다.
//   그 시각을 읽지 못하면 senpi에 시작 시각이 없을 때와 같게 `since` 없이 검사한다.
import type { SessionPrompt } from "@opencode/plugin/promise/session"
import type { GitMemoryRepo } from "./core/git/repo"

type SessionID = SessionPrompt["sessionID"]

// 검사는 사용자 메시지를 받는 중에 실행된다. git이 느리면 nudge를 빼고 메시지는 그대로 보낸다.
const NUDGE_GIT_TIMEOUT_MS = 5_000
// grep의 접두어 충돌로 정확한 조건에 맞지 않는 저장 커밋이 섞여도 찾을 수 있게 여유를 둔다.
const NUDGE_SCAN_LIMIT = 20
// senpi와 같다. 커밋 시각과 세션 시각의 시계 차이로 이 세션의 저장을 놓치지 않게 한다.
const SESSION_START_MARGIN_MS = 60 * 60 * 1000

export function createMemoryNudge(deps: {
  /** identity의 nudge 설정이다(omo `wiring.ts:151-157`의 `memory.agents.<id>.nudge` 덮어쓰기). */
  readonly settings: (identity: string) => { readonly enabled: boolean; readonly everyUserTurns: number }
  readonly userTurns: (sessionID: string) => Promise<number>
  readonly sessionStartedAtMs: (sessionID: SessionID) => Promise<number>
  readonly warn: (error: unknown) => void
}) {
  /** 세션마다 이미 읽은 HEAD와 그때까지의 마지막 저장 turn이다. 다음 검사는 그 HEAD 뒤의 커밋만 읽는다. */
  const scans = new Map<string, { readonly head: string; readonly savedTurn: number | undefined }>()

  const firstScanSince = async (sessionID: SessionID): Promise<{ readonly since?: Date }> => {
    try {
      return { since: new Date((await deps.sessionStartedAtMs(sessionID)) - SESSION_START_MARGIN_MS) }
    } catch (error) {
      deps.warn(error)
      return {}
    }
  }

  const latestSaveTurn = async (repo: GitMemoryRepo, sessionID: SessionID, head: string): Promise<number | undefined> => {
    const previous = scans.get(sessionID)
    if (previous?.head === head) return previous.savedTurn
    // 첫 검사는 세션 시작 뒤의 커밋만 읽는다. 이력이 길어도 timeout에 걸리지 않게 한다.
    const commits = await repo.log({
      grep: ["Omo-Writer: memory-tool", `Omo-Session: ${sessionID}`],
      limit: NUDGE_SCAN_LIMIT,
      timeoutMs: NUDGE_GIT_TIMEOUT_MS,
      ...(previous === undefined ? await firstScanSince(sessionID) : { range: `${previous.head}..${head}` }),
    })
    const save = commits.find(
      (commit) =>
        commit.trailers["Omo-Writer"] === "memory-tool" &&
        commit.trailers["Omo-Session"] === sessionID &&
        parseTurn(commit.trailers["Omo-Turn"]) !== undefined,
    )
    const savedTurn = save === undefined ? previous?.savedTurn : parseTurn(save.trailers["Omo-Turn"])
    scans.set(sessionID, { head, savedTurn })
    return savedTurn
  }

  return {
    async nudgeTurns(repo: GitMemoryRepo, sessionID: SessionID, identity: string): Promise<number | undefined> {
      const settings = deps.settings(identity)
      if (!settings.enabled) return undefined
      const head = await repo.head()
      const savedAt = (head === null ? undefined : await latestSaveTurn(repo, sessionID, head)) ?? 0
      const turns = (await deps.userTurns(sessionID)) - savedAt
      return turns >= settings.everyUserTurns ? turns : undefined
    },
    forget(sessionID: string): void {
      scans.delete(sessionID)
    },
  }
}

function parseTurn(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined
  const turn = Number(value)
  return Number.isSafeInteger(turn) && turn >= 0 ? turn : undefined
}
