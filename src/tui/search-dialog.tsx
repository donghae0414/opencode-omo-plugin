// `/search` 결과 목록을 보이는 스크롤 패널이다. 50건의 토스트는 화면을 넘고, 스크롤할 수 없고, 5초 뒤에 사라진다(오너 결정 Q10).
// 플러그인은 host의 dialog 부품(`DialogLayout`, `DialogHeader`)을 가져올 수 없다. 그래서 같은 배치를 여기에 그린다:
// 머리(제목과 `esc`), 본문, 꼬리(키 안내)가 있고, 그 사이에 빈 행이 하나씩 있다(opencode `packages/tui/src/ui/dialog.tsx`).
import { TextAttributes } from "@opentui/core"
import type { RGBA, ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import type { Plugin } from "@opencode/plugin/tui"
import { For, Show } from "solid-js"
import type { Notice } from "../goal/notice.ts"
import { searchRows } from "./search.ts"
import type { SearchTheme } from "./search.ts"

type Context = Plugin.Context

/** 패널이 쓰는 TUI host의 부분이다. */
export type SearchDialogContext = {
  readonly ui: { readonly dialog: Pick<Context["ui"]["dialog"], "show" | "set" | "clear"> }
  readonly keymap: Pick<Context["keymap"], "layer">
  /** host 테마이다. dialog 안의 색은 dialog 표면의 값이다. */
  readonly theme: { readonly surface: (name: "dialog") => SearchTheme<RGBA> }
}

/** host dialog의 옆 여백이다(`DIALOG_INSET`). */
const INSET = 3
/** 본문이 아닌 행의 수이다. dialog 안의 6행(위 여백, 머리, 빈 행 2개, 꼬리, 아래 여백)과 dialog 위아래의 화면 1행씩이다. */
const CHROME_ROWS = 8
/** 아주 낮은 터미널에서도 본문은 이 행 수를 가진다. */
const MIN_BODY_ROWS = 3
const HINTS = [
  { title: "scroll", key: "↑/↓" },
  { title: "page", key: "pgup/pgdn" },
  { title: "top", key: "home" },
  { title: "bottom", key: "end" },
] as const

/**
 * `/search` 결과 텍스트를 그대로 보이는 본문과 그 스크롤 키이다. 일치 부분은 `**` 표시를 남기고 굵은 글자와 배경색을 더한다.
 * 밝은 테마에서는 배경색의 차이가 작다(1.2:1). 그래서 굵은 글자도 쓴다. 닫는 키(Esc)는 host의 것이다.
 */
export function SearchDialog(props: { readonly context: SearchDialogContext; readonly title: string; readonly message: string }) {
  const theme = props.context.theme.surface("dialog")
  const dimensions = useTerminalDimensions()
  let scroll: ScrollBoxRenderable | undefined

  // host의 스크롤 dialog와 같은 키이다(opencode `component/dialog-highlights.tsx`).
  props.context.keymap.layer(() => ({
    mode: "modal",
    commands: [
      ...["up", "k"].map((bind) => ({ bind, title: "Scroll up", group: "Dialog", run: () => scroll?.scrollBy(-1) })),
      ...["down", "j"].map((bind) => ({ bind, title: "Scroll down", group: "Dialog", run: () => scroll?.scrollBy(1) })),
      { bind: "pageup", title: "Previous page", group: "Dialog", run: () => scroll?.scrollBy(-1, "viewport") },
      { bind: "pagedown", title: "Next page", group: "Dialog", run: () => scroll?.scrollBy(1, "viewport") },
      { bind: "home", title: "Scroll to top", group: "Dialog", run: () => scroll?.scrollTo(0) },
      { bind: "end", title: "Scroll to bottom", group: "Dialog", run: () => scroll?.scrollTo(Infinity) },
    ],
  }))

  return (
    <box paddingLeft={INSET} paddingRight={INSET} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
          {props.title}
        </text>
        <text flexShrink={0} fg={theme.text.muted} onMouseUp={() => props.context.ui.dialog.clear()}>
          esc
        </text>
      </box>
      <scrollbox
        ref={(element: ScrollBoxRenderable) => (scroll = element)}
        maxHeight={Math.max(MIN_BODY_ROWS, dimensions().height - CHROME_ROWS)}
        contentOptions={{ minHeight: 0 }}
        horizontalScrollbarOptions={{ visible: false }}
        verticalScrollbarOptions={{
          trackOptions: { backgroundColor: theme.background.base, foregroundColor: theme.scrollbar.base },
        }}
      >
        {/* 오른쪽의 빈 열 하나가 텍스트와 스크롤 막대를 나눈다. */}
        <box paddingRight={1}>
          <For each={searchRows(props.message)}>
            {(row) => (
              <box flexDirection="row" minHeight={1}>
                {/* 빈 텍스트도 한 열을 가진다. 그래서 줄 앞부분이 있을 때만 그린다. */}
                <Show when={row.lead}>
                  <text flexShrink={0} fg={theme.text.base}>
                    {row.lead}
                  </text>
                </Show>
                <text flexGrow={1} wrapMode="word" fg={theme.text.base}>
                  <For each={row.spans}>
                    {(span) =>
                      span.match ? <b style={{ bg: theme.find.background.match }}>{span.text}</b> : span.text
                    }
                  </For>
                </text>
              </box>
            )}
          </For>
        </box>
      </scrollbox>
      <box flexDirection="row" flexWrap="wrap" columnGap={2}>
        <For each={HINTS}>
          {(hint) => (
            <text fg={theme.text.base}>
              {hint.title}
              <span style={{ fg: theme.text.muted }}>{` ${hint.key}`}</span>
            </text>
          )}
        </For>
      </box>
    </box>
  )
}

/**
 * `/search` 결과 알림을 패널로 연다. 결과의 출처 줄(`12. session <id> · <시각> · assistant`)은 80자를 넘는다. large dialog의
 * 텍스트 폭은 80열이다. 그래서 가장 넓은 dialog(텍스트 폭 108열)를 쓴다. host는 dialog의 폭을 터미널 폭에 맞춘다.
 * host는 새 dialog를 늘 medium 크기로 연다. 그래서 크기는 연 뒤에 정한다.
 */
export function showSearchDialog(context: SearchDialogContext, notice: Pick<Notice, "title" | "message">) {
  context.ui.dialog.show(() => <SearchDialog context={context} title={notice.title} message={notice.message} />)
  context.ui.dialog.set({ size: "xlarge", centered: true })
}
