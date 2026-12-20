// 이 플러그인을 로드한 실제 opencode TUI에서 P4 화면(omo `/tasks`, `/task-kill`, side panel AGENTS 칸)을 확인하고 찍는다. 모델(openai/gpt-6-luna)을
// 부르므로 로그인이 필요하다. TUI 프롬프트로 background task 자식 둘을 시작한다(`TUI sleeper`: `sleep 240`, `TUI quick`: 바로 답함). 그 뒤:
// - sidebar의 AGENTS 칸에 두 자식이 omo 줄(`● TUI sleeper  <경과>`, `✓ TUI quick  <시간>`)로 보인다(`sidebar-agents`).
// - `/tasks`는 두 자식의 omo 줄을 스크롤 패널로 연다(`tasks-panel`). 패널의 텍스트는 서버가 보낸 notice의 텍스트와 같다.
// - AGENTS 칸의 `TUI quick` 줄을 마우스로 누르면 카드와 자식의 전체 기록이 열린다(`agent-card`).
// - `/task-kill`은 선택 dialog(`task-kill-select`), 확인 dialog(`task-kill-confirm`), toast `Cancelled <id>.`(`task-kill-toast`)의 순서이다.
//   그 뒤 서버에서 자식 실행이 interrupted로 끝나고 기록이 cancelled이다. AGENTS 칸의 줄은 `- TUI sleeper`가 된다(`sidebar-after-kill`).
//   bun run qa/tui-tasks.ts   종료 코드 0. PNG와 그 셀 텍스트, receipt.json을 .omo/evidence/tui-tasks에 쓴다.
//   QA_PLUGIN_SPEC=<spec>     검사할 플러그인 spec(기본: 이 checkout)
import { join, resolve } from "node:path"
import { sessionEvent } from "./lib/e2e-events.ts"
import { QaHost, check, isRecord } from "./lib/e2e-host.ts"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { Screen, openTui, plain, render } from "./lib/tui.ts"
import type { Env } from "./lib/tui.ts"
import { children } from "./scenarios/e113.ts"
import { taskRecord } from "./scenarios/e124.ts"

const RUN_CAP_MS = 600_000
const SIZE = { cols: 160, rows: 48 } as const
const SLEEPER = { category: "quick", run_in_background: true, task_summary: "TUI sleeper",
  prompt: "Run the shell command `sleep 240` with your shell tool, then reply with the single word TUI-SLEEPER-LATE." }
const QUICK = { category: "quick", run_in_background: true, task_summary: "TUI quick",
  prompt: "Reply with the single word TUI-QUICK-DONE and use no tools." }
const START = `Call the task tool exactly twice: first with these exact arguments: ${JSON.stringify(SLEEPER)}, then with these exact arguments: ${JSON.stringify(QUICK)}. Then end your turn without any other tool call.`
const ESCAPE = "\x1b"
const NOTICE_CAP_MS = 60_000
const SLEEPER_ROW = /● TUI sleeper {2}\d+s/
const QUICK_ROW = /✓ TUI quick {2}\d+s/
const AGENTS_HEAD = /AGENTS {2}1 running · 1 done/
/** 패널의 머리 행: 제목, 빈칸, 닫는 키이다. */
const TASKS_HEAD = /\/tasks +esc/
const CARD_HEAD = /TUI quick {2}\(agent\) +esc/

const spec = process.env.QA_PLUGIN_SPEC ?? resolve(import.meta.dir, "..")
const evidence = resolve(import.meta.dir, "../.omo/evidence/tui-tasks")

type Tui = Awaited<ReturnType<typeof openTui>>
type View = { readonly bytes: number; readonly screen: string[] }

/** 셀 행의 글자만 이은 것이다. 패널이 긴 줄을 어디서 줄바꿈하든 같은 값이다. */
const compact = (rows: readonly string[]) => plain(rows).replace(/\s/g, "")
const view = (screen: Screen): View => ({ bytes: screen.bytes, screen: screen.text(screen.full) })

async function shoot(env: Env, screen: Screen, name: string, shown: View) {
  await writeEvidence(join(evidence, `${name}.txt`), `${shown.screen.join("\n")}\n`)
  await render(env, screen, shown, evidence, { [name]: screen.full })
}

async function seen(tui: Tui, label: string, done: (rows: readonly string[]) => boolean, env: Env) {
  const shown = await tui.screen.until(() => view(tui.screen), (current) => done(current.screen))
  if (!shown || !done(shown.screen)) {
    await shoot(env, tui.screen, `stuck-${label}`, view(tui.screen))
    check(false, `the TUI did not show ${label}`)
  }
  return shown
}

/** TUI 명령(keymap slash)이다. 명령 이름을 치고, 명령 팝업이 그 명령을 고른 채로 Enter를 보낸다. */
async function slash(tui: Tui, name: string, description: string) {
  await tui.type(`/${name}`)
  const listed = await tui.screen.until(() => view(tui.screen), (current) => plain(current.screen).includes(description))
  check(listed && plain(listed.screen).includes(description), `the command popup does not list /${name}`)
  tui.terminal.write("\r")
}

/**
 * 서버 명령이다. 팝업이 닫히기 전의 Enter는 팝업의 명령을 고를 뿐이다. 그래서 명령 이름 뒤의 공백으로 팝업을 닫고,
 * 닫힌 뒤에 Enter로 줄 전체를 보낸다(`qa/tui-dag.ts`와 같다).
 */
async function serverCommand(tui: Tui, name: string, description: string) {
  await tui.type(`/${name}`)
  await tui.type(" ", `/${name}`)
  const closed = await tui.screen.until(() => view(tui.screen), (current) => !plain(current.screen).includes(description))
  check(closed && !plain(closed.screen).includes(description), "the command popup did not close")
  tui.terminal.write("\r")
}

/** 화면의 셀에서 `pattern` 줄의 첫 글자를 마우스로 누르고 뗀다(SGR 1006, 1부터 센다). */
function click(screen: Screen, pattern: RegExp) {
  const rows = screen.text(screen.full)
  const y = rows.findIndex((row) => pattern.test(row))
  check(y >= 0, `no row matches ${pattern}`)
  const x = rows[y]!.search(pattern)
  return `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`
}

async function run(): Promise<number> {
  const env = await createQaEnv({ pluginSpec: { package: spec, options: { backstop: false } } })
  try {
    await using scope = new AsyncDisposableStack()
    const host = new QaHost(env, AbortSignal.timeout(RUN_CAP_MS))
    scope.defer(() => host.close())
    const feed = await host.events()
    await host.plugin()
    await using tui = await openTui(env, SIZE)
    const { screen } = tui
    const receipt: Record<string, unknown> = { plugin: host.pluginSources[env.work], size: SIZE }

    // given: TUI 프롬프트로 background 자식 둘을 시작한다. 짧은 자식이 끝나고 긴 자식은 쉘 호출 중이다.
    await tui.type(START, "Call the task tool")
    tui.terminal.write("\r")
    const agents = await seen(tui, "the AGENTS block", (rows) =>
      rows.some((row) => AGENTS_HEAD.test(row)) && rows.some((row) => SLEEPER_ROW.test(row)) && rows.some((row) => QUICK_ROW.test(row)), env)
    receipt.agents = agents!.screen.filter((row) => AGENTS_HEAD.test(row) || SLEEPER_ROW.test(row) || QUICK_ROW.test(row)).map((row) => row.trim())
    await shoot(env, screen, "sidebar-agents", agents!)
    // 부모 턴이 도는 동안의 명령은 턴이 끝날 때까지 기다린다. 그래서 부모가 쉴 때까지 기다린다.
    const roots = (await host.client.session.list({ directory: env.work }, host.options)).data.filter((item) => item.parentID === undefined)
    check(roots.length === 1, `the TUI made ${roots.length} root sessions`)
    await host.idle({ sessionID: roots[0]!.id })

    // when / then: `/tasks`는 두 자식의 omo 줄을 패널로 연다
    const cursor = feed.events.length
    await serverCommand(tui, "tasks", "List session tasks")
    const timeout = Promise.withResolvers<undefined>()
    const timer = setTimeout(() => timeout.resolve(undefined), NOTICE_CAP_MS)
    const event = await Promise.race([feed.wait("rpc.opencode-omo-plugin.notice" as never, { after: cursor }), timeout.promise])
    clearTimeout(timer)
    const notice: unknown = (event as { readonly data?: unknown } | undefined)?.data
    check(isRecord(notice) && notice.kind === "tasks" && typeof notice.message === "string", `the /tasks notice is ${JSON.stringify(notice)}`)
    const lines = (notice.message as string).split("\n")
    receipt.tasks = lines
    check(lines.length === 2 && lines.some((line) => /^TUI sleeper \(st_[0-9a-f]{8}\) category:quick\S* mode:opencode status:running$/.test(line)) &&
      lines.some((line) => /^TUI quick \(st_[0-9a-f]{8}\) category:quick\S* mode:opencode status:completed progress:TUI-QUICK-DONE$/.test(line)),
      `the /tasks rows are ${JSON.stringify(lines)}`)
    const panel = await seen(tui, "the tasks panel", (rows) => rows.some((row) => TASKS_HEAD.test(row)) && lines.every((line) => compact(rows).includes(line.replace(/\s/g, ""))), env)
    await shoot(env, screen, "tasks-panel", panel!)
    tui.terminal.write(ESCAPE)
    await seen(tui, "the closed tasks panel", (rows) => !rows.some((row) => TASKS_HEAD.test(row)), env)

    // when / then: AGENTS 칸의 끝난 자식 줄을 누르면 카드와 전체 기록이 열린다
    tui.terminal.write(click(screen, QUICK_ROW))
    const card = await seen(tui, "the agent card", (rows) => rows.some((row) => CARD_HEAD.test(row)) &&
      compact(rows).includes("status✓finished") && compact(rows).includes("assistant:TUI-QUICK-DONE"), env)
    receipt.card = card!.screen.map((row) => row.trim()).filter((row) => /^(status|elapsed|category|model|runs|id) |^(assistant|tool)/.test(row))
    await shoot(env, screen, "agent-card", card!)
    tui.terminal.write(ESCAPE)
    await seen(tui, "the closed card", (rows) => !rows.some((row) => CARD_HEAD.test(row)), env)

    // when / then: `/task-kill`은 고르고, 확인하고, 알린다. 서버에서 자식이 멈춘다.
    const [sleeperChild] = (await children(host, roots[0]!.id)).filter((item) => item.title?.includes("TUI sleeper"))
    check(sleeperChild !== undefined, "the sleeper child session is unknown")
    const killCursor = feed.events.length
    await slash(tui, "task-kill", "Cancel a session task via selector.")
    const select = await seen(tui, "the task-kill select", (rows) => plain(rows).includes("Cancel which task?") && /TUI sleeper \(st_[0-9a-f]{8}\) running/.test(plain(rows)), env)
    const taskId = plain(select!.screen).match(/TUI sleeper \((st_[0-9a-f]{8})\) running/)?.[1]
    check(taskId !== undefined, "the select has no task id")
    check(!plain(select!.screen).includes("TUI quick ("), "the select offers the finished child")
    await shoot(env, screen, "task-kill-select", select!)
    tui.terminal.write("\r")
    const confirm = await seen(tui, "the task-kill confirm", (rows) => plain(rows).includes("Cancel task") && plain(rows).includes(`Cancel ${taskId}?`), env)
    await shoot(env, screen, "task-kill-confirm", confirm!)
    tui.terminal.write("\r")
    const toast = await seen(tui, "the task-kill toast", (rows) => plain(rows).includes(`Cancelled ${taskId}.`), env)
    await shoot(env, screen, "task-kill-toast", toast!)
    const ended = await feed.wait(["session.execution.interrupted", "session.execution.succeeded"], { after: killCursor, match: sessionEvent(sleeperChild.id) })
    check(ended.type === "session.execution.interrupted", `the child execution ended as ${ended.type}`)
    const record = await taskRecord(host, taskId)
    receipt.killed = { taskId, childSession: sleeperChild.id, execution: ended.type, status: record.status, error_message: record.error_message }
    check(record.status === "cancelled" && record.error_message === "/task-kill", `the record is ${JSON.stringify(receipt.killed)}`)
    const after = await seen(tui, "the cancelled row", (rows) => rows.some((row) => /- TUI sleeper {2}\d+s/.test(row)) && rows.some((row) => /AGENTS {2}2 done/.test(row)), env)
    await shoot(env, screen, "sidebar-after-kill", after!)

    await writeEvidence(join(evidence, "receipt.json"), `${JSON.stringify({ pass: true, ...receipt }, null, 2)}\n`)
    console.log(`PASS the sidebar showed ${JSON.stringify(receipt.agents)}`)
    console.log(`PASS /tasks opened ${lines.length} omo rows as a panel and a click opened the TUI quick card with its transcript`)
    console.log(`PASS /task-kill selected, confirmed and cancelled ${taskId}; the child execution was interrupted and the record is cancelled`)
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
