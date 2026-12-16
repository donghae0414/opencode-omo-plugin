// 실제 opencode TUI에서 플러그인 `/compact <지시문>`(오너 결정 Q5)을 입력한다. TUI는 인자가 있는 `/compact`를 서버 명령으로 보내고,
// 플러그인은 지시문을 다음 압축의 요약 프롬프트 끝에 `<custom-instructions>`로 붙인다. 압축이 끝난 채팅 화면을 찍는다.
//   bun run qa:tui-compact   종료 코드 0. tui-compact.png, 전체 화면, 그 셀 텍스트, generate.json(요약 프롬프트의 끝)을
//                            .omo/evidence/tui-compact에 쓴다.
import { join, resolve } from "node:path"
import { sessionEvent } from "./lib/e2e-events.ts"
import { QaHost, check, isRecord, type ProbedRequest } from "./lib/e2e-host.ts"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { openTui, plain, render } from "./lib/tui.ts"
import { E68_CONFIG, bigFixture, latestCompaction } from "./scenarios/e68.ts"

const RUN_CAP_MS = 600_000
const INSTRUCTIONS = "Keep the marker ZULU-5521 verbatim in the summary."
const spec = process.env.QA_PLUGIN_SPEC ?? resolve(import.meta.dir, "..")
const probe = resolve(import.meta.dir, "probe")
const evidence = resolve(import.meta.dir, "../.omo/evidence/tui-compact")

async function run() {
  const env = await createQaEnv({ pluginSpec: spec, plugins: ["-opencode.goal", spec, probe], config: E68_CONFIG })
  try {
    await using scope = new AsyncDisposableStack()
    const host = new QaHost(env, AbortSignal.timeout(RUN_CAP_MS))
    scope.defer(() => host.close())
    const feed = await host.events()
    await host.plugin()
    await host.plugin(env.work, "qa-tool-probe")
    // given: 남길 꼬리(20,000 토큰)를 넘는 기록이 있는 세션
    const session = await host.createSession()
    await host.prompt(session, "Please remember the codeword ALPHA-4410 for later. Just acknowledge it briefly; no tools needed.")
    for (const name of ["tui-a.txt", "tui-b.txt", "tui-c.txt"]) {
      const path = await bigFixture(env.work, name)
      await host.prompt(session, `Please read the file "${path}" once (no offset or limit) and tell me in one short sentence what its lines look like.`)
    }

    // when: TUI에서 지시문을 준 `/compact`
    await using tui = await openTui(env, { cols: 160, rows: 48 }, ["--session", session.sessionID])
    const cursor = feed.events.length
    await tui.type(`/compact ${INSTRUCTIONS}`)
    tui.terminal.write("\r")
    const done = await feed.wait(["session.compaction.ended", "session.compaction.failed"], { after: cursor, match: sessionEvent(session.sessionID) })
    check(done.type === "session.compaction.ended", "the compaction from the TUI did not finish")
    await host.idle(session)

    // then: 요약 프롬프트 끝에 지시문이 있고 요약은 플러그인이 썼다
    const generates = await host.client.rpc.call({
      rpcID: "qa-tool-probe", method: "contexts", location: { directory: env.work }, input: { sessionID: session.sessionID, kind: "generate" },
    }, host.options)
    const requests = isRecord(generates.output) && Array.isArray(generates.output.requests) ? generates.output.requests as ProbedRequest[] : []
    const tails = requests.map((request) => request.messages.at(-1)?.tail ?? "")
    await writeEvidence(join(evidence, "generate.json"), `${JSON.stringify({ requests: requests.length, promptTails: tails.map((tail) => tail.slice(-400)) }, null, 2)}\n`)
    check(tails.some((tail) => tail.endsWith(`<custom-instructions>\n${INSTRUCTIONS}\n</custom-instructions>`)), "no summary prompt ends with the instructions typed in the TUI")
    const { compaction } = await latestCompaction(host, session, "tui")
    check(typeof compaction.metadata?.["keepID"] === "string", "the compaction was not summarized by the plugin")

    const view = await tui.screen.until(() => {
      const rows = tui.screen.text(tui.screen.full)
      return plain(rows).includes("esc interrupt") ? undefined : { bytes: tui.screen.bytes, screen: rows }
    })
    check(view, "the TUI did not settle")
    await writeEvidence(join(evidence, "screen.txt"), `${view.screen.join("\n")}\n`)
    await render(env, tui.screen, view, evidence, { "tui-compact": tui.screen.full })
    console.log(view.screen.join("\n"))
    console.log(`PASS /compact instructions reached the summary prompt; summary has marker: ${(compaction.summary ?? "").includes("ZULU-5521")}`)
    console.log(`evidence: ${evidence}`)
    return 0
  } finally {
    console.log(`cleanup: ${JSON.stringify(await env.stop())}`)
  }
}

process.exitCode = await run()
