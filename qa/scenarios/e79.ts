import { mkdir, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, type QaHost, type Session } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { E34_CONFIG } from "./e34.ts"
import { E42_CONFIG } from "./e42.ts"

// E79~E81은 memory 쓰기 알림(omo `memory-write-render.ts`)과 memory 읽기의 `↳ Loaded` 줄(omo `read-classifier-wiring.ts`)을 실제 서버에서 본다.
// 설정은 E34와 같다(Code Mode, 작업 디렉터리 밖은 묻기, 자기 memory repo 읽기는 플러그인이 허용). 이 설정에서 `read`는 바깥 도구이다.
// E82는 E42처럼 `full_codemode`를 켠다. 그때 `read`는 `execute` 스크립트 안에만 있다(실측: E34 설정의 스크립트에서 `tools.read`는
// "Unknown tool 'read'"이다).
export const E79_CONFIG = E34_CONFIG
export const E82_CONFIG = E42_CONFIG
export const E81_OPTIONS = { memory: { write_notice: { enabled: false } } }

const call = (args: string) => `Call the memory tool exactly once with these arguments: ${args}, source "agent". Do not retry. Then reply DONE.`
const CREATE = call('command "create", file_path "system/qa-build.md", description "QA build command", file_text "The build command is bun run build.", reason "remember the build command"')
const RENAME = call('command "rename", old_path "system/qa-build.md", new_path "reference/qa-build.md", reason "move the build note"')
const MISSING = call('command "str_replace", file_path "reference/qa-build.md", old_string "make all", new_string "make", reason "fix the build command"')
const DELETE = call('command "delete", file_path "reference/qa-build.md", reason "drop the build note"')

type Notice = { readonly title: string; readonly message: string; readonly variant: string; readonly sessionID: string }
type ToolPart = {
  readonly name: string
  readonly state: { readonly status: string; readonly input?: Record<string, unknown>; readonly content?: unknown; readonly metadata?: Record<string, unknown> }
}

async function toolParts(host: QaHost, session: Session, label: string): Promise<ToolPart[]> {
  const messages = await host.transcript(session, label)
  return messages.flatMap((message) => (message.type === "assistant" ? message.content.filter((part) => part.type === "tool") : [])) as unknown as ToolPart[]
}

async function setup(host: QaHost) {
  const repo = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory")).paths.repo
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  // 같은 알림 통로로 kibitzer recall 진단(`✦ Kibitzer …`)도 온다. memory 쓰기 알림의 제목은 `●`나 `○`로 시작한다.
  const notices = (after: number) =>
    feed.events.slice(after)
      .filter((event) => event.type === "rpc.opencode-omo-plugin.notice" && sessionEvent(session.sessionID)(event))
      .map((event) => event.data as Notice)
      .filter((notice) => /^[●○] /u.test(notice.title))
  /** 프롬프트 하나를 보내고 그 턴에 온 memory 쓰기 알림을 돌려준다. 알림은 도구 실행 안에서 보내므로 턴이 끝나기 전에 온다. */
  const turn = async (text: string) => {
    const after = feed.events.length
    await host.prompt(session, text)
    return notices(after)
  }
  return { repo, session, turn }
}

// E79: 쓰기마다 info 알림 하나가 온다. 제목, why, 숫자 줄은 omo 문구이다. 모델이 받는 결과는 바뀌지 않는다.
export async function e79(host: QaHost) {
  const { session, turn } = await setup(host)

  const created = await turn(CREATE)
  host.observations.created = created
  check(created.length === 1, `expected one notice for the create, saw ${created.length}`)
  const [notice] = created as [Notice]
  check(notice.variant === "info" && /^● Remembered · \d+(st|nd|rd|th) entry today$/u.test(notice.title), `unexpected create notice title ${notice.title}`)
  const lines = notice.message.split("\n")
  check(lines[0] === "Added 5 lines to system/qa-build.md.", `unexpected create why line ${lines[0]}`)
  check(/^system \d+(\.\d)?K injected · \d+(\.\d)?K total · \d+ files$/u.test(lines[1] ?? ""), `unexpected size line ${lines[1]}`)
  const parts = await toolParts(host, session, "create")
  const results = JSON.stringify(parts.map((part) => part.state.content))
  host.observations.createResult = results
  check(/Memory create committed locally \([0-9a-f]{7}\)\./u.test(results), "the model-facing result lost the local-commit line")
  check(!results.includes("Remembered") && !results.includes("entry today"), "the notice leaked into the model-facing result")

  const renamed = await turn(RENAME)
  host.observations.renamed = renamed
  check(renamed.length === 1 && renamed[0]!.message.split("\n")[0] === "Moved system/qa-build.md to reference/qa-build.md.", "the rename notice is missing or wrong")

  const refused = await turn(MISSING)
  host.observations.refused = refused
  check(refused.length === 1, `expected one notice for the refused write, saw ${refused.length}`)
  check(refused[0]!.title === "○ Not remembered" && refused[0]!.message === "The text to replace was not in that memory." && refused[0]!.variant === "info",
    `unexpected refusal notice ${JSON.stringify(refused[0])}`)

  const deleted = await turn(DELETE)
  host.observations.deleted = deleted
  check(deleted.length === 1 && /^● Let go · \d+(st|nd|rd|th) entry today$/u.test(deleted[0]!.title), "the delete notice is missing or wrong")
  check(deleted[0]!.message.split("\n")[0] === "Cleared reference/qa-build.md (5 lines). One less thing to carry.", `unexpected delete why line ${deleted[0]!.message}`)
}

// E80: 바인딩된 memory repo 안의 파일을 바깥 `read`로 읽으면 결과 metadata의 `loaded`에 repo 기준 경로가 있다.
// `.git` 아래, 작업 디렉터리 파일, repo 밖을 가리키는 링크, 실패한 read에는 없다. 모델이 받는 read 내용은 그대로이다.
export async function e80(host: QaHost) {
  const { repo, session, turn } = await setup(host)
  await turn(CREATE)
  const note = join(repo, "system", "qa-build.md")
  const outside = join(host.env.work, "outside.md")
  const workFile = join(host.env.work, "notes.md")
  await writeFile(outside, "Outside the memory repo.\n")
  await writeFile(workFile, "A work file.\n")
  await mkdir(join(repo, "reference"), { recursive: true })
  await symlink(outside, join(repo, "reference", "escape.md"))
  const missing = join(repo, "system", "missing.md")
  const gitConfig = join(repo, ".git", "config")

  await turn(`Use the read tool directly (not a script) to read the file ${note} once. Then reply DONE.`)
  await turn(
    "Use the read tool directly (not a script) to read each of these files once, one call per file, in this order, and continue after any error: " +
      `${gitConfig}, ${workFile}, ${join(repo, "reference", "escape.md")}, ${missing}. Then reply DONE.`,
  )

  const parts = await toolParts(host, session, "reads")
  const reads = parts.filter((part) => part.name === "read").map((part) => ({
    path: String(part.state.input?.path ?? ""), status: part.state.status, metadata: part.state.metadata, content: part.state.content,
  }))
  host.observations.reads = reads

  const outer = reads.find((read) => read.path === note)
  check(outer?.status === "completed", "the outer memory read did not complete")
  check(JSON.stringify(outer.metadata?.loaded) === JSON.stringify(["system/qa-build.md"]), `the outer memory read has loaded ${JSON.stringify(outer.metadata?.loaded)}`)
  check(JSON.stringify(outer.content).includes("Read file ") && !JSON.stringify(outer.content).includes("Loaded"), "the outer read content changed")
  for (const path of [gitConfig, workFile, join(repo, "reference", "escape.md"), missing]) {
    const read = reads.find((item) => item.path === path)
    check(read !== undefined, `the model did not read ${path}`)
    check(read.metadata?.loaded === undefined, `${path} got loaded ${JSON.stringify(read.metadata?.loaded)}`)
  }
  check(reads.find((item) => item.path === missing)?.status === "error", "the missing-file read did not fail")
}

// E81: `memory.write_notice.enabled`가 false이면 쓰기와 거부에 알림이 없다. 도구 결과는 같다.
export async function e81(host: QaHost) {
  const { session, turn } = await setup(host)
  const created = await turn(CREATE)
  const refused = await turn(call('command "str_replace", file_path "system/qa-build.md", old_string "make all", new_string "make", reason "fix the build command"'))
  host.observations.notices = [...created, ...refused]
  check(created.length === 0 && refused.length === 0, `notices arrived with write_notice off: ${JSON.stringify([...created, ...refused])}`)
  const results = JSON.stringify((await toolParts(host, session, "results")).map((part) => part.state.content))
  check(/Memory create committed locally \([0-9a-f]{7}\)\./u.test(results), "the create did not commit")
}

// E82: `full_codemode`에서 스크립트 안의 `read`로 memory 노트를 읽으면, 그 안쪽 호출의 행(`execute` metadata의 `toolCalls`)에 같은
// `loaded`가 있다. 같은 스크립트의 작업 디렉터리 파일 read에는 없다. 모델이 받는 스크립트 결과는 그대로이다.
export async function e82(host: QaHost) {
  const { repo, session, turn } = await setup(host)
  await turn(CREATE)
  const note = join(repo, "system", "qa-build.md")
  const workFile = join(host.env.work, "notes.md")
  await writeFile(workFile, "A work file.\n")
  await turn(
    `Call the execute tool exactly once with a program that calls the read tool with path "${note}", then calls the read tool with path "${workFile}", ` +
      "and returns both read results unchanged. Do not call any other tool and do not retry. Then reply DONE.",
  )
  const parts = await toolParts(host, session, "scripted")
  const calls = parts.filter((part) => part.name === "execute").flatMap((part) => {
    const items = part.state.metadata?.toolCalls
    return Array.isArray(items) ? (items as Array<{ tool: string; status: string; input?: { path?: string }; metadata?: Record<string, unknown> }>).filter((item) => item.tool === "read") : []
  })
  host.observations.scriptedReads = calls
  const inner = calls.find((item) => item.input?.path === note)
  check(inner?.status === "completed", "no completed read of the memory note inside the script")
  check(JSON.stringify(inner.metadata?.loaded) === JSON.stringify(["system/qa-build.md"]), `the scripted memory read has loaded ${JSON.stringify(inner.metadata?.loaded)}`)
  const plain = calls.find((item) => item.input?.path === workFile)
  check(plain !== undefined, "no read of the work file inside the script")
  check(plain.metadata?.loaded === undefined, `the scripted work-file read got loaded ${JSON.stringify(plain.metadata?.loaded)}`)
  const output = JSON.stringify(parts.filter((part) => part.name === "execute").map((part) => part.state.content))
  check(output.includes("The build command is bun run build.") && !output.includes("Loaded"), "the script result changed")
}
