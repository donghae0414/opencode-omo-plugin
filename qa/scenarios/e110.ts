import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { runs, waitForRun, type RunRecord } from "./workflow-support.ts"

// `full_codemode`를 켜서 스킬의 Code Mode 프로그램(`tools.read`, `tools.workflow`)을 그대로 쓸 수 있게 한다. 권한은 QA 기본값(모두 허용)이다.
// E101의 E34 권한은 작업 디렉터리 밖 읽기를 묻는다. 스킬의 references 파일은 플러그인 디렉터리에 있으므로 그 물음에서 멈춘다(실측).
export const E110_CONFIG = { experimental: { full_codemode: true } }
const NIGHTLY_AUDIT = {
  key: "nightly-audit",
  name: "Nightly audit",
  nodes: [
    {
      id: "audit",
      category: "quick",
      prompt: "TASK: Write the file notes/audit-{{key}}.md in the working directory with the single line audited {{key}}. DELIVERABLE: that file. " +
        "SCOPE: write only notes/audit-{{key}}.md. VERIFY: read the file back. STOP WHEN: the file holds that line.",
    },
    {
      id: "verify",
      category: "quick",
      dependsOn: ["audit"],
      prompt: "TASK: Check that notes/audit-{{key}}.md in the working directory holds the line audited {{key}}. DELIVERABLE: the reply CONFIRMED or REFUTED. " +
        "SCOPE: read notes/audit-{{key}}.md; write nothing. VERIFY: a missing file is REFUTED. STOP WHEN: you have replied.",
    },
  ],
}
const ROTATED = /^nightly-audit-\d{8}-\d{6}$/

type StoredNode = RunRecord["nodes"][number] & { readonly prompt?: string }

// 프로젝트 `.omo/dags`에 저장한 그래프를 사용자가 이름으로 두 번 실행한다. 실행마다 키가 `nightly-audit-<UTC YYYYMMDD-HHmmss>`로 바뀌어
// 새 run이 시작되고, 노드 프롬프트의 `{{key}}`가 그 키로 채워진다(조사 E104, 이 레인의 번호 E110).
export async function e110(host: QaHost) {
  // given: 저장한 그래프
  await mkdir(join(host.env.work, ".omo", "dags"), { recursive: true })
  await writeFile(join(host.env.work, ".omo", "dags", "nightly-audit.json"), `${JSON.stringify(NIGHTLY_AUDIT, null, 2)}\n`)
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()

  // when: mass-ulw 스킬을 첨부하고 같은 요청을 두 번 보낸다. 요청마다 새 run이 끝나고 부모의 턴이 끝날 때까지 기다린다.
  const seen: RunRecord[] = []
  for (const label of ["first", "second"]) {
    const before = new Set((await runs(host)).map((item) => item.runId))
    await host.client.session.prompt({ sessionID: session.sessionID, text: "Run the saved graph nightly-audit.", skills: [{ id: "mass-ulw" }] }, host.options)
    const cursor = feed.events.length
    await host.idle(session)
    const fresh = (item: RunRecord) => !before.has(item.runId) && item.status === "completed"
    const settled = (await runs(host)).find(fresh)
    const run = settled ?? await waitForRun(host, label, fresh)
    if (settled === undefined) {
      await feed.wait("session.execution.succeeded", { after: cursor, match: (event) => (event as { data?: { sessionID?: string } }).data?.sessionID === session.sessionID })
      await host.idle(session)
    }
    seen.push(run)
  }
  host.observations.runs = seen.map((run) => ({ runId: run.runId, runKey: run.runKey, status: run.status, prompts: (run.nodes as readonly StoredNode[]).map((item) => item.prompt) }))

  // then: 두 run은 서로 다른 회전 키를 가진다
  const [first, second] = seen as [RunRecord, RunRecord]
  check(first.runId !== second.runId && first.runKey !== second.runKey, `the two requests reused one run: ${first.runKey}, ${second.runKey}`)
  check(ROTATED.test(first.runKey) && ROTATED.test(second.runKey), `a run key is not rotated: ${first.runKey}, ${second.runKey}`)

  // then: 각 run의 노드 프롬프트에 자리표시자가 없고 그 run의 키가 있으며, 노드가 그 키의 파일을 썼다
  for (const run of seen) {
    const nodes = run.nodes as readonly StoredNode[]
    check(nodes.length === 2 && nodes.every((item) => item.prompt?.includes(run.runKey) && !item.prompt.includes("{{")), `run ${run.runKey} has unfilled node prompts`)
    const text = await readFile(join(host.env.work, "notes", `audit-${run.runKey}.md`), "utf8").catch(() => "")
    check(text.trim() === `audited ${run.runKey}`, `notes/audit-${run.runKey}.md is wrong: ${JSON.stringify(text)}`)
  }

  // then: 부모가 저장 그래프를 읽고 시작한 호출을 기록한다(Code Mode 프로그램인지 직접 호출인지)
  const messages = await host.transcript(session, "parent")
  host.observations.parentTools = messages.flatMap((message) => message.type === "assistant" ? message.content.flatMap((part) =>
    part.type === "tool" ? [{ name: part.name, status: part.state.status, input: isRecord(part.state) ? part.state.input : undefined }] : []) : [])
}
