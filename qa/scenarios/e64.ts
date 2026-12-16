import { execFileSync } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { check, isRecord, tools, type QaHost } from "../lib/e2e-host.ts"
import { E42_CONFIG } from "./e42.ts"

// E64는 Code Mode 안쪽 read의 프로젝트 손댐을 실제 서버에서 확인한다(오너 결정 Q2). opencode는 `full_codemode`일 때만 read를 Code
// Mode 카탈로그에 넣는다(E42와 같은 설정). 안쪽 호출도 `execute.after`를 지나고 `codemode: true`와 `input`을 가진다(프로브 기록).
// - 안쪽 read 결과(스크립트가 받는 값)에는 nudge가 없다.
// - 그 nudge는 안쪽 read를 담은 바깥 execute 결과에 붙는다(모델이 보는 결과).
// - 안쪽 read로 grant가 생긴다: 그 뒤 execute 안의 read로 노트를 읽을 때 `external_directory` 묻기가 허용된다.
export const E64_CONFIG = E42_CONFIG

const TOPIC = "Inventory restock rules"
const NOTE_BODY = "E64_NOTE_BODY restock on Mondays"
const once = (call: string) => `${call} Do not call any other tool and do not retry. Then reply with the tool's result or error text verbatim.`

export async function e64(host: QaHost) {
  // given: 자식 프로젝트(`inventory`)와 그 memory repo, 프로젝트 밖의 작업 파일
  const memoryRoot = join(host.env.home, ".opencode-omo", "memory")
  const child = join(host.env.work, "inventory")
  await mkdir(child, { recursive: true })
  await writeFile(join(child, "stock.txt"), "E64_STOCK_OK\n")
  await writeFile(join(host.env.work, "plain.txt"), "E64_PLAIN_OK\n")
  const project = resolveAutoIdentity(child, memoryRoot)
  await mkdir(join(project.paths.repo, "reference"), { recursive: true })
  const note = join(project.paths.repo, "reference", "restock.md")
  await writeFile(note, `---\ndescription: ${TOPIC}\n---\n\n${NOTE_BODY}\n`)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project.paths.repo })
  git("init", "-q")
  git("add", "-A")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Seed inventory notes")
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const session = await host.createSession()

  // when: Code Mode 스크립트가 자식 프로젝트의 파일을 읽는다
  await host.prompt(session, `Call the execute tool exactly once with a program that calls the read tool with path "${join(child, "stock.txt")}" and returns that read call's result unchanged. Do not call any other tool and do not retry. Then reply with the program's result verbatim.`)

  // then: 안쪽 read는 `codemode: true`이고 입력 경로가 있으며, 결과에 nudge가 없다
  const innerEvents = await host.toolEvents(session, "innerEvents")
  const inner = innerEvents.find((event) => event.hook === "after" && event.codemode && event.tool === "read")
  check(inner !== undefined && isRecord(inner.input) && inner.input["path"] === join(child, "stock.txt"), "the Code Mode read did not reach execute.after with its input")
  check(!JSON.stringify(inner).includes("[Project memory:"), "the Code Mode read result carried a nudge")
  check(JSON.stringify(tools(await host.transcript(session, "innerTranscript"), "execute")).includes(`[Project memory: ${child}]`), "the model-facing execute result has no nudge")

  // then: 그 안쪽 read를 담은 바깥 execute 결과에 nudge가 별도 블록으로 붙는다. `full_codemode`에서는 read가 execute 안에서만
  // 불리므로(opencode `codemode/catalog.ts:52-71`, 실측) 모델이 보는 바깥 결과는 execute 결과이다.
  const execute = innerEvents.find((event) => event.hook === "after" && !event.codemode && event.tool === "execute")
  check(execute !== undefined && Array.isArray(execute.content), "the enclosing execute result was not recorded")
  const blocks = execute.content as Array<{ readonly type: string; readonly text?: string }>
  check(blocks.some((block, index) => index > 0 && block.text?.includes(`[Project memory: ${child}]`) && block.text.includes(`- reference/restock.md: ${TOPIC}`)),
    "the enclosing execute result did not carry the nudge")

  // when / then: 안쪽 read로 생긴 grant로, execute 안의 read가 노트를 묻지 않고 읽는다
  await host.prompt(session, `Call the execute tool exactly once with a program that calls the read tool with path "${note}" and returns that read call's result unchanged. Do not call any other tool and do not retry. Then reply with the program's result verbatim.`)
  check(JSON.stringify(tools(await host.transcript(session, "noteTranscript"), "execute")).includes(NOTE_BODY), "the note granted by the Code Mode read was not read")
  const noteDir = `${join(project.paths.repo, "reference")}/*`
  check((await host.permissions(session, "noteEvaluations")).some((entry) =>
    entry.action === "external_directory" && entry.resources.includes(noteDir) && entry.effect === "allow"), "the granted note's external_directory ask was not allowed")
}
