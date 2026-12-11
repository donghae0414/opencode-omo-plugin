// Drives the real opencode TUI in a PTY. Every chunk of the PTY stream goes into a headless xterm.js terminal, whose
// cells the QA scripts read, and a prefix of the stream can be rendered in a browser and captured as PNG files.
import { Terminal } from "@xterm/xterm"
import { join } from "node:path"
import { check } from "./e2e-host.ts"
import type { createQaEnv } from "./qa-env.ts"
import { shotArgument } from "./screenshot.ts"
import type { CellRect } from "./screenshot.ts"

export type Env = Awaited<ReturnType<typeof createQaEnv>>

const SCREEN_CAP_MS = 60_000

/** The TUI's screen: every chunk of the PTY stream goes into a headless xterm.js terminal, whose cells are read. */
export class Screen {
  readonly #terminal: Terminal
  // Mutable recording: the chunks parsed so far, a prefix of which reproduces any screen that was read.
  readonly #parsed: Uint8Array[] = []
  readonly #watchers = new Set<() => void>()
  #bytes = 0

  constructor(readonly cols: number, readonly rows: number) {
    this.#terminal = new Terminal({ cols, rows, scrollback: 0 })
  }

  /** The whole screen as a rectangle. */
  get full(): CellRect {
    return { left: 0, top: 0, width: this.cols, height: this.rows }
  }

  /** How many bytes of the stream the cells reflect. */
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

  /** The first `bytes` bytes of the stream. */
  stream(bytes: number) {
    return Buffer.concat(this.#parsed).subarray(0, bytes)
  }

  /** The cell text of a rectangle, one string per row. The TUI paints every cell, so trailing blanks are dropped here. */
  text({ left, top, width, height }: CellRect): string[] {
    const buffer = this.#terminal.buffer.active
    return Array.from({ length: height }, (_, y) =>
      buffer.getLine(top + y)?.translateToString(false, left, left + width).trimEnd() ?? "")
  }

  /** The background of every cell in a row, one comparable number per cell. */
  backgrounds(y: number): number[] {
    const line = this.#terminal.buffer.active.getLine(y)
    return Array.from({ length: this.cols }, (_, x) => {
      const cell = line?.getCell(x)
      return cell ? cell.getBgColorMode() + cell.getBgColor() : 0
    })
  }

  /** Calls `watch` after every parsed chunk until the returned function is called. */
  watch(watch: () => void): () => void {
    this.#watchers.add(watch)
    return () => void this.#watchers.delete(watch)
  }

  /**
   * Reads the screen now and after every parsed chunk, and resolves with the latest reading once `done` accepts it.
   * When the cap passes first it resolves with the latest reading there was, which may be none.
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

/** Cell rows as running text, without box edges and line wrapping. */
export function plain(rows: readonly string[]): string {
  return rows.join(" ").replaceAll("┃", " ").replace(/\s+/g, " ")
}

/** Starts the TUI against the run's server, optionally on one session, and waits for its prompt. */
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
  // The row above the prompt box's bottom edge names the agent and the model once the TUI has loaded them.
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

/** Renders the stream up to one asserted screen in a browser and writes a PNG of each rectangle into `evidence`. */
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
