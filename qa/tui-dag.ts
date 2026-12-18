// 이 플러그인을 로드한 실제 opencode TUI에서 workflow 화면(결정 Q7)을 확인하고 찍는다. 모델(openai/gpt-6-luna)을 부르므로 로그인이 필요하다.
// TUI 프롬프트로 workflow run 하나를 시작한다(노드 long은 `sleep 30`, 노드 after는 long 뒤). 그 뒤:
// - run이 도는 동안 prompt footer에 omo 머리 줄 한 줄이 보인다(`footer-live`).
// - `/dag`는 run 목록을, `/dag <run_id>`는 wave 트리를 스크롤 패널로 연다(`dag-list`, `dag-detail`). 패널의 텍스트는 서버가 보낸
//   notice의 텍스트와 같다.
// - run이 끝나면 footer 줄이 사라진다(`footer-settled`). 끝난 run의 상세도 찍는다(`dag-detail-settled`).
//   bun run qa/tui-dag.ts   종료 코드 0. PNG와 그 셀 텍스트, receipt.json을 .omo/evidence/tui-dag에 쓴다.
//   QA_PLUGIN_SPEC=<spec>   검사할 플러그인 spec(기본: 이 checkout)
import { join, resolve } from "node:path"
import { QaHost, check, isRecord } from "./lib/e2e-host.ts"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { Screen, openTui, plain, render } from "./lib/tui.ts"
import type { Env } from "./lib/tui.ts"
import { nodePrompt, startText, waitForRun } from "./scenarios/workflow-support.ts"

const RUN_CAP_MS = 600_000
const SIZE = { cols: 160, rows: 48 } as const
const DEFINITION = {
  key: "tui-dag",
  name: "TUI dag",
  nodes: [
    { id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 30` with your shell tool, then reply with the single word LONG-DONE.") },
    { id: "after", category: "quick", dependsOn: ["long"], prompt: nodePrompt("Reply with the single word AFTER-DONE.") },
  ],
} as const
const LIVE_ROW = "▶ TUI dag running wave 1/2 0/2 done, 1 running"
/** 패널의 머리 행: 제목, 빈칸, 닫는 키이다. */
const HEAD = /\/dag +esc/
const ESCAPE = "\x1b"

const spec = process.env.QA_PLUGIN_SPEC ?? resolve(import.meta.dir, "..")
const evidence = resolve(import.meta.dir, "../.omo/evidence/tui-dag")

type Tui = Awaited<ReturnType<typeof openTui>>
type Feed = Awaited<ReturnType<QaHost["events"]>>
type View = { readonly bytes: number; readonly screen: string[] }

const view = (screen: Screen): View => ({ bytes: screen.bytes, screen: screen.text(screen.full) })

async function shoot(env: Env, screen: Screen, name: string, shown: View) {
  await writeEvidence(join(evidence, `${name}.txt`), `${shown.screen.join("\n")}\n`)
  await render(env, screen, shown, evidence, { [name]: screen.full })
}

/** `/dag <args>`를 TUI 프롬프트로 보내고, 서버가 보낸 그 notice의 줄들을 돌려준다. */
async function dag(tui: Tui, feed: Feed, args: string): Promise<readonly string[]> {
  const cursor = feed.events.length
  // 명령 이름 뒤의 공백은 명령 팝업을 닫는다. 그래서 Enter가 줄 전체를 보낸다.
  await tui.type("/dag")
  await tui.type(` ${args}`, `/dag ${args}`.trimEnd())
  tui.terminal.write("\r")
  const notice: unknown = (await feed.wait("rpc.opencode-omo-plugin.notice", { after: cursor })).data
  check(isRecord(notice) && notice.kind === "dag" && typeof notice.message === "string", `the /dag notice is ${JSON.stringify(notice)}`)
  return notice.message.split("\n")
}

/** 패널의 머리 행과 그 아래에 notice의 모든 줄이 있는 화면을 기다린다. */
async function panel(screen: Screen, lines: readonly string[]) {
  const shown = await screen.until(() => view(screen), (current) =>
    current.screen.some((row) => HEAD.test(row)) && lines.every((line) => plain(current.screen).includes(line.trim())))
  check(shown && shown.screen.some((row) => HEAD.test(row)), "the /dag panel did not open")
  check(lines.every((line) => plain(shown.screen).includes(line.trim())), "the /dag panel does not show every line of the notice")
  return shown
}

async function close(tui: Tui) {
  tui.terminal.write(ESCAPE)
  const closed = await tui.screen.until(() => view(tui.screen), (current) => !current.screen.some((row) => HEAD.test(row)))
  check(closed && !closed.screen.some((row) => HEAD.test(row)), "the escape key did not close the /dag panel")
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

    // given: TUI 프롬프트로 run을 시작한다. 부모는 run을 시작하고 턴을 끝낸다.
    await tui.type(startText(DEFINITION), "Call the workflow tool")
    tui.terminal.write("\r")
    const running = await waitForRun(host, "running", (record) => record.runKey === DEFINITION.key &&
      record.nodes.some((item) => item.id === "long" && item.state === "running"))
    receipt.runId = running.runId

    // then: footer에 머리 줄 한 줄이 있다
    const live = await screen.until(() => view(screen), (current) => current.screen.some((row) => row.includes(LIVE_ROW)))
    check(live && live.screen.some((row) => row.includes(LIVE_ROW)), `the footer did not show ${JSON.stringify(LIVE_ROW)}`)
    receipt.footerLive = live.screen.find((row) => row.includes(LIVE_ROW))
    await shoot(env, screen, "footer-live", live)

    // when / then: `/dag`는 목록 패널, `/dag <run_id>`는 상세 패널이다
    const list = await dag(tui, feed, "")
    receipt.list = list
    await shoot(env, screen, "dag-list", await panel(screen, list))
    await close(tui)
    const detail = await dag(tui, feed, running.runId)
    receipt.detail = detail
    await shoot(env, screen, "dag-detail", await panel(screen, detail))
    await close(tui)

    // then: run이 끝나면 footer 줄이 사라진다
    await waitForRun(host, "done", (record) => record.runId === running.runId && record.status === "completed", 360_000)
    const settled = await screen.until(() => view(screen), (current) => !current.screen.some((row) => row.includes("TUI dag ")))
    check(settled && !settled.screen.some((row) => row.includes("TUI dag ")), "the footer line stayed after the run settled")
    await shoot(env, screen, "footer-settled", settled)
    const done = await dag(tui, feed, running.runId)
    receipt.detailSettled = done
    await shoot(env, screen, "dag-detail-settled", await panel(screen, done))
    await close(tui)

    await writeEvidence(join(evidence, "receipt.json"), `${JSON.stringify({ pass: true, ...receipt }, null, 2)}\n`)
    console.log(`PASS the footer showed ${JSON.stringify(LIVE_ROW)} while the run was live and nothing after it settled`)
    console.log(`PASS /dag opened the run list (${list.length} lines) and /dag ${running.runId} the wave tree (${detail.length} lines) as panels`)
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
