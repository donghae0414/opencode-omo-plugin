import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { parsePatchEdits } from "../../src/comment-checker/runner.ts"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { taskResults } from "./e113.ts"

// E216~E221은 규칙 주입(senpi builtin/rules, `src/rules/`)을 실제 opencode serve에서 본다. 판정은 프로브가 본 주 요청의 system part와
// 세션 기록의 도구 결과, opencode synthetic 메시지이다.

const REGION = "<!--senpi:project-rules:1:start-->"
const ALWAYS = "---\nalwaysApply: true\n---\n"

async function put(host: QaHost, path: string, text: string) {
  const full = path.startsWith("/") ? path : join(host.env.work, path)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, text)
}

/** 같은 경로의 두 표기(그대로, 실제 경로)이다. opencode는 지시문 경로를 실제 경로로 쓴다. */
const keys = (path: string) => [path, realpathSync(path)]

/** 모델이 부른 `name` 도구의 대상 경로(`path`, `patch`는 추가·수정한 파일)와 결과 텍스트를 호출 순서로 짝지은 것이다. */
async function toolResults(host: QaHost, session: Session, name: string, label: string) {
  const parts = tools(await host.transcript(session, `${label}:transcript`), name)
  const results = await taskResults(host, session, label, name)
  const pathsOf = (input: unknown) => {
    const fields = (input ?? {}) as { readonly path?: unknown; readonly patchText?: unknown }
    return typeof fields.patchText === "string" ? parsePatchEdits(fields.patchText).map((edit) => edit.filePath) : [String(fields.path ?? "")]
  }
  const paired = parts.map((part, index) => ({
    paths: pathsOf(part.state.input), status: results[index]?.status, text: results[index]?.text ?? "",
  }))
  host.observations[`${label}:paired`] = paired.map((item) => ({ ...item, text: item.text.slice(-3000) }))
  return paired.filter((item) => item.status === "completed")
}

const count = (text: string, needle: string) => text.split(needle).length - 1

// E216 (a)(d): alwaysApply 규칙(이 플러그인 폴더, 프로젝트 `.omo/rules`, 홈 `~/.omo/rules`)이 모든 주 요청의 마지막 system part에 들어간다.
// opencode가 시스템 프롬프트에 넣은 루트 AGENTS.md는 그 블록에 다시 들어가지 않는다. 프로젝트 `.omo/`는 이 시나리오가 만든 파일만 있어야
// 한다(플러그인은 읽기만 함). 확인한 뒤 지운다. QA 하네스는 남은 `.omo/`를 실패로 본다.
export async function e216(host: QaHost) {
  // opencode는 AGENTS.md 변경을 파일 감시(100ms debounce)로 다시 읽는다. 그래서 세션을 만들기 전에 파일을 둔다.
  await put(host, "AGENTS.md", "E216_ROOT_AGENTS: keep answers short.\n")
  await put(host, ".opencode-omo/rules/always.md", `${ALWAYS}E216_PLUGIN_ALWAYS\n`)
  await put(host, ".omo/rules/always.md", `${ALWAYS}E216_PROJECT_OMO_ALWAYS\n`)
  await put(host, join(host.env.home, ".omo/rules/always.md"), `${ALWAYS}E216_HOME_OMO_ALWAYS\n`)
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  await host.prompt(session, "Reply with the single word E216-ONE.")
  await host.prompt(session, "Reply with the single word E216-TWO.")

  const requests = await host.contexts(session, "contexts")
  check(requests.length >= 2, `the probe saw ${requests.length} primary requests, not two or more`)
  const agents = keys(join(host.env.work, "AGENTS.md"))
  for (const [index, request] of requests.entries()) {
    const rules = request.system.at(-1)
    check(rules !== undefined && rules.head.startsWith(REGION), `request ${index}: the last system part is not the project rules block`)
    for (const marker of ["E216_PLUGIN_ALWAYS", "E216_PROJECT_OMO_ALWAYS", "E216_HOME_OMO_ALWAYS"])
      check(rules.tail.includes(marker), `request ${index}: the rules block has no ${marker}`)
    const order = ["E216_PLUGIN_ALWAYS", "E216_PROJECT_OMO_ALWAYS", "E216_HOME_OMO_ALWAYS"].map((marker) => rules.tail.indexOf(marker))
    check(order[0]! < order[1]! && order[1]! < order[2]!, `request ${index}: the rules are not in plugin, project .omo, home .omo order`)
    check(!rules.instructions.some((path) => agents.includes(path)), `request ${index}: the rules block repeats the root AGENTS.md`)
    const listed = request.system.flatMap((part) => part.instructions).filter((path) => agents.includes(path))
    check(listed.length === 1, `request ${index}: the root AGENTS.md is listed ${listed.length} times in the system prompt, not once`)
  }
  const omo = join(host.env.work, ".omo")
  const files = (await readdir(omo, { recursive: true })).sort()
  host.observations.projectOmo = files
  check(JSON.stringify(files) === JSON.stringify(["rules", "rules/always.md"]), `the project .omo has other entries: ${files.join(", ")}`)
  await rm(omo, { recursive: true, force: true })
}

// E217 (b)(c): `.claude/rules`의 globs 규칙은 맞는 파일의 read 결과 뒤에만 들어가고, 같은 세션의 다음 맞는 파일에는 다시 들어가지 않는다.
export async function e217(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await put(host, ".claude/rules/ts.md", "---\nglobs: src/**/*.ts\n---\nE217_TS_RULE: prefer const.\n")
  await put(host, "notes/n.md", "note\n")
  await put(host, "src/a.ts", "export const a = 1\n")
  await put(host, "src/b.ts", "export const b = 2\n")

  await host.prompt(session, "Use the read tool on notes/n.md, then on src/a.ts, then on src/b.ts, one call at a time. Use no other tool, then reply DONE.")

  const reads = await toolResults(host, session, "read", "reads")
  const of = (suffix: string) => reads.filter((item) => item.paths.some((path) => path.endsWith(suffix)))
  check(of("notes/n.md").length >= 1 && of("src/a.ts").length >= 1 && of("src/b.ts").length >= 1, "the model did not read the three files")
  check(of("notes/n.md").every((item) => !item.text.includes("E217_TS_RULE")), "the notes/n.md result has the TS rule")
  check(of("src/a.ts")[0]!.text.includes("Additional project instructions matched for src/a.ts:"), "the first src/a.ts result has no rules block")
  check(of("src/a.ts")[0]!.text.includes("E217_TS_RULE"), "the first src/a.ts result has no TS rule")
  check(reads.reduce((total, item) => total + count(item.text, "E217_TS_RULE"), 0) === 1, "the TS rule is not in exactly one read result")
}

// E218 (b)(c): `.github/instructions`의 applyTo 규칙은 맞는 파일을 만든 결과 뒤에만 들어가고, 같은 파일의 다음 수정에는 다시 들어가지 않는다.
// opencode는 GPT 모델에게 `edit`·`write` 대신 `patch`를 준다(실측: 첫 실행에서 모델이 write·edit 도구가 없다고 답함). 그래서 `patch`로 본다.
export async function e218(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await put(host, ".github/instructions/py.instructions.md", "---\napplyTo: \"**/*.py\"\n---\nE218_PY_RULE: use type hints.\n")

  await host.prompt(session, [
    "Use the patch tool to add the file notes/a.txt containing hello.",
    "Then use the patch tool to add the file pkg/m.py containing x = 1.",
    "Then use the patch tool to update pkg/m.py, replacing x = 1 with x = 2.",
    "Three separate patch calls, one at a time, one file per call. Use no other tool, then reply DONE.",
  ].join(" "))

  const patches = await toolResults(host, session, "patch", "patches")
  const reads = await toolResults(host, session, "read", "reads")
  const first = (suffix: string) => patches.findIndex((item) => item.paths.some((path) => path.endsWith(suffix)))
  const text = patches[first("notes/a.txt")]
  const pythonIndex = first("pkg/m.py")
  const python = patches[pythonIndex]
  const later = patches.slice(pythonIndex + 1).filter((item) => item.paths.some((path) => path.endsWith("pkg/m.py")))
  check(text !== undefined && python !== undefined && later.length >= 1, "the model did not add both files and then change pkg/m.py")
  check(!text.text.includes("E218_PY_RULE"), "the notes/a.txt patch result has the Python rule")
  check(python.text.includes("Additional project instructions matched for pkg/m.py:") && python.text.includes("E218_PY_RULE"),
    "the first pkg/m.py patch result has no Python rule")
  const total = [...patches, ...reads].reduce((sum, item) => sum + count(item.text, "E218_PY_RULE"), 0)
  check(total === 1, `the Python rule is in ${total} tool results, not one`)
}

// E219 (d): read한 뒤 patch한다. 하위 디렉터리 AGENTS.md는 opencode `read`의 synthetic 메시지로 한 번만 들어가고, 플러그인은 뒤의
// patch에서 그 파일을 다시 넣지 않는다. 같은 디렉터리의 globs 규칙은 플러그인이 한 번 넣는다.
export async function e219(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await put(host, "sub/AGENTS.md", "E219_SUB_AGENTS: answer in one word.\n")
  await put(host, ".claude/rules/sub.md", "---\nglobs: sub/**\n---\nE219_SUB_RULE: keep lines short.\n")
  await put(host, "sub/f.txt", "first\n")

  await host.prompt(session, "Use the read tool on sub/f.txt. Then use the patch tool to update sub/f.txt, replacing first with second. One call at a time. Use no other tool, then reply DONE.")

  const reads = await toolResults(host, session, "read", "reads")
  const edits = await toolResults(host, session, "patch", "patches")
  check(reads.length >= 1 && edits.length >= 1, "the model did not read and patch sub/f.txt")
  const results = [...reads, ...edits]
  check(results.every((item) => !item.text.includes("E219_SUB_AGENTS")), "a tool result repeats the sub/AGENTS.md")
  const ruled = results.reduce((sum, item) => sum + count(item.text, "E219_SUB_RULE"), 0)
  check(ruled === 1, `the sub rule is in ${ruled} tool results, not one`)
  const messages = await host.transcript(session, "messages")
  const injected = messages.filter((message) => message.type === "synthetic" && message.text.includes("E219_SUB_AGENTS"))
  host.observations.injected = injected.map((message) => message.type === "synthetic" ? message.text.slice(0, 200) : "")
  check(injected.length === 1, `opencode injected the sub/AGENTS.md ${injected.length} times, not once`)
}

// E220 (d): patch한 뒤 read한다. 플러그인이 patch 뒤에 하위 디렉터리 AGENTS.md를 opencode와 같은 synthetic 메시지로 넣고
// (`metadata.instruction.paths`), 같은 디렉터리의 뒤 read에서 opencode는 그 파일을 다시 넣지 않는다.
export async function e220(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await put(host, "sub/AGENTS.md", "E220_SUB_AGENTS: answer in one word.\n")
  await put(host, "sub/old.txt", "old\n")

  await host.prompt(session, "Use the patch tool to add the file sub/new.txt containing new. Then use the read tool on sub/old.txt. One call at a time. Use no other tool, then reply DONE.")

  const patches = await toolResults(host, session, "patch", "patches")
  const reads = await toolResults(host, session, "read", "reads")
  check(patches.some((item) => item.paths.some((path) => path.endsWith("sub/new.txt"))) && reads.some((item) => item.paths.some((path) => path.endsWith("sub/old.txt"))),
    "the model did not patch sub/new.txt and then read sub/old.txt")
  const messages = await host.transcript(session, "messages")
  const injected = messages.flatMap((message) => message.type === "synthetic" && message.text.includes("E220_SUB_AGENTS") ? [message] : [])
  host.observations.injected = injected.map((message) => ({ description: message.description, metadata: message.metadata, head: message.text.slice(0, 200) }))
  check(injected.length === 1, `the sub/AGENTS.md is in ${injected.length} synthetic messages, not one`)
  check(injected[0]!.description === "Loaded sub/AGENTS.md", "the synthetic message is not the plugin's patch-time message")
  check(injected[0]!.text.startsWith(`Instructions from: ${realpathSync(join(host.env.work, "sub/AGENTS.md"))}\n`), "the synthetic message is not in the opencode format")
  const order = messages.findIndex((message) => message === injected[0])
  const readAt = messages.findIndex((message) => message.type === "assistant" && message.content.some((part) => part.type === "tool" && part.name === "read"))
  check(order >= 0 && readAt > order, "the synthetic message is not before the read")
}

// E221 (d): 프로젝트 밖 저장소의 파일 두 개를 read한다. opencode는 외부 디렉터리 파일의 read에는 지시문을 찾지 않는다
// (core/src/session/instructions.ts `discover`). 플러그인이 그 저장소의 AGENTS.md를 opencode와 같은 synthetic 메시지로 한 번 넣고, 두 번째 read에서는
// 다시 넣지 않는다. opencode도 같은 description을 쓰므로, 넣은 쪽은 서버 로그의 플러그인 줄(`rules instructions injected`)로 본다.
export async function e221(host: QaHost) {
  const outside = join(host.env.root, "outside")
  await mkdir(join(outside, ".git"), { recursive: true })
  await put(host, join(outside, "AGENTS.md"), "E221_OUTSIDE_AGENTS: answer in one word.\n")
  await put(host, join(outside, "a.txt"), "alpha\n")
  await put(host, join(outside, "b.txt"), "beta\n")
  const agents = realpathSync(join(outside, "AGENTS.md"))
  const session = await host.createSession()
  await host.plugin()

  await host.prompt(session, `Use the read tool on ${join(outside, "a.txt")}, then on ${join(outside, "b.txt")}. One call at a time. Use no other tool, then reply DONE.`)

  const reads = await toolResults(host, session, "read", "reads")
  const of = (name: string) => reads.filter((item) => item.paths.some((path) => path.endsWith(`outside/${name}`)))
  check(of("a.txt").length >= 1 && of("b.txt").length >= 1, "the model did not read both outside files")
  check(reads.every((item) => !item.text.includes("E221_OUTSIDE_AGENTS")), "a read result has the outside AGENTS.md")
  const messages = await host.transcript(session, "messages")
  const injected = messages.flatMap((message) => message.type === "synthetic" && message.text.includes("E221_OUTSIDE_AGENTS") ? [message] : [])
  host.observations.injected = injected.map((message) => ({ description: message.description, metadata: message.metadata, head: message.text.slice(0, 200) }))
  check(injected.length === 1, `the outside AGENTS.md is in ${injected.length} synthetic messages, not one`)
  check(injected[0]!.text.startsWith(`Instructions from: ${agents}\n`), "the synthetic message is not in the opencode format")
  check(JSON.stringify(injected[0]!.metadata) === JSON.stringify({ instruction: { paths: [agents] } }), "the synthetic message does not list the outside AGENTS.md")
  const lines = (await readFile(host.env.serverLog, "utf8")).split("\n").filter((line) => line.includes("rules instructions injected") && line.includes(session.sessionID))
  host.observations.pluginLog = lines
  check(lines.length === 1 && lines[0]!.includes("outside/AGENTS.md"), `the plugin logged ${lines.length} instruction injections for the session, not one for the outside AGENTS.md`)
}
