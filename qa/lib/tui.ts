// 실제 opencode TUI를 PTY에서 실행한다. PTY 스트림의 조각을 모두 headless xterm.js 터미널에 넣고, QA 스크립트는 그 셀을 읽는다.
// 스트림의 앞부분을 브라우저에서 그려서 PNG 파일로 찍을 수 있다.
import { Terminal } from "@xterm/xterm"
import { join } from "node:path"
import { check } from "./e2e-host.ts"
import type { createQaEnv } from "./qa-env.ts"
import { shotArgument } from "./screenshot.ts"
import type { CellRect } from "./screenshot.ts"

export type Env = Awaited<ReturnType<typeof createQaEnv>>

const SCREEN_CAP_MS = 60_000

/** TUI의 화면. PTY 스트림의 조각을 모두 headless xterm.js 터미널에 넣고, 그 셀을 읽는다. */
export class Screen {
  readonly #terminal: Terminal
  // 바뀌는 기록: 지금까지 해석한 조각들이다. 그 앞부분으로 읽은 화면을 모두 다시 만들 수 있다.
  readonly #parsed: Uint8Array[] = []
  readonly #watchers = new Set<() => void>()
  #bytes = 0

  constructor(readonly cols: number, readonly rows: number) {
    this.#terminal = new Terminal({ cols, rows, scrollback: 0 })
  }

  /** 화면 전체의 사각형. */
  get full(): CellRect {
    return { left: 0, top: 0, width: this.cols, height: this.rows }
  }

  /** 셀에 반영한 스트림의 바이트 수. */
  get bytes() {
    return this.#bytes
  }

  write(chunk: Uint8Array) {
    const copy = chunk.slice()
    this.#terminal.write(copy, () => {
      this.#parsed.push(copy)
      this.#bytes += copy.length
      for (const watch of this.#watchers) watch()
    })
  }

  /** 스트림의 처음 `bytes` 바이트. */
  stream(bytes: number) {
    return Buffer.concat(this.#parsed).subarray(0, bytes)
  }

  /** 사각형의 셀 텍스트. 행마다 문자열 하나이다. TUI는 모든 셀을 칠한다. 그래서 여기서 행 끝의 공백을 버린다. */
  text({ left, top, width, height }: CellRect): string[] {
    const buffer = this.#terminal.buffer.active
    return Array.from({ length: height }, (_, y) =>
      buffer.getLine(top + y)?.translateToString(false, left, left + width).trimEnd() ?? "")
  }

  /** 한 행의 셀마다의 배경색. 셀마다 비교할 수 있는 숫자 하나이다. */
  backgrounds(y: number): number[] {
    const line = this.#terminal.buffer.active.getLine(y)
    return Array.from({ length: this.cols }, (_, x) => {
      const cell = line?.getCell(x)
      return cell ? cell.getBgColorMode() + cell.getBgColor() : 0
    })
  }

  /** 조각을 하나 해석할 때마다 `watch`를 부른다. 돌려준 함수를 부르면 멈춘다. */
  watch(watch: () => void): () => void {
    this.#watchers.add(watch)
    return () => void this.#watchers.delete(watch)
  }

  /**
   * 화면을 지금 읽고, 조각을 하나 해석할 때마다 다시 읽는다. `done`이 값을 받아들이면 마지막으로 읽은 값으로 끝난다.
   * 제한 시간이 먼저 지나면 그때까지 마지막으로 읽은 값으로 끝난다. 읽은 값이 없으면 undefined이다.
   */
  until<T>(read: () => T | undefined, done: (reading: T) => boolean = () => true): Promise<T | undefined> {
    const { promise, resolve } = Promise.withResolvers<T | undefined>()
    let latest: T | undefined
    const settle = () => {
      clearTimeout(timer)
      stop()
      resolve(latest)
    }
    const watch = () => {
      latest = read() ?? latest
      if (latest !== undefined && done(latest)) settle()
    }
    const timer = setTimeout(settle, SCREEN_CAP_MS)
    const stop = this.watch(watch)
    watch()
    return promise
  }
}

/** 셀 행을 이어진 텍스트 하나로 바꾼다. 상자 테두리와 줄 바꿈은 뺀다. */
export function plain(rows: readonly string[]): string {
  return rows.join(" ").replaceAll("┃", " ").replace(/\s+/g, " ")
}

/** 이 실행의 서버에 붙는 TUI를 시작하고 프롬프트가 보일 때까지 기다린다. `args`로 세션 하나를 열 수 있다. */
export async function openTui(env: Env, size: { cols: number; rows: number }, args: readonly string[] = []) {
  const screen = new Screen(size.cols, size.rows)
  const terminal = new Bun.Terminal({ ...size, data: (_terminal, chunk) => screen.write(chunk) })
  const tui = env.track(Bun.spawn(["opencode", "--server", env.url, ...args], {
    cwd: env.work, env: { ...env.env, TERM: "xterm-256color", COLORTERM: "truecolor" }, terminal,
  }))
  const type = async (keys: string, shown = keys) => {
    terminal.write(keys)
    const echoed = await screen.until(() => plain(screen.text(screen.full)).includes(shown) || undefined)
    check(echoed, `the TUI did not show ${JSON.stringify(shown)}`)
  }
  // TUI가 에이전트와 모델을 로드하면 프롬프트 상자의 아래 테두리 바로 위 행에 그 이름이 보인다.
  check(await screen.until(() => screen.text(screen.full).some((row, y, rows) =>
    /^\s*╹▀+$/.test(row) && rows[y - 1]?.includes(" · ")) || undefined), "the TUI did not show its prompt")
  return {
    screen, terminal, type,
    async [Symbol.asyncDispose]() {
      tui.kill()
      await tui.exited
      await terminal[Symbol.asyncDispose]()
    },
  }
}

/** 확인한 화면까지의 스트림을 브라우저에서 그리고, 사각형마다 PNG 파일 하나를 `evidence`에 쓴다. */
export async function render(
  env: Env, screen: Screen, view: { bytes: number; screen: readonly string[] }, evidence: string,
  shots: Record<string, CellRect>,
) {
  const stream = join(env.root, `stream-${view.bytes}.ansi`)
  await Bun.write(stream, screen.stream(view.bytes))
  const child = env.track(Bun.spawn([
    process.execPath, join(import.meta.dir, "screenshot.ts"), stream, String(screen.cols), String(screen.rows),
    ...Object.entries(shots).map(([name, rect]) => shotArgument(join(evidence, `${name}.png`), rect)),
  ], { env: env.env, stdin: "ignore", stdout: "pipe", stderr: "inherit", timeout: SCREEN_CAP_MS }))
  const [rendered, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  check(code === 0, "the screenshot child failed")
  check(rendered === `${view.screen.join("\n")}\n`, "the browser rendered another screen than the asserted one")
}
