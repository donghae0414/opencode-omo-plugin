// Drives the real opencode TUI with this plugin loaded through the E30 loop: the model makes 10 identical parallel
// `read` calls in one response, the loop guard reminds, blocks, stops the turn and starts a new one. It captures the
// chat with the TUI's default settings, then opens the session again with `verbosity: high` and `grouping: none`,
// clicks every blocked `read` row to show its error, and captures that too.
//   bun run qa:tui-loop-guard   exits 0; writes loop-guard-reminder.png, loop-guard-blocked.png,
//                               loop-guard-recovery.png, the full screens, their cell text and reads.json (each read's
//                               status and error) to .omo/evidence/tui-loop-guard
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { sessionEvent } from "./lib/e2e-events.ts"
import { QaHost, check, isRecord, tools } from "./lib/e2e-host.ts"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import type { CellRect } from "./lib/screenshot.ts"
import { Screen, openTui, plain, render } from "./lib/tui.ts"
import { LOOP_PROMPT } from "./scenarios/e30.ts"
import { escalationTitle } from "../src/loop-guard/notice.ts"

const RUN_CAP_MS = 600_000
const BLOCKED = "Loop guard blocked repeated call"
const READ_ROW = "→ Read loop.txt"
const LINES = {
  reads: "+ 10 reads",
  reminder: "⚠ Loop guard · identical calls ×3 (read)",
  reminder6: "⚠ Loop guard · identical calls ×6 (read)",
  interrupted: escalationTitle("read"),
} as const

const spec = process.env.QA_PLUGIN_SPEC ?? resolve(import.meta.dir, "..")
const evidence = resolve(import.meta.dir, "../.omo/evidence/tui-loop-guard")

type View = { bytes: number; screen: string[] }

/** The screen once the TUI no longer offers to interrupt a running turn. */
function settled(screen: Screen) {
  return screen.until<View>(() => {
    const rows = screen.text(screen.full)
    return plain(rows).includes("esc interrupt") ? undefined : { bytes: screen.bytes, screen: rows }
  })
}

function row(view: View, text: string, from = 0) {
  const y = view.screen.findIndex((line, index) => index >= from && line.includes(text))
  check(y !== -1, `the screen has no ${JSON.stringify(text)} row`)
  return y
}

function lastRow(view: View, text: string) {
  const y = view.screen.findLastIndex(line => line.includes(text))
  check(y !== -1, `the screen has no ${JSON.stringify(text)} row`)
  return y
}

/** The chat column, left of the sidebar, from row `top` to row `bottom` with one blank row around it. */
function chat(view: View, top: number, bottom: number): CellRect {
  const sidebar = view.screen.map(line => line.search(/ {4}Context$/)).find(x => x !== -1)
  check(sidebar !== undefined, "the screen has no sidebar")
  return { left: 0, top: top - 1, width: sidebar + 2, height: bottom - top + 3 }
}

async function run() {
  const env = await createQaEnv({ pluginSpec: { package: spec, options: { backstop: false } } })
  try {
    await using scope = new AsyncDisposableStack()
    const host = new QaHost(env, AbortSignal.timeout(RUN_CAP_MS))
    scope.defer(() => host.close())
    const feed = await host.events()
    await host.plugin()
    await writeFile(join(env.work, "loop.txt"), "loop guard fixture\n")
    const tui = await openTui(env, { cols: 160, rows: 48 })

    const cursor = feed.events.length
    await tui.type(LOOP_PROMPT.slice(0, 60))
    await tui.type(LOOP_PROMPT.slice(60), LOOP_PROMPT.slice(-40))
    tui.terminal.write("\r")
    const started = await feed.wait("session.execution.started", { after: cursor })
    const data: unknown = started.data
    const sessionID = isRecord(data) && typeof data.sessionID === "string" ? data.sessionID : undefined
    check(sessionID, "the started event names no session")
    const own = sessionEvent(sessionID)
    const ended = await Promise.race([
      feed.wait("session.execution.interrupted", { after: cursor, match: own }),
      feed.wait("session.execution.succeeded", { after: cursor, match: own }),
    ])
    check(ended.type === "session.execution.interrupted", "the turn ended without a loop-guard interrupt")
    await feed.wait("session.execution.started", { after: feed.events.indexOf(ended), match: own })
    await host.idle({ sessionID })
    const summary = await settled(tui.screen)
    check(summary, "the TUI did not settle")
    for (const line of Object.values(LINES)) row(summary, line)
    await writeEvidence(join(evidence, "default.txt"), `${summary.screen.join("\n")}\n`)
    const interrupted = row(summary, LINES.interrupted)
    await render(env, tui.screen, summary, evidence, {
      "terminal-default": tui.screen.full,
      "loop-guard-reminder": chat(summary, row(summary, LINES.reads), row(summary, LINES.reminder6)),
      "loop-guard-recovery": chat(summary, interrupted, lastRow(summary, " tok/s")),
    })
    await tui[Symbol.asyncDispose]()

    // The detail view lists every read; a failed row shows its error when it is clicked.
    await writeFile(join(env.env.OPENCODE_CONFIG_DIR, "cli.json"), JSON.stringify({ session: { verbosity: "high", grouping: "none" } }))
    const detail = await openTui(env, { cols: 160, rows: 64 }, ["--session", sessionID])
    scope.defer(() => detail[Symbol.asyncDispose]())
    const reads = tools(await host.transcript({ sessionID }, "loop"), "read")
    const failed = reads.flatMap((part, index) =>
      part.state.status === "error" && part.state.error.message.includes(BLOCKED) ? [index] : [])
    check(failed.length > 0, "no read call was blocked")
    await writeEvidence(join(evidence, "reads.json"), `${JSON.stringify(reads.map(part =>
      part.state.status === "error" ? { status: part.state.status, error: part.state.error.message } : { status: part.state.status }), null, 2)}\n`)
    const listed = await settled(detail.screen)
    check(listed && listed.screen.filter(line => line.includes(READ_ROW)).length === reads.length, "the detail view does not list every read")
    // Clicks go from the last failed row up, so an opened error never moves a row that is still to be clicked.
    for (const index of failed.toReversed()) {
      const rows = detail.screen.text(detail.screen.full)
      const y = rows.flatMap((line, at) => line.includes(READ_ROW) ? [at] : [])[index]
      const x = rows[y].indexOf(READ_ROW)
      const shown = plain(rows).split(BLOCKED).length
      detail.terminal.write(`\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`)
      check(await detail.screen.until(() => plain(detail.screen.text(detail.screen.full)).split(BLOCKED).length > shown || undefined),
        `the blocked read row ${index + 1} did not open its error`)
    }
    const opened = await settled(detail.screen)
    check(opened, "the detail view did not settle")
    await writeEvidence(join(evidence, "detail.txt"), `${opened.screen.join("\n")}\n`)
    await render(env, detail.screen, opened, evidence, {
      "terminal-detail": detail.screen.full,
      "loop-guard-blocked": chat(opened, row(opened, READ_ROW), row(opened, LINES.interrupted)),
    })
    console.log(summary.screen.join("\n"))
    console.log(opened.screen.join("\n"))
    console.log(`PASS blocked reads ${failed.map(index => index + 1).join(", ")} of ${reads.length}`)
    console.log(`evidence: ${evidence}`)
    return 0
  } finally {
    console.log(`cleanup: ${JSON.stringify(await env.stop())}`)
  }
}

try {
  process.exitCode = await run()
} catch (error) { // no-excuse-ok: catch -- CLI boundary
  console.error(`FAIL ${error instanceof Error ? error.message : "unknown QA failure"}`)
  process.exitCode = 1
}
