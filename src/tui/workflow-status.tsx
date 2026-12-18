// prompt footer의 workflow 줄이다(결정 Q7). omo는 살아 있는 run을 편집기 아래 위젯(`dag-status-ui.ts`)으로 보인다.
// 여기서는 그 위젯의 run 머리 줄을 서버가 만들고(`src/workflow/status-rows.ts`), TUI는 보이는 세션의 줄을 한 줄로 보인다.
// 살아 있는 run이 없으면 아무것도 그리지 않는다.
import type { RGBA } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js"
import { safeHook } from "../hooks.ts"
import type { Warn } from "../hooks.ts"
import { WORKFLOW_FOLLOW_HEARTBEAT_MS, workflowRpc } from "../rpc.ts"
import type { WorkflowStatus } from "../rpc.ts"

type Context = Plugin.Context

export type WorkflowFeedContext = {
  readonly client: Pick<Context["client"], "rpc">
  readonly data: Pick<Context["data"], "on"> & { readonly session: Pick<Context["data"]["session"], "get"> }
}

/**
 * 세션 하나를 보이는 footer이다. `turn`은 가져오기와 받은 변경을 센다. 늦게 온 답이 새 변경을 덮지 않는다.
 * `heartbeat`는 heartbeat를 멈추는 함수이다. 마지막으로 보인 줄이 비어 있지 않은 동안 있다. 따라가기 처음의 일시적 실패 뒤에도
 * 줄을 되찾을 때까지 있다.
 */
type Follower = {
  readonly sessionID: string
  readonly show: (rows: readonly string[]) => void
  turn: number
  heartbeat?: () => void
}

/** 일정 간격으로 다시 부르는 timer 자리이다. 돌려주는 함수가 멈춘다. 시험은 sleep 없이 직접 부른다. */
export type WorkflowRepeat = (callback: () => void, ms: number) => () => void

const everyInterval: WorkflowRepeat = (callback, ms) => {
  const handle = setInterval(callback, ms)
  return () => clearInterval(handle)
}

/**
 * 서버의 workflow 줄을 따라간다. 플러그인이나 workflow가 없는 서버의 세션은 빈 줄이다.
 * 보인 줄이 비어 있지 않은 동안 `status`를 `WORKFLOW_FOLLOW_HEARTBEAT_MS`마다 다시 부른다. 서버는 이것으로 TUI가 보는 세션을 알고,
 * 그 세션에서만 1초 갱신을 한다(`src/workflow/status-feed.ts`). 1초 갱신이 필요한 run(멈춘 run, tracking 줄)이 있으면 서버가
 * 답한 줄은 언제나 비어 있지 않다. 그래서 서버가 빈 줄을 답한 동안에는 주기적인 호출이 없다. omo도 살아 있는 run이 없으면
 * 주기적인 일을 하지 않는다. follow 처음의 `status`가 일시적으로 실패한 빈 줄은 서버의 답이 아니므로 heartbeat를 돌린다(`load`).
 */
export function createWorkflowFeed(context: WorkflowFeedContext, warn: Warn, repeat: WorkflowRepeat = everyInterval) {
  const rpc = context.client.rpc(workflowRpc)
  const followers = new Set<Follower>()

  const stopHeartbeat = (follower: Follower) => {
    follower.heartbeat?.()
    follower.heartbeat = undefined
  }

  const startHeartbeat = (follower: Follower) => {
    follower.heartbeat ??= repeat(() => load(follower, false), WORKFLOW_FOLLOW_HEARTBEAT_MS)
  }

  // 줄을 보이고, 줄이 비어 있지 않은 동안만 heartbeat를 돌린다.
  const display = (follower: Follower, rows: readonly string[]) => {
    follower.show(rows)
    if (rows.length === 0) stopHeartbeat(follower)
    else startHeartbeat(follower)
  }

  /**
   * `status`를 불러 줄을 보인다. 실패하면 `first`(follow의 처음)일 때만 빈 줄을 보인다. 오류가 `rpc.unavailable`이면
   * workflow가 없는 서버이므로 heartbeat를 돌리지 않는다. 그 밖의 오류는 일시적인 실패이므로 heartbeat를 돌려 다음 호출로
   * 줄을 되찾는다. 멈춘 run은 run 사건이 없고 서버는 이미 보낸 줄을 다시 보내지 않으므로, 이 호출이 없으면 줄이 오지 않는다.
   * 그 뒤의 실패(heartbeat, 재연결)에서는 지금 줄을 둔다. 일시적인 실패로 살아 있는 run이 끝난 것처럼 보이면 안 된다
   * (omo `dag-status-ui.ts` `render`의 #7316 주석과 같은 이유).
   */
  function load(follower: Follower, first: boolean) {
    const turn = ++follower.turn
    const current = () => followers.has(follower) && follower.turn === turn
    const directory = context.data.session.get(follower.sessionID)?.location.directory
    void rpc.status({ sessionID: follower.sessionID }, directory ? { location: { directory } } : undefined).then(
      safeHook(warn, (output: unknown) => {
        if (current()) display(follower, (output as WorkflowStatus).rows)
      }),
      safeHook(warn, (error: unknown) => {
        if (!first || !current()) return
        if (isUnavailable(error)) return display(follower, [])
        follower.show([])
        startHeartbeat(follower)
      }),
    )
  }

  const listen = () =>
    rpc.events.on("changed", safeHook(warn, (event) => {
      const change = event.data as WorkflowStatus & { readonly sessionID: string }
      for (const follower of followers) {
        if (follower.sessionID !== change.sessionID) continue
        follower.turn++
        const appeared = follower.heartbeat === undefined && change.rows.length > 0
        display(follower, change.rows)
        // 빈 줄에서 줄로 바뀌었다. 바로 `status`를 불러 서버가 이 세션을 다시 따라가게 한다(멈춘 run의 1초 갱신).
        if (appeared) load(follower, false)
      }
    }))

  let unlisten = listen()
  // 서버 스트림이 끊기면 클라이언트는 사건 구독을 끝낸다. 다시 연결되면 구독을 새로 하고 그 사이의 변경을 다시 가져온다.
  const stop = context.data.on("server.connected", safeHook(warn, () => {
    unlisten()
    unlisten = listen()
    for (const follower of followers) load(follower, false)
  }))

  return {
    follow(sessionID: string, show: Follower["show"]) {
      const follower: Follower = { sessionID, show, turn: 0 }
      followers.add(follower)
      load(follower, true)
      return () => {
        stopHeartbeat(follower)
        followers.delete(follower)
      }
    },
    dispose() {
      unlisten()
      stop()
      for (const follower of followers) stopHeartbeat(follower)
      followers.clear()
    },
  }
}

export type WorkflowFeed = ReturnType<typeof createWorkflowFeed>

/** 플러그인이나 workflow가 없는 서버의 `status` 오류이다. 클라이언트는 RPC 오류를 `{ type, message }`로 던진다. */
const isUnavailable = (error: unknown) =>
  typeof error === "object" && error !== null && "type" in error && error.type === "rpc.unavailable"

/**
 * footer 한 줄이다. 살아 있는 run이 여럿이면 가장 최근에 만든 run의 머리 줄(`rows[0]`, `status-rows.ts`의 순서) 뒤에
 * 나머지 살아 있는 run 수를 붙인다(이 PR의 결정). omo의 `+N more`는 run 하나의 노드 줄이 12개를 넘을 때의 남은 노드 수이다.
 */
export function workflowFooterLine(rows: readonly string[]): string | undefined {
  const [first, ...rest] = rows
  if (first === undefined) return undefined
  return rest.length === 0 ? first : `${first} +${rest.length} more`
}

export function WorkflowStatusLine(props: {
  readonly feed: WorkflowFeed
  readonly theme: { readonly text: { readonly muted: RGBA } }
  readonly sessionID?: string
}) {
  const [rows, setRows] = createSignal<readonly string[]>([])
  createEffect(
    on(
      () => props.sessionID,
      (sessionID) => {
        setRows([])
        if (sessionID === undefined) return
        onCleanup(props.feed.follow(sessionID, (next) => setRows(next)))
      },
    ),
  )
  return (
    <Show when={workflowFooterLine(rows())}>
      {(line) => (
        <box flexShrink={1} minWidth={0}>
          <text fg={props.theme.text.muted} wrapMode="none" truncate>
            {line()}
          </text>
        </box>
      )}
    </Show>
  )
}
