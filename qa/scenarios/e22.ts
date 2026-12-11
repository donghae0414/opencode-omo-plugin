import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

// gate reviewer는 파일을 읽고, 명령을 실행하고, 보고서를 쓴다. 그 도구 호출과 보고서 파일이 증거이다.
export async function e22(host: QaHost) {
  // given
  await writeFile(join(host.env.work, "hello.txt"), "hello\n")
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  const reviewer = await host.agent("gate-reviewer", "gateReviewer")
  check(reviewer.mode === "subagent" && reviewer.model === undefined, "gate-reviewer is not a model-less subagent")

  // when
  const assignment = [
    "Goal: the file hello.txt in the working directory contains exactly the line hello.",
    "Success criterion C1: running `cat hello.txt` with the shell tool prints hello.",
    "Evidence: none was captured; reproduce it yourself with the shell tool.",
    "Review the work against C1 and write your gate report.",
  ].join(" ")
  await host.prompt(session, `Call the subagent tool exactly once with agent "gate-reviewer", description "gate review check", and the prompt ${JSON.stringify(assignment)}. After the subagent call returns, end your turn without any other tool call.`)

  // then
  const parent = await host.transcript(session, "parent")
  const call = tools(parent, "subagent").find((part) => part.state.status === "completed" && part.state.input.agent === "gate-reviewer")
  check(call?.state.status === "completed", "the parent did not start a gate-reviewer subagent")
  const child = isRecord(call.state.metadata) ? call.state.metadata.sessionID : undefined
  check(typeof child === "string", "the gate-reviewer subagent call has no child session id")
  await host.idle({ sessionID: child })
  const messages = await host.transcript({ sessionID: child }, "gateReviewer")
  const shell = tools(messages, "shell").filter((part) => part.state.status === "completed")
  const execute = tools(messages, "execute").filter((part) => part.state.status === "completed")
  check(shell.length + execute.length > 0, "the gate reviewer ran no command")
  const reports = await readdir(join(host.env.work, ".omo", "evidence")).catch(() => [] as string[])
  const report = reports.find((name) => name.endsWith("gate-review.md"))
  check(report !== undefined, "the gate reviewer wrote no .omo/evidence/*gate-review.md report")
  const text = await readFile(join(host.env.work, ".omo", "evidence", report), "utf8")
  host.observations.report = { name: report, text: text.slice(0, 4000) }
  check(/recommendation/i.test(text) && /APPROVE/.test(text), "the report has no APPROVE recommendation")
}
