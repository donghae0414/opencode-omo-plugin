import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { runs, waitForRun, type RunRecord } from "./workflow-support.ts"

// `full_codemode`를 켜서 스킬의 Code Mode 프로그램(`tools.shell`, `tools.read`, `tools.workflow`)을 그대로 쓸 수 있게 한다. 권한은 QA 기본값(모두 허용)이다.
// E101의 E34 권한은 작업 디렉터리 밖 읽기를 묻는다. 스킬의 references 파일은 플러그인 디렉터리에 있으므로 그 물음에서 멈춘다(실측).
export const E110_CONFIG = { experimental: { full_codemode: true } }
// E110·E111의 서버 env이다. `$OPENCODE_OMO_DAG_LIBRARY`는 없는 폴더와 `library`를 `:`로 나열한다. 실제 omo의 `$OMO_DAG_LIBRARY`도 둔다.
// 스킬은 `$OMO_DAG_LIBRARY`를 읽지 않아야 한다.
export const E110_ENV = ({ root }: { readonly root: string }) => ({
  OPENCODE_OMO_DAG_LIBRARY: `${join(root, "absent")}:${join(root, "library")}`,
  OMO_DAG_LIBRARY: join(root, "omo-library"),
})
const definition = (key: string, file: string) => ({
  key,
  name: "Nightly audit",
  nodes: [
    {
      id: "audit",
      category: "quick",
      prompt: `TASK: Write the file notes/${file}-{{key}}.md in the working directory with the single line audited {{key}}. DELIVERABLE: that file. ` +
        `SCOPE: write only notes/${file}-{{key}}.md. VERIFY: read the file back. STOP WHEN: the file holds that line.`,
    },
    {
      id: "verify",
      category: "quick",
      dependsOn: ["audit"],
      prompt: `TASK: Check that notes/${file}-{{key}}.md in the working directory holds the line audited {{key}}. DELIVERABLE: the reply CONFIRMED or REFUTED. ` +
        `SCOPE: read notes/${file}-{{key}}.md; write nothing. VERIFY: a missing file is REFUTED. STOP WHEN: you have replied.`,
    },
  ],
})
// 같은 이름 `nightly-audit`의 정의가 `$OPENCODE_OMO_DAG_LIBRARY`의 `library`, `$OMO_DAG_LIBRARY`, `$PWD/.opencode-omo/dags`, `$HOME/.opencode-omo/dags`에
// 모두 있다. 조회 순서는 `library`가 먼저이다. 다른 정의는 키와 파일 이름의 앞부분이 달라서 어느 쪽이 쓰였는지 보인다.
const LIBRARY = definition("nightly-audit", "audit")
const OTHERS = ["project", "home", "omo"] as const
const other = (prefix: (typeof OTHERS)[number]) => definition(`${prefix}-nightly-audit`, `${prefix}-audit`)
const ROTATED = /^nightly-audit-\d{8}-\d{6}$/
// 스킬의 library.md 프로그램이 `full_codemode` 없는 Code Mode에서 내는 오류이다. 모델은 프로그램을 옮길 때 문장을 줄이기도 하므로(실측)
// 앞의 `dag library`와 `tools.read`만 본다.
const NO_FULL_CODEMODE = /dag library[^"]*tools\.read/

type StoredNode = RunRecord["nodes"][number] & { readonly prompt?: string }
type ToolPart = { readonly name: string; readonly status: string; readonly input: unknown; readonly output: string }

// 네 폴더에 같은 이름의 그래프를 두고, 사용자가 이름으로 `labels` 수만큼 실행한다. 실행마다 키가
// `nightly-audit-<UTC YYYYMMDD-HHmmss>`로 바뀌어 새 run이 시작되고, 노드 프롬프트의 `{{key}}`가 그 키로 채워진다. 쓰인 정의는 `library` 쪽이다.
async function savedGraph(host: QaHost, labels: readonly string[]) {
  // given: 저장한 그래프 네 개(같은 이름)
  const folders = [
    [join(host.env.root, "library"), LIBRARY],
    [join(host.env.work, ".opencode-omo", "dags"), other("project")],
    [join(host.env.home, ".opencode-omo", "dags"), other("home")],
    [join(host.env.root, "omo-library"), other("omo")],
  ] as const
  for (const [dir, stored] of folders) {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "nightly-audit.json"), `${JSON.stringify(stored, null, 2)}\n`)
  }
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()

  // when: mass-ulw 스킬을 첨부하고 같은 요청을 보낸다. 요청마다 새 run이 끝나고 부모의 턴이 끝날 때까지 기다린다.
  const seen: RunRecord[] = []
  for (const label of labels) {
    const before = new Set((await runs(host)).map((item) => item.runId))
    await host.client.session.prompt({ sessionID: session.sessionID, text: "Run the saved graph nightly-audit.", skills: [{ id: "mass-ulw" }] }, host.options)
    await host.idle(session)
    const cursor = feed.events.length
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

  // 부모가 저장 그래프를 읽고 시작한 호출을 검사보다 먼저 기록한다(Code Mode 프로그램인지 직접 호출인지). 검사가 실패해도 조회 경로가 남는다.
  const messages = await host.transcript(session, "parent")
  const fields = (value: unknown): Readonly<Record<string, unknown>> => isRecord(value) ? value : {}
  const parts: ToolPart[] = messages.flatMap((message) => message.type === "assistant" ? message.content.flatMap((part) =>
    part.type === "tool" ? [{ name: part.name, status: part.state.status, input: fields(part.state).input, output: JSON.stringify(fields(part.state).content ?? fields(part.state).error ?? null) }] : []) : [])
  host.observations.parentTools = parts

  // then: run마다 키가 회전되었고, 키는 다른 폴더가 아닌 `$OPENCODE_OMO_DAG_LIBRARY` 정의의 키이다
  check(new Set(seen.map((run) => run.runKey)).size === seen.length, `the requests reused one run: ${seen.map((run) => run.runKey).join(", ")}`)
  for (const prefix of OTHERS) {
    check(seen.every((run) => !run.runKey.startsWith(`${prefix}-`)),
      `a run used the ${prefix} definition instead of the $OPENCODE_OMO_DAG_LIBRARY one: ${seen.map((run) => run.runKey).join(", ")}`)
  }
  check(seen.every((run) => ROTATED.test(run.runKey)), `a run key is not rotated: ${seen.map((run) => run.runKey).join(", ")}`)

  // then: 각 run의 노드 프롬프트에 자리표시자가 없고 그 run의 키가 있으며, 노드가 그 키의 파일을 썼다. 다른 정의의 파일은 없다.
  for (const run of seen) {
    const nodes = run.nodes as readonly StoredNode[]
    check(nodes.length === 2 && nodes.every((item) => item.prompt?.includes(run.runKey) && !item.prompt.includes("{{")), `run ${run.runKey} has unfilled node prompts`)
    const text = await readFile(join(host.env.work, "notes", `audit-${run.runKey}.md`), "utf8").catch(() => "")
    check(text.trim() === `audited ${run.runKey}`, `notes/audit-${run.runKey}.md is wrong: ${JSON.stringify(text)}`)
  }
  const notes = await readdir(join(host.env.work, "notes")).catch(() => [])
  check(notes.every((file) => OTHERS.every((prefix) => !file.startsWith(`${prefix}-audit-`))), `a node wrote another definition's file: ${notes.join(", ")}`)
  return parts
}

// `full_codemode`에서 저장 그래프를 두 번 실행한다(조사 E104, 이 레인의 번호 E110).
export async function e110(host: QaHost) {
  await savedGraph(host, ["first", "second"])
}

// 기본 설정(`full_codemode` 없음)에서 저장 그래프를 한 번 실행한다. Code Mode에 `Bun`, `tools.read`, `tools.shell`이 없으므로 스킬의
// 프로그램은 오류로 멈추고 `read` 도구로 정의를 직접 읽으라고 안내한다. library.md의 같은 안내 문장을 보고 프로그램을 돌리지 않고
// 바로 `read`를 쓰는 모델도 있다(실측). 둘 다 맞는 길이다. 틀린 길은 없는 도구의 오류를 삼키고 "not found"를 내는 프로그램이다(E111).
export async function e111(host: QaHost) {
  const parts = await savedGraph(host, ["first"])

  // then: 조회 프로그램이 정의를 못 찾았다고 끝난 적이 없고, 모델이 `read` 도구로 `$OPENCODE_OMO_DAG_LIBRARY` 정의를 직접 읽었다
  const failed = parts.findIndex((part) => part.name === "execute" && NO_FULL_CODEMODE.test(part.output))
  host.observations.noFullCodemodeError = failed >= 0
  check(parts.every((part) => !(part.name === "execute" && part.output.includes("dag library: definition") && part.output.includes("not found"))),
    "a lookup program reported the definition as not found")
  const definitionPath = join(host.env.root, "library", "nightly-audit.json")
  check(parts.slice(failed + 1).some((part) => part.name === "read" && JSON.stringify(part.input).includes(definitionPath)),
    "the model did not read the $OPENCODE_OMO_DAG_LIBRARY definition with the read tool")
}
