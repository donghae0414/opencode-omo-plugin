// omo packages/omo-senpi/src/components/task/commands.ts의 `/task-kill`과 packages/omo-senpi/src/components/side-panel의 AGENTS 칸과
// 자식 카드(runtime.ts `openAction`, oh-my-openagent 26b30fd7af)의 TUI 부분이다. 기록과 취소는 서버의 `taskRpc`가 한다(`src/task/surfaces.ts`).
// 바꾼 점:
// - omo side panel은 화면 오른쪽의 자기 칸이다. opencode에는 그 칸이 없으므로 sidebar(`sidebar.content`)에 AGENTS 줄을 둔다. 줄을 누르면
//   omo처럼 카드와 자식의 전체 기록을 연다. omo의 키보드 이동(칸 focus)은 sidebar에 없으므로 마우스로만 연다.
// - `/task-kill`은 TUI 명령(keymap slash)이다. omo처럼 고르고(`Cancel which task?`), 확인하고(`Cancel task`), 알린다(`Cancelled <id>.`).
import type { RGBA } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { safeHook } from "../hooks.ts"
import type { Warn } from "../hooks.ts"
import { taskRpc } from "../rpc.ts"
import type { TaskChild, TaskKillOption } from "../rpc.ts"
import { buildAgentCardRows, buildAgentRows, childOutputRows } from "./agent-rows.ts"
import { rowColor, showPanel } from "./search-dialog.tsx"
import type { SearchDialogContext } from "./search-dialog.tsx"
import type { SearchTheme } from "./search.ts"

type Context = Plugin.Context

/** 경과 시간을 다시 그리는 간격이다(omo side panel `LIVE_REFRESH_MS`). 실행 중이거나 기다리는 자식이 있을 때만 돈다. */
const LIVE_REFRESH_MS = 1_000
const KILL_TEXT = { none: "No cancellable tasks.", select: "Cancel which task?", confirm: "Cancel task" } as const

export type TaskFeedContext = {
  readonly client: Pick<Context["client"], "rpc">
  readonly data: Pick<Context["data"], "on"> & { readonly session: Pick<Context["data"]["session"], "get"> }
}

type Follower = { readonly sessionID: string; readonly show: (children: readonly TaskChild[]) => void; turn: number }

/**
 * 서버의 task 기록을 따라간다. 따라가는 세션의 기록이 바뀌면(`changed`) 다시 가져온다. 플러그인이나 workflow가 없는 서버의 세션은 자식이
 * 없다.
 */
export function createTaskFeed(context: TaskFeedContext, warn: Warn) {
  const rpc = context.client.rpc(taskRpc)
  const followers = new Set<Follower>()
  const at = (sessionID: string) => {
    const directory = context.data.session.get(sessionID)?.location.directory
    return directory ? { location: { directory } } : undefined
  }

  const load = (follower: Follower) => {
    // 이 답을 기다리는 동안 온 변경은 이 답보다 새것이다. 그래서 가져오기마다 차례를 센다.
    const turn = ++follower.turn
    const current = () => followers.has(follower) && follower.turn === turn
    void rpc.children({ sessionID: follower.sessionID }, at(follower.sessionID)).then(
      safeHook(warn, (output: unknown) => {
        if (current()) follower.show((output as { readonly children: TaskChild[] }).children)
      }),
      safeHook(warn, () => {
        if (current()) follower.show([])
      }),
    )
  }

  const listen = () =>
    rpc.events.on("changed", safeHook(warn, (event) => {
      const { sessionID } = event.data as { readonly sessionID: string }
      for (const follower of followers) if (follower.sessionID === sessionID) load(follower)
    }))

  let unlisten = listen()
  // 서버 스트림이 끊기면 클라이언트는 사건 구독을 끝낸다. 다시 연결되면 구독을 새로 하고 그 사이의 변경을 다시 가져온다.
  const stop = context.data.on("server.connected", safeHook(warn, () => {
    unlisten()
    unlisten = listen()
    followers.forEach(load)
  }))

  return {
    follow(sessionID: string, show: Follower["show"]) {
      const follower: Follower = { sessionID, show, turn: 0 }
      followers.add(follower)
      load(follower)
      return () => void followers.delete(follower)
    },
    async cancellable(sessionID: string): Promise<readonly TaskKillOption[]> {
      return ((await rpc.cancellable({ sessionID }, at(sessionID))) as { readonly tasks: TaskKillOption[] }).tasks
    },
    async cancel(sessionID: string, taskId: string): Promise<string> {
      return ((await rpc.cancel({ sessionID, taskId }, at(sessionID))) as { readonly text: string }).text
    },
    async output(sessionID: string, taskId: string) {
      return (await rpc.output({ sessionID, taskId }, at(sessionID))) as { readonly text: string; readonly truncated: boolean }
    },
    dispose() {
      unlisten()
      stop()
      followers.clear()
    },
  }
}

export type TaskFeed = ReturnType<typeof createTaskFeed>

export type TaskUiContext = SearchDialogContext & {
  readonly ui: SearchDialogContext["ui"] & {
    readonly dialog: Pick<Context["ui"]["dialog"], "select" | "confirm">
    readonly toast: Pick<Context["ui"]["toast"], "show">
    readonly router: Pick<Context["ui"]["router"], "current">
  }
}

/** 자식 하나의 카드와 전체 기록을 스크롤 패널로 연다(omo `openAction`의 agent 경로). */
export async function openTaskCard(context: SearchDialogContext, feed: Pick<TaskFeed, "output">, sessionID: string, child: TaskChild,
  now: number) {
  const output = await feed.output(sessionID, child.id)
  const rows = [...buildAgentCardRows(child, now), { text: "", color: "text" as const }, ...childOutputRows(output.text, output.truncated)]
  showPanel(context, `${child.name}  (agent)`, rows.map((row) => ({ lead: "", text: row.text, color: row.color })))
}

/** omo `/task-kill`이다: 이 세션의 취소할 수 있는 task를 고르고, 확인하고, 취소하고, 알린다. */
export async function runTaskKill(context: TaskUiContext, feed: Pick<TaskFeed, "cancellable" | "cancel">) {
  const route = context.ui.router.current()
  const cancellable = route.type === "session" ? await feed.cancellable(route.sessionID) : []
  if (route.type !== "session" || cancellable.length === 0) {
    context.ui.toast.show({ message: KILL_TEXT.none, variant: "info" })
    return
  }
  const taskId = await context.ui.dialog.select({
    title: KILL_TEXT.select,
    options: cancellable.map((task) => ({ title: task.title, value: task.taskId })),
  })
  if (taskId === undefined) return
  const confirmed = await context.ui.dialog.confirm({ title: KILL_TEXT.confirm, message: `Cancel ${taskId}?` })
  if (confirmed !== true) return
  context.ui.toast.show({ message: await feed.cancel(route.sessionID, taskId), variant: "info" })
}

/** `/task-kill` slash 명령을 등록한다. 설명은 omo 명령의 설명이다. */
export function registerTaskKill(context: TaskUiContext & { readonly keymap: Pick<Context["keymap"], "layer"> }, feed: TaskFeed, warn: Warn) {
  const run = safeHook(warn, () => runTaskKill(context, feed))
  // 프롬프트에 글자를 치는 동안에도 slash 자동완성이 이 명령에 닿아야 한다. 기본 `base` mode는 그때 닿지 않는다(실측 qa/tui-tasks.ts).
  // opencode의 `/diff`, `/btw`와 같이 `global`이다.
  context.keymap.layer(() => ({
    mode: "global",
    commands: [{
      id: "opencode-omo-plugin.task-kill",
      title: "task-kill",
      description: "Cancel a session task via selector.",
      slash: { name: "task-kill" },
      run: () => void run(),
    }],
  }))
}

/** sidebar의 AGENTS 칸이다. 이 세션의 자식이 없으면 그리지 않는다. */
export function TaskAgents(props: {
  readonly feed: TaskFeed
  readonly context: SearchDialogContext
  readonly theme: SearchTheme<RGBA>
  readonly sessionID: string
  readonly warn: Warn
}) {
  const [children, setChildren] = createSignal<readonly TaskChild[]>([])
  const [now, setNow] = createSignal(Date.now())
  createEffect(
    on(
      () => props.sessionID,
      (sessionID) => {
        setChildren([])
        onCleanup(props.feed.follow(sessionID, (next) => {
          setNow(Date.now())
          setChildren(next)
        }))
      },
    ),
  )
  // 실행 중이거나 기다리는 자식이 있는 동안만 경과 시간을 다시 그린다.
  const live = createMemo(() => children().some((child) => child.status === "running" || child.status === "queued"))
  createEffect(
    on(live, (running) => {
      if (!running) return
      const handle = setInterval(() => setNow(Date.now()), LIVE_REFRESH_MS)
      onCleanup(() => clearInterval(handle))
    }),
  )
  const rows = createMemo(() => buildAgentRows(children(), now()))
  const open = safeHook(props.warn, async (id: string) => {
    const child = children().find((entry) => entry.id === id)
    if (child !== undefined) await openTaskCard(props.context, props.feed, props.sessionID, child, Date.now())
  })
  return (
    <Show when={rows().length > 0}>
      <box>
        <For each={rows()}>
          {(row) => (
            <text
              fg={rowColor(props.theme, row.color)}
              wrapMode="none"
              truncate
              onMouseUp={() => {
                if (row.id !== undefined) void open(row.id)
              }}
            >
              {row.text}
            </text>
          )}
        </For>
      </box>
    </Show>
  )
}
