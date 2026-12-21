// 이 플러그인을 로드한 실제 opencode TUI에서 ulw-loop footer 줄(N4, E149)을 확인하고 찍는다. 모델(openai/gpt-6-luna)을 부르므로 로그인이 필요하다.
// TUI 프롬프트로 모델이 goal을 만들고, ulw-loop 계획을 시작하고, workflow run 하나(노드 long은 `sleep 120`)를 시작한다. 그 뒤:
// - run이 도는 동안 prompt footer에 workflow 머리 줄과 `⚡ <spinner> ultraworking` 줄이 같이 보인다(`footer-both`). 이 slot의 항목은
//   한 행에 옆으로 놓인다(첫 실측). 그래서 ultraworking 줄이 잘리지 않고 workflow 줄 뒤에 겹치지 않게 있는지 본다.
//   run의 노드는 이 세션의 task 기록이다. 그래서 그동안 goal·ulw-loop 계속 진행은 넣지 않고(F1, N6) footer는 그대로이다.
// - QA가 엔진으로 계획을 complete로 끝내고 모델이 `ulw_loop` status를 한 번 부르면 ultraworking 줄이 사라지고 workflow 줄은 남는다
//   (`footer-ulw-gone`).
//   bun run qa/tui-ulw-loop.ts   종료 코드 0. PNG와 그 셀 텍스트, receipt.json을 .omo/evidence/tui-ulw-loop에 쓴다.
//   QA_PLUGIN_SPEC=<spec>         검사할 플러그인 spec(기본: 이 checkout)
import { readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { QaHost, check } from "./lib/e2e-host.ts"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { Screen, openTui, plain, render } from "./lib/tui.ts"
import type { Env } from "./lib/tui.ts"
import { completePlan } from "./scenarios/e144.ts"
import { nodePrompt, waitForRun } from "./scenarios/workflow-support.ts"

const RUN_CAP_MS = 600_000
const SIZE = { cols: 160, rows: 48 } as const
const DEFINITION = {
  key: "tui-ulw-loop",
  name: "TUI ulw",
  nodes: [{ id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 120` with your shell tool, then reply with the single word LONG-DONE.") }],
} as const
const START = `Call the create_goal tool exactly once with ${JSON.stringify({ objective: "E149 footer check" })}. ` +
  `Then call the ulw_loop tool exactly once with ${JSON.stringify({ operation: "create-goals", args: { brief: "- a" } })}. ` +
  `Then call the ulw_loop tool exactly once with ${JSON.stringify({ operation: "complete-goals" })}. ` +
  `Then call the workflow tool exactly once with action "start" and this exact definition: ${JSON.stringify(DEFINITION)}. ` +
  "Then end your turn without any other tool call."
const REFRESH = `Call the ulw_loop tool exactly once with ${JSON.stringify({ operation: "status" })}. Then end your turn without any other tool call.`
/** footer의 workflow 머리 줄이다(아이콘과 run 이름). */
const WORKFLOW_ROW = /[▶◌◔·○✓✗⊘] TUI ulw (running|pending)/
/**
 * omo footer 줄이다(spinner 한 칸). 이 하네스의 xterm.js는 ⚡를 1칸으로 그리므로 ⚡의 둘째 칸에는 앞 화면의 글자가 남는다(아래 스트림 검사).
 * 그 글자는 실행마다 다르다(실측: ⚡ 또는 빈칸). 그래서 ⚡ 뒤 한 칸은 어떤 글자이든 받는다.
 */
const ULW_ROW = /⚡.? [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] ultraworking/

const spec = process.env.QA_PLUGIN_SPEC ?? resolve(import.meta.dir, "..")
const evidence = resolve(import.meta.dir, "../.omo/evidence/tui-ulw-loop")

type View = { readonly bytes: number; readonly screen: string[] }
const view = (screen: Screen): View => ({ bytes: screen.bytes, screen: screen.text(screen.full) })
const rowsOf = (shown: View, pattern: RegExp) => shown.screen.flatMap((row, y) => pattern.test(row) ? [y] : [])

async function shoot(env: Env, screen: Screen, name: string, shown: View) {
  await writeEvidence(join(evidence, `${name}.txt`), `${shown.screen.join("\n")}\n`)
  await render(env, screen, shown, evidence, { [name]: screen.full })
}

async function run(): Promise<number> {
  const env = await createQaEnv({ pluginSpec: { package: spec, options: { backstop: false } } })
  try {
    await using scope = new AsyncDisposableStack()
    const host = new QaHost(env, AbortSignal.timeout(RUN_CAP_MS))
    scope.defer(() => host.close())
    await host.plugin()
    await using tui = await openTui(env, SIZE)
    const { screen } = tui
    const receipt: Record<string, unknown> = { plugin: host.pluginSources[env.work], size: SIZE }

    // given: 모델이 goal과 ulw-loop 계획을 만들고 workflow run을 시작한다
    await tui.type(START, "Call the create_goal")
    tui.terminal.write("\r")
    const running = await waitForRun(host, "running", (record) => record.runKey === DEFINITION.key &&
      record.nodes.some((item) => item.id === "long" && item.state === "running"))
    // 플러그인의 내부 작업 세션도 parentID가 없다. 그래서 계획 폴더(`.opencode-omo/ulw-loop/<sessionID>/`)로 TUI 세션을 찾는다.
    const planned = readdirSync(join(env.work, ".opencode-omo", "ulw-loop"), { withFileTypes: true }).filter((entry) => entry.isDirectory())
    check(planned.length === 1, `expected one session plan: ${planned.map((entry) => entry.name).join(", ")}`)
    const session = { id: planned[0]!.name }
    receipt.sessionID = session.id
    receipt.runId = running.runId

    // then: footer에 workflow 줄과 잘리지 않은 ultraworking 줄이 하나씩 있고, 같은 행이면 workflow 줄 뒤에 겹치지 않게 있다
    const both = await screen.until(() => view(screen), (current) => rowsOf(current, WORKFLOW_ROW).length === 1 && rowsOf(current, ULW_ROW).length === 1)
    check(both && rowsOf(both, WORKFLOW_ROW).length === 1 && rowsOf(both, ULW_ROW).length === 1,
      `the footer did not show one workflow line and one full ultraworking line: ${JSON.stringify(both?.screen.slice(-8))}`)
    const [workflowRow] = rowsOf(both, WORKFLOW_ROW)
    const [ulwRow] = rowsOf(both, ULW_ROW)
    const footerRow = both.screen[ulwRow!]!
    await shoot(env, screen, "footer-both", both)
    if (workflowRow === ulwRow) {
      const workflowEnd = WORKFLOW_ROW.exec(footerRow)!.index + WORKFLOW_ROW.exec(footerRow)![0].length
      check(ULW_ROW.exec(footerRow)!.index > workflowEnd, "the ultraworking line overlaps the workflow line")
    }
    // ⚡(U+26A1)는 넓은 글자(2칸)이다. opencode TUI는 ⚡를 한 번 쓰고 커서를 2칸 뒤로 옮긴다. 이 하네스의 xterm.js는 Unicode 6 폭을
    // 써서 ⚡를 1칸으로 그리므로 둘째 칸에 앞 화면의 글자가 남는다(셀 텍스트와 PNG에 ⚡가 두 번 보임). 그래서 셀 대신 스트림에서
    // 마지막 ⚡ 다음의 커서 이동이 ⚡의 열 + 2인지 본다. Unicode 9 이상의 터미널에서는 ⚡ 하나가 2칸을 차지한다.
    const raw = screen.stream(both.bytes).toString("latin1")
    const bolt = raw.lastIndexOf(Buffer.from("\u26a1").toString("latin1"))
    const before = [...raw.slice(Math.max(0, bolt - 200), bolt).matchAll(/\x1b\[(\d+);(\d+)H/g)].at(-1)
    const after = /\x1b\[(\d+);(\d+)H/.exec(raw.slice(bolt))
    receipt.boltBytes = JSON.stringify(raw.slice(Math.max(0, bolt - 30), bolt + 60))
    check(before !== undefined && after !== null && after[1] === before[1] && Number(after[2]) === Number(before[2]) + 2 + (raw.slice(raw.lastIndexOf(before[0], bolt) + before[0].length, bolt).replace(/\x1b\[[\d;]*m/g, "").length),
      `opencode did not write ⚡ once as a two-column glyph: ${receipt.boltBytes}`)
    receipt.footerBoth = { workflow: both.screen[workflowRow!]!.trim(), ulw: footerRow.trim(), rows: [workflowRow, ulwRow] }

    // when: 계획이 complete가 되고, 모델이 ulw_loop status를 부른다(도구 결과가 footer를 다시 읽는다)
    await completePlan(host, session.id)
    await tui.type(REFRESH, "Call the ulw_loop")
    tui.terminal.write("\r")

    // then: ultraworking 줄은 사라지고 workflow 줄은 남는다
    const gone = await screen.until(() => view(screen), (current) => rowsOf(current, ULW_ROW).length === 0 && rowsOf(current, WORKFLOW_ROW).length === 1)
    check(gone && rowsOf(gone, ULW_ROW).length === 0, "the ultraworking line stayed after the plan completed")
    check(rowsOf(gone, WORKFLOW_ROW).length === 1, "the workflow line disappeared with the ultraworking line")
    receipt.footerAfter = gone.screen.slice(-6).map((row) => row.trim()).filter(Boolean)
    receipt.plainAfter = plain(gone.screen.slice(-6))
    await shoot(env, screen, "footer-ulw-gone", gone)

    await writeEvidence(join(evidence, "receipt.json"), `${JSON.stringify({ pass: true, ...receipt }, null, 2)}\n`)
    console.log(`PASS the footer showed the workflow line and the full ultraworking line without overlap while the run and the plan were live: ${JSON.stringify(receipt.footerBoth)}`)
    console.log("PASS the ultraworking line disappeared after the plan completed and the workflow line stayed")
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
