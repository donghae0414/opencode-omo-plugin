// 이 플러그인을 로드한 실제 opencode TUI와 웹 UI에서 `task` 도구 줄의 진행 표시와 클릭을 확인하고 찍는다. 모델(openai/gpt-6-luna)을
// 부르므로 로그인이 필요하다. TUI 프롬프트로 foreground task 자식 하나를 시작한다(`Progress probe`: `sleep 60` 뒤에 답함). 그 뒤:
// - 자식 세션이 생기면 플러그인이 `progress`로 그 id를 보낸다. 서버의 `session.tool.progress` 사건 metadata에 `sessionID`가 있다.
// - 자식이 도는 동안 TUI의 task 줄(`General Subagent — Progress probe`)은 스피너를 돌린다. 스피너의 두 프레임을 찍는다(`tui-running-1`, `-2`).
// - 도는 줄을 마우스로 누르면 자식 세션이 열린다(`tui-running-click`). 부모의 첫 메시지가 사라지고 자식의 프롬프트가 보인다.
// - 웹 UI의 같은 줄을 찍고 누른다(`running-web-*`, `qa/lib/web-ui.ts`). 웹은 `task`를 일반 도구 카드로 그리므로 이동하지 않는다.
// - 자식이 끝나면 결과 metadata에도 `sessionID`가 있다. 부모 세션을 다시 연 TUI에서 끝난 줄(`✓`)을 누르면 자식의 답이 보인다
//   (`tui-done`, `tui-done-click`). 웹에서는 완료 알림 링크가 자식을 연다(`done-web-*`).
//   bun run qa/tui-task-progress.ts   종료 코드 0. PNG와 그 셀 텍스트, receipt.json을 .omo/evidence/tui-task-progress에 쓴다.
//   QA_PLUGIN_SPEC=<spec>             검사할 플러그인 spec(기본: 이 checkout)
//   QA_BASELINE=1                     고치기 전 플러그인을 검사한다. progress 사건과 결과의 `sessionID`가 없고, 줄을 눌러도 자식이
//                                     열리지 않는 것을 확인한다. 증거는 .omo/evidence/tui-task-progress-baseline에 쓴다.
import { join, resolve } from "node:path"
import { sessionEvent } from "./lib/e2e-events.ts"
import { QaHost, check, isRecord } from "./lib/e2e-host.ts"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { Screen, openTui, plain, render } from "./lib/tui.ts"
import type { Env } from "./lib/tui.ts"

const RUN_CAP_MS = 600_000
/** 눌린 줄이 자식을 열지 않는 것을 보는 시간이다. 여는 줄은 다음 화면 갱신에서 자식을 그린다. */
const NO_NAVIGATION_MS = 5_000
const SIZE = { cols: 160, rows: 48 } as const
const TASK = { category: "quick", description: "Progress probe", task_summary: "Progress probe",
  prompt: "Run the shell command `sleep 60` with your shell tool, then reply with the single word PROGRESS-PROBE-DONE." }
const START = `Call the task tool exactly once with these exact arguments: ${JSON.stringify(TASK)}. Then end your turn without any other tool call.`
const PARENT_TEXT = "Call the task tool exactly once"
const ROW = /Subagent — Progress probe/
/** TUI는 도구 줄을 묶음 줄로 접는다. 도는 동안은 `⠹ 1 tool`, 끝난 뒤에는 `+ 2 tools`이다(실측). 눌러서 펼다. */
const GROUP = /(?:\+ |\S )\d+ tools?\b/

const baseline = process.env.QA_BASELINE === "1"
const spec = process.env.QA_PLUGIN_SPEC ?? resolve(import.meta.dir, "..")
const evidence = resolve(import.meta.dir, `../.omo/evidence/tui-task-progress${baseline ? "-baseline" : ""}`)

type Tui = Awaited<ReturnType<typeof openTui>>
type View = { readonly bytes: number; readonly screen: string[] }

const view = (screen: Screen): View => ({ bytes: screen.bytes, screen: screen.text(screen.full) })
const rowText = (rows: readonly string[]) => rows.find((row) => ROW.test(row))?.trim()
/** 자식 세션 화면: 부모의 첫 메시지가 없고 자식의 프롬프트가 있다. */
const childShown = (rows: readonly string[], text: string) => !plain(rows).includes(PARENT_TEXT) && plain(rows).includes(text)

async function shoot(env: Env, screen: Screen, name: string, shown: View) {
  await writeEvidence(join(evidence, `${name}.txt`), `${shown.screen.join("\n")}\n`)
  await render(env, screen, shown, evidence, { [name]: screen.full })
}

async function seen(tui: Tui, label: string, done: (rows: readonly string[]) => boolean, env: Env) {
  const shown = await tui.screen.until(() => view(tui.screen), (current) => done(current.screen))
  if (!shown || !done(shown.screen)) {
    await shoot(env, tui.screen, `stuck-${label.replace(/\W+/g, "-")}`, view(tui.screen))
    check(false, `the TUI did not show ${label}`)
  }
  return shown
}

/** 화면의 셀에서 `pattern` 줄의 첫 글자를 마우스로 누르고 뗀다(SGR 1006, 1부터 센다). */
function click(screen: Screen, pattern: RegExp) {
  const rows = screen.text(screen.full)
  const y = rows.findIndex((row) => pattern.test(row))
  check(y >= 0, `no row matches ${pattern}`)
  const x = rows[y]!.search(pattern)
  return `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`
}

/** 줄을 누르고 자식 세션 화면이 열리는지 본다. 고치기 전 플러그인에서는 열리지 않아야 하므로 정해진 시간만 본다. */
async function clickRow(tui: Tui, text: string) {
  tui.terminal.write(click(tui.screen, ROW))
  const timeout = Promise.withResolvers<undefined>()
  const timer = setTimeout(() => timeout.resolve(undefined), baseline ? NO_NAVIGATION_MS : RUN_CAP_MS)
  const opened = await Promise.race([tui.screen.until(() => view(tui.screen), (current) => childShown(current.screen, text)), timeout.promise])
  clearTimeout(timer)
  return { opened: opened !== undefined && childShown(opened.screen, text), shown: view(tui.screen) }
}

/** 웹 UI 자식 프로세스이다(`qa/lib/web-ui.ts`). QA 환경으로 시작하므로 그 브라우저는 하네스의 정리 대상이다. */
async function web(env: Env, input: { readonly parent: string; readonly child: string; readonly phase: string }) {
  const child = env.track(Bun.spawn([process.execPath, join(import.meta.dir, "lib/web-ui.ts"),
    JSON.stringify({ url: env.url, password: env.password, evidence, ...input })], { env: env.env, stdin: "ignore", stdout: "pipe", stderr: "inherit", timeout: 180_000 }))
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  check(code === 0, `the web UI child failed in phase ${input.phase}`)
  const result: unknown = JSON.parse(out.trim().split("\n").at(-1) ?? "")
  check(isRecord(result), "the web UI child printed no result")
  return result
}

async function taskMetadata(host: QaHost, sessionID: string) {
  const messages = await host.client.session.context({ sessionID }, host.options)
  for (const message of messages as readonly unknown[]) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (isRecord(part) && part.name === "task" && isRecord(part.state)) return { status: part.state.status, metadata: part.state.metadata }
    }
  }
  check(false, "the parent has no task tool part")
}

async function run(): Promise<number> {
  const env = await createQaEnv({ pluginSpec: { package: spec, options: { backstop: false } } })
  try {
    // 검사가 던져도 열린 TUI(PTY), 사건 스트림, progress 구독을 닫는다. 닫지 않으면 bun 프로세스가 끝나지 않는다.
    await using scope = new AsyncDisposableStack()
    const host = new QaHost(env, AbortSignal.timeout(RUN_CAP_MS))
    scope.defer(() => host.close())
    const feed = await host.events()
    await host.plugin()
    // `session.tool.progress`는 저장되지 않는 실시간 사건이다(opencode `publish-stream-event.ts` `progress`). 시작 전에 구독한다.
    const unsubscribe = new AbortController()
    type Progress = { readonly sessionID: string; readonly metadata: Readonly<Record<string, unknown>> }
    const progress: Progress[] = []
    const waiters = new Set<() => void>()
    const subscription = (async () => {
      const signal = AbortSignal.any([host.options.signal, unsubscribe.signal])
      for await (const event of host.client.event.subscribe({ types: ["session.tool.progress"], signal })) {
        const data: unknown = event.data
        if (isRecord(data) && typeof data.sessionID === "string" && isRecord(data.metadata)) {
          progress.push({ sessionID: data.sessionID, metadata: data.metadata })
          for (const wake of waiters) wake()
        }
      }
    })()
    // 스택은 거꾸로 닫는다. 먼저 구독을 끊고(abort) 그 뒤에 루프가 끝나기를 기다린다.
    scope.defer(() => subscription.catch(() => undefined))
    scope.defer(() => unsubscribe.abort())
    /** `sessionID` 세션의 첫 progress 사건이다. 다른 세션(자식의 shell 등)의 progress는 보지 않는다. */
    const progressOf = (sessionID: string) => new Promise<Progress>((resolve) => {
      const look = () => {
        const hit = progress.find((entry) => entry.sessionID === sessionID)
        if (hit === undefined) return
        waiters.delete(look)
        resolve(hit)
      }
      waiters.add(look)
      look()
    })
    const receipt: Record<string, unknown> = { plugin: host.pluginSources[env.work], baseline, size: SIZE }

    // given: TUI 프롬프트로 foreground task 자식 하나를 시작한다
    let root = "", child = "", runningOpened = false
    {
      await using tui = await openTui(env, SIZE)
      const cursor = feed.events.length
      await tui.type(START, PARENT_TEXT)
      tui.terminal.write("\r")
      const roots = async () => (await host.client.session.list({ directory: env.work }, host.options)).data
      const started = await feed.wait("session.execution.started", { after: cursor })
      root = (started.data as { readonly sessionID: string }).sessionID
      const childStart = await feed.wait("session.execution.started", { after: cursor, match: (event) => !sessionEvent(root)(event) })
      child = (childStart.data as { readonly sessionID: string }).sessionID
      const childInfo = (await roots()).find((item) => item.id === child)
      check(childInfo?.parentID === root, `the task child ${child} is not a child of ${root}`)
      receipt.sessions = { parent: root, child }

      // then: 플러그인이 자식 세션 id를 progress로 보낸다(고치기 전 플러그인은 보내지 않는다)
      if (!baseline) {
        // 플러그인은 자식 프롬프트 직후에 보낸다. 자식이 끝날 때까지 부모의 progress가 없으면 실패다.
        const ended = feed.wait(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"],
          { after: cursor, match: sessionEvent(child) }).then(() => undefined)
        const sent = await Promise.race([progressOf(root), ended])
        check(sent?.metadata.sessionID === child && sent.metadata.status === "running", `the progress metadata is ${JSON.stringify(sent)}`)
        receipt.progress = sent.metadata
      }

      // then: 도는 줄은 스피너를 돌린다. 접힌 묶음 줄을 찍고 펼 뒤, 줄의 텍스트가 바뀐 두 화면을 찍는다.
      const folded = await seen(tui, "the running tool group", (rows) => rows.some((row) => ROW.test(row) || GROUP.test(row)), env)
      if (!folded!.screen.some((row) => ROW.test(row))) {
        await shoot(env, tui.screen, "tui-running-group", folded!)
        receipt.group = folded!.screen.find((row) => GROUP.test(row))?.trim()
        tui.terminal.write(click(tui.screen, GROUP))
      }
      const first = await seen(tui, "the running task row", (rows) => rowText(rows) !== undefined, env)
      await shoot(env, tui.screen, "tui-running-1", first!)
      const firstRow = rowText(first!.screen)
      const second = await seen(tui, "the next spinner frame", (rows) => rowText(rows) !== undefined && rowText(rows) !== firstRow, env)
      await shoot(env, tui.screen, "tui-running-2", second!)
      receipt.spinner = [firstRow, rowText(second!.screen)]

      // when / then: 도는 줄을 누르면 자식 세션이 열린다(고치기 전: 열리지 않는다)
      const runningClick = await clickRow(tui, "Run the shell command `sleep 60`")
      await shoot(env, tui.screen, "tui-running-click", runningClick.shown)
      receipt.runningClick = runningClick.opened
      runningOpened = runningClick.opened
      check(runningClick.opened === !baseline, `a click on the running row ${runningClick.opened ? "opened" : "did not open"} the child`)
    }

    // when / then: 웹 UI의 도는 줄. 웹은 task를 일반 도구 카드로 그리므로 눌러도 자식으로 가지 않는다.
    const webRunning = await web(env, { parent: root, child, phase: "running" })
    receipt.webRunning = webRunning
    check(webRunning.rowOpened === false, `the web task card opened the child: ${JSON.stringify(webRunning)}`)

    // then: 자식이 끝나면 결과 metadata에도 자식 세션 id가 있다
    await host.idle({ sessionID: root })
    const done = await taskMetadata(host, root)
    receipt.result = done
    check(done.status === "completed" && isRecord(done.metadata) && done.metadata.sessionID === (baseline ? undefined : child),
      `the task result is ${JSON.stringify(done)}`)

    // when / then: 부모 세션을 다시 연 TUI에서 끝난 줄을 누르면 자식의 답이 보인다
    let doneOpened = false
    {
      await using tui = await openTui(env, SIZE, ["--session", root])
      const listed = await seen(tui, "the finished task row or its group", (rows) => rows.some((row) => ROW.test(row) || GROUP.test(row)), env)
      if (!listed!.screen.some((row) => ROW.test(row))) tui.terminal.write(click(tui.screen, GROUP))
      const finished = await seen(tui, "the finished task row", (rows) => rows.some((row) => ROW.test(row) && row.includes("✓")), env)
      await shoot(env, tui.screen, "tui-done", finished!)
      const doneClick = await clickRow(tui, "PROGRESS-PROBE-DONE")
      await shoot(env, tui.screen, "tui-done-click", doneClick.shown)
      receipt.doneClick = doneClick.opened
      doneOpened = doneClick.opened
      check(doneClick.opened === !baseline, `a click on the finished row ${doneClick.opened ? "opened" : "did not open"} the child`)
    }

    // when / then: 웹 UI의 끝난 줄과 완료 알림 링크
    const webDone = await web(env, { parent: root, child, phase: "done" })
    receipt.webDone = webDone
    check(webDone.noticeOpened === true, `the web notice link did not open the child: ${JSON.stringify(webDone)}`)

    await writeEvidence(join(evidence, "receipt.json"), `${JSON.stringify({ pass: true, ...receipt }, null, 2)}\n`)
    console.log(`PASS progress ${baseline ? "was not sent" : `sent ${JSON.stringify(receipt.progress)}`}; spinner ${JSON.stringify(receipt.spinner)}`)
    console.log(`PASS TUI row click opened the child: running=${runningOpened} done=${doneOpened}`)
    console.log(`PASS web: running ${JSON.stringify(receipt.webRunning)}; done ${JSON.stringify(webDone)}`)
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
