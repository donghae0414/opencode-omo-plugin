// prompt footer의 ulw-loop 줄이다(N4). omo는 `ctx.ui.setStatus("ulw-loop", "⚡ <spinner> ultraworking")`로 편집기 아래 상태 줄에 보인다
// (`omo-senpi/src/components/ulw-loop/footer-status.ts`). 여기서는 서버가 세션마다 `active`를 보내고(`src/ulw-loop/continuation.ts`),
// TUI가 workflow 줄과 같은 slot(`prompt.footer.status`)에 그린다. spinner는 omo처럼 90ms마다 다음 칸을 그린다.
// 이 slot의 항목은 한 행에 옆으로 놓인다(TUI 실측 E149). 이 줄은 짧으므로 opencode 내장 `/btw` 항목처럼 줄어들지 않게 한다
// (`flexShrink={0}`). 긴 workflow 줄이 남은 너비에서 잘린다.
import type { RGBA } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js"
import { safeHook } from "../hooks.ts"
import type { Warn } from "../hooks.ts"
import { ulwLoopRpc } from "../rpc.ts"
import type { UlwLoopStatus } from "../rpc.ts"
import { delayToNextLoadingSpinnerFrame, loadingSpinnerFrame } from "./loading-spinner.ts"

type Context = Plugin.Context

export type UlwLoopFeedContext = {
  readonly client: Pick<Context["client"], "rpc">
  readonly data: Pick<Context["data"], "on"> & { readonly session: Pick<Context["data"]["session"], "get"> }
}

/** 세션 하나를 보이는 footer이다. `turn`은 가져오기와 받은 변경을 센다. 늦게 온 답이 새 변경을 덮지 않는다. */
type Follower = {
  readonly sessionID: string
  readonly show: (active: boolean) => void
  turn: number
}

/**
 * 서버의 ulw-loop 상태를 따라간다. 플러그인이 없거나 `ulw_loop: false`인 서버의 세션은 보이지 않는다(`status` 호출이 실패함).
 * 서버 스트림이 다시 연결되면 구독을 새로 하고 상태를 다시 가져온다.
 */
export function createUlwLoopFeed(context: UlwLoopFeedContext, warn: Warn) {
  const rpc = context.client.rpc(ulwLoopRpc)
  const followers = new Set<Follower>()

  function load(follower: Follower) {
    const turn = ++follower.turn
    const current = () => followers.has(follower) && follower.turn === turn
    const directory = context.data.session.get(follower.sessionID)?.location.directory
    void rpc.status({ sessionID: follower.sessionID }, directory ? { location: { directory } } : undefined).then(
      safeHook(warn, (output: unknown) => {
        if (current()) follower.show((output as UlwLoopStatus).active)
      }),
      safeHook(warn, () => {
        if (current()) follower.show(false)
      }),
    )
  }

  const listen = () =>
    rpc.events.on("changed", safeHook(warn, (event) => {
      const change = event.data as UlwLoopStatus & { readonly sessionID: string }
      for (const follower of followers) {
        if (follower.sessionID !== change.sessionID) continue
        follower.turn++
        follower.show(change.active)
      }
    }))

  let unlisten = listen()
  const stop = context.data.on("server.connected", safeHook(warn, () => {
    unlisten()
    unlisten = listen()
    for (const follower of followers) load(follower)
  }))

  return {
    follow(sessionID: string, show: Follower["show"]) {
      const follower: Follower = { sessionID, show, turn: 0 }
      followers.add(follower)
      load(follower)
      return () => void followers.delete(follower)
    },
    dispose() {
      unlisten()
      stop()
      followers.clear()
    },
  }
}

export type UlwLoopFeed = ReturnType<typeof createUlwLoopFeed>

export function ulwLoopFooterLine(now: number): string {
  return `⚡ ${loadingSpinnerFrame(now)} ultraworking`
}

export function UlwLoopStatusLine(props: {
  readonly feed: UlwLoopFeed
  readonly theme: { readonly text: { readonly muted: RGBA } }
  readonly sessionID?: string
}) {
  const [active, setActive] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  createEffect(
    on(
      () => props.sessionID,
      (sessionID) => {
        setActive(false)
        if (sessionID === undefined) return
        onCleanup(props.feed.follow(sessionID, setActive))
      },
    ),
  )
  // 보이는 동안만 다음 spinner 칸에 맞추어 다시 그린다(omo `paintAndSchedule`).
  createEffect(() => {
    if (!active()) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = () => {
      const current = Date.now()
      setNow(current)
      timer = setTimeout(tick, delayToNextLoadingSpinnerFrame(current))
    }
    tick()
    onCleanup(() => clearTimeout(timer))
  })
  return (
    <Show when={active()}>
      <box flexShrink={0}>
        <text fg={props.theme.text.muted} wrapMode="none">
          {ulwLoopFooterLine(now())}
        </text>
      </box>
    </Show>
  )
}
