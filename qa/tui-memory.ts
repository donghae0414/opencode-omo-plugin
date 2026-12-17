// 이 플러그인을 로드한 실제 opencode TUI에서 memory 쓰기 알림 toast와 memory 읽기의 `↳ Loaded` 줄을 찍는다(E79·E80의 화면).
// 설정은 E34와 같다(Code Mode, `read`는 바깥 도구). 모델이 memory 노트를 하나 만들면 toast가 보인다. 그 노트를 바깥 read로 읽으면
// read 행 아래에 `↳ Loaded system/qa-build.md` 줄이 생긴다. TUI 기본 verbosity는 read를 접힌 exploration 묶음에 넣으므로 그 화면을
// 먼저 찍고, `verbosity: high`로 세션을 다시 열어(펼친 묶음) 그 줄을 찍는다. 그다음 `full_codemode`(E82 설정) 서버에서 스크립트 안의 read도 찍는다.
// opencode TUI의 `execute` 행은 안쪽 호출의 metadata를 그리지 않으므로 그 줄은 없다(웹·데스크톱 앱은 안쪽 호출을 read 행으로
// 펼쳐서 그린다).
//   bun run qa:tui-memory   종료 코드 0. memory-write-toast.png, memory-read-loaded.png, memory-read-codemode.png, 전체 화면과
//                           그 셀 텍스트를 .omo/evidence/tui-memory에 쓴다.
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { sessionEvent } from "./lib/e2e-events.ts"
import { QaHost, check, isRecord } from "./lib/e2e-host.ts"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import type { CellRect } from "./lib/screenshot.ts"
import { Screen, openTui, plain, render } from "./lib/tui.ts"
import { E34_CONFIG } from "./scenarios/e34.ts"
import { E82_CONFIG } from "./scenarios/e79.ts"
import { resolveAutoIdentity } from "../src/memory/core/identity/resolve.ts"

const RUN_CAP_MS = 600_000
const COLS = 160
const ROWS = 48
const CREATE = 'Call the memory tool once: command "create", file_path "system/qa-build.md", description "QA build command", file_text "The build command is bun run build.", reason "remember the build command", source "agent". Reply DONE.'
const LOADED = "↳ Loaded system/qa-build.md"

const spec = process.env.QA_PLUGIN_SPEC ?? resolve(import.meta.dir, "..")
const evidence = resolve(import.meta.dir, "../.omo/evidence/tui-memory")

type View = { bytes: number; screen: string[] }

/** 같은 알림 통로로 kibitzer recall 진단도 온다. memory 쓰기 알림만 고른다. */
function remembered(event: { readonly data: unknown }) {
  const data = event.data
  return isRecord(data) && typeof data.title === "string" && data.title.startsWith("● Remembered")
}
type Tui = Awaited<ReturnType<typeof openTui>>

/** 긴 프롬프트는 상자 안에서 줄이 바뀐다. 그래서 앞부분과 끝부분을 따로 확인하고 보낸다. */
async function send(tui: Tui, text: string) {
  await tui.type(text.slice(0, 50))
  await tui.type(text.slice(50), text.slice(-30))
  tui.terminal.write("\r")
}

/**
 * `shown`이 참이고 실행 중 안내가 없는 화면이다. 서버 이벤트는 TUI가 그 턴을 그리기 전에 오므로, 서버 이벤트가 아니라 화면 내용을
 * 기다린다.
 */
function settled(screen: Screen, shown: (rows: readonly string[]) => boolean) {
  return screen.until<View>(() => {
    const rows = screen.text(screen.full)
    return plain(rows).includes("esc interrupt") || !shown(rows) ? undefined : { bytes: screen.bytes, screen: rows }
  })
}

const replies = (rows: readonly string[]) => rows.filter(line => line.trim() === "DONE").length

function row(view: View, text: string) {
  const y = view.screen.findIndex(line => line.includes(text))
  check(y !== -1, `the screen has no ${JSON.stringify(text)} row`)
  return y
}

/** 사이드바 왼쪽의 채팅 열에서 `top` 행부터 `bottom` 행까지이고, 위아래에 빈 행을 하나씩 더한다. */
function chat(view: View, top: number, bottom: number): CellRect {
  const sidebar = view.screen.map(line => line.search(/ {4}Context$/)).find(x => x !== -1)
  check(sidebar !== undefined, "the screen has no sidebar")
  return { left: 0, top: top - 1, width: sidebar + 2, height: bottom - top + 3 }
}

/** `full_codemode` 서버에서 스크립트 안의 read로 memory 노트를 읽고 TUI 화면을 찍는다. */
async function scriptedRead(): Promise<string[]> {
  const env = await createQaEnv({ pluginSpec: spec, config: E82_CONFIG })
  try {
    await using scope = new AsyncDisposableStack()
    const host = new QaHost(env, AbortSignal.timeout(RUN_CAP_MS))
    scope.defer(() => host.close())
    const feed = await host.events()
    await host.plugin()
    const repo = resolveAutoIdentity(env.work, join(env.home, ".opencode-omo", "memory")).paths.repo
    const note = join(repo, "system", "qa-build.md")
    // 바깥 read의 Loaded 줄을 찍은 화면과 같게 exploration 묶음을 펼친다.
    await writeFile(join(env.env.OPENCODE_CONFIG_DIR, "cli.json"), JSON.stringify({ session: { verbosity: "high" } }))
    await using tui = await openTui(env, { cols: COLS, rows: ROWS })
    const cursor = feed.events.length
    await send(tui, CREATE)
    const notice = await feed.wait("rpc.opencode-omo-plugin.notice", { after: cursor, match: remembered })
    const sessionID = String((notice.data as { sessionID: unknown }).sessionID)
    await host.idle({ sessionID })
    const readCursor = feed.events.length
    await send(tui, `Call the execute tool once with a program that calls the read tool with path "${note}" and returns its result. Reply DONE.`)
    await feed.wait("session.execution.succeeded", { after: readCursor, match: sessionEvent(sessionID) })
    await host.idle({ sessionID })
    const view = await settled(tui.screen, rows => rows.some(line => /› read /.test(line)))
    check(view, "the TUI did not show the scripted read row")
    check(!plain(view.screen).includes(LOADED), "the TUI showed a Loaded line for the scripted read")
    await writeEvidence(join(evidence, "codemode.txt"), `${view.screen.join("\n")}\n`)
    const readRow = view.screen.findLastIndex(line => /› read /.test(line))
    const executeRow = view.screen.findLastIndex((line, y) => y < readRow && /[✓│] execute/.test(line))
    check(executeRow !== -1, "the screen has no execute row above the scripted read")
    await render(env, tui.screen, view, evidence, {
      "terminal-codemode": tui.screen.full,
      "memory-read-codemode": chat(view, executeRow, Math.min(executeRow + 2, ROWS - 2)),
    })
    return view.screen
  } finally {
    console.log(`cleanup: ${JSON.stringify(await env.stop())}`)
  }
}

async function run() {
  const env = await createQaEnv({ pluginSpec: spec, config: E34_CONFIG })
  try {
    await using scope = new AsyncDisposableStack()
    const host = new QaHost(env, AbortSignal.timeout(RUN_CAP_MS))
    scope.defer(() => host.close())
    const feed = await host.events()
    await host.plugin()
    const repo = resolveAutoIdentity(env.work, join(env.home, ".opencode-omo", "memory")).paths.repo
    const note = join(repo, "system", "qa-build.md")
    const tui = await openTui(env, { cols: COLS, rows: ROWS })
    scope.defer(() => tui[Symbol.asyncDispose]())

    // 쓰기: toast가 보이는 동안의 화면을 찍는다. toast는 몇 초 뒤에 사라진다.
    const cursor = feed.events.length
    await send(tui, CREATE)
    const notice = await feed.wait("rpc.opencode-omo-plugin.notice", { after: cursor, match: remembered })
    const data: unknown = notice.data
    check(isRecord(data) && typeof data.title === "string" && data.title.startsWith("● Remembered"), `unexpected notice ${JSON.stringify(data)}`)
    const sessionID = String(data.sessionID)
    const toast = await tui.screen.until<View>(() => {
      const rows = tui.screen.text(tui.screen.full)
      return plain(rows).includes("Added 5 lines to system/qa-build.md.") ? { bytes: tui.screen.bytes, screen: rows } : undefined
    })
    check(toast, "the TUI did not show the write toast")
    await writeEvidence(join(evidence, "toast.txt"), `${toast.screen.join("\n")}\n`)
    await render(env, tui.screen, toast, evidence, { "memory-write-toast": tui.screen.full })
    await host.idle({ sessionID })

    // 바깥 read: read 행 아래에 Loaded 줄이 있다.
    const readCursor = feed.events.length
    await send(tui, `Use the read tool directly (not a script) to read ${note} once. Reply DONE.`)
    await feed.wait("session.execution.succeeded", { after: readCursor, match: sessionEvent(sessionID) })
    await host.idle({ sessionID })
    const collapsed = await settled(tui.screen, rows => replies(rows) >= 2)
    check(collapsed, "the TUI did not show the reply to the memory read")
    await writeEvidence(join(evidence, "read-default.txt"), `${collapsed.screen.join("\n")}\n`)
    await render(env, tui.screen, collapsed, evidence, { "terminal-read-default": tui.screen.full })

    // 펼친 화면: TUI 설정 `session.verbosity: "high"`는 exploration 묶음을 펼친다(opencode tui `routes/session/index.tsx`).
    await writeFile(join(env.env.OPENCODE_CONFIG_DIR, "cli.json"), JSON.stringify({ session: { verbosity: "high" } }))
    const detail = await openTui(env, { cols: COLS, rows: ROWS }, ["--session", sessionID])
    scope.defer(() => detail[Symbol.asyncDispose]())
    const loaded = await detail.screen.until<View>(() => {
      const rows = detail.screen.text(detail.screen.full)
      return plain(rows).includes(LOADED) ? { bytes: detail.screen.bytes, screen: rows } : undefined
    })
    check(loaded, "the TUI did not show the Loaded line under the memory read")
    await writeEvidence(join(evidence, "loaded.txt"), `${loaded.screen.join("\n")}\n`)
    const loadedRow = row(loaded, LOADED)
    await render(env, detail.screen, loaded, evidence, {
      "terminal-loaded": detail.screen.full,
      "memory-read-loaded": chat(loaded, loadedRow - 1, loadedRow),
    })

    console.log(toast.screen.join("\n"))
    console.log(collapsed.screen.join("\n"))
    console.log(loaded.screen.join("\n"))
    const scripted = await scriptedRead()
    console.log(scripted.join("\n"))
    console.log("PASS toast and Loaded line shown; the TUI execute row shows no Loaded line for the scripted read")
    console.log(`evidence: ${evidence}`)
    return 0
  } finally {
    console.log(`cleanup: ${JSON.stringify(await env.stop())}`)
  }
}

try {
  process.exitCode = await run()
} catch (error) { // no-excuse-ok: catch -- CLI 경계이다.
  console.error(`FAIL ${error instanceof Error ? error.message : "unknown QA failure"}`)
  process.exitCode = 1
}
