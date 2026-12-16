import { execFileSync } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { check, isRecord, tools, type ProbedToolEvent, type QaHost } from "../lib/e2e-host.ts"
import { E42_CONFIG } from "./e42.ts"
import { until } from "./e36.ts"

// E64는 Code Mode 안쪽 read의 프로젝트 손댐을 실제 서버에서 확인한다(오너 결정 Q2). opencode는 `full_codemode`일 때만 read를 Code
// Mode 카탈로그에 넣는다(E42와 같은 설정). 안쪽 호출도 `execute.after`를 지나고 `codemode: true`와 `input`을 가진다(프로브 기록).
// - 안쪽 read 결과(스크립트가 받는 값)에는 nudge가 없다.
// - 그 nudge는 안쪽 read를 담은 바깥 execute 결과에 붙는다(모델이 보는 결과).
// - 안쪽 read로 grant가 생긴다: 그 뒤 execute 안의 read로 노트를 읽을 때 `external_directory` 묻기가 허용된다.
// - 바깥 execute 결과의 `metadata.toolCalls`에 안쪽 호출의 `{ tool, status, input }`이 있다(단위 테스트의 가짜 입력 근거).
// - 병렬 execute 두 개는 각자 자기 안쪽 read의 nudge만 받는다. 같은 메시지의 병렬 경우는 모델이 두 호출을 한 메시지로 부를 때만
//   확인한다. 모델이 다른 메시지로 나누면 receipt의 `parallelStep`이 "not verified"이다.
// - 스크립트가 실패한 execute(완료된 결과, `error: true`)도 자기 안쪽 read의 nudge를 받는다.
// - 중단된 execute의 몫은 다음 메시지의 관계없는 결과에 붙지 않는다. 그 프로젝트의 다음 손댐이 nudge를 받는다.
export const E64_CONFIG = E42_CONFIG

const TOPIC = "Inventory restock rules"
const NOTE_BODY = "E64_NOTE_BODY restock on Mondays"
const WAREHOUSE_TOPIC = "Warehouse shelf layout"
const projectNudge = (event: ProbedToolEvent | undefined, dir: string) =>
  Array.isArray(event?.content) && (event.content as Array<{ readonly text?: string }>).some((block) => block.text?.includes(`[Project memory: ${dir}]`) === true)
const innerPaths = (event: ProbedToolEvent) =>
  Array.isArray(event.toolCalls) ? event.toolCalls.flatMap((call) => isRecord(call) && isRecord(call["input"]) && typeof call["input"]["path"] === "string" ? [call["input"]["path"]] : []) : []
const outerExecutes = (events: readonly ProbedToolEvent[]) => events.filter((event) => event.hook === "after" && !event.codemode && event.tool === "execute")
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
  const warehouse = join(host.env.work, "warehouse")
  await mkdir(warehouse, { recursive: true })
  await writeFile(join(warehouse, "bins.txt"), "E64_BINS_OK\n")
  const warehouseProject = resolveAutoIdentity(warehouse, memoryRoot)
  await mkdir(join(warehouseProject.paths.repo, "reference"), { recursive: true })
  await writeFile(join(warehouseProject.paths.repo, "reference", "shelves.md"), `---\ndescription: ${WAREHOUSE_TOPIC}\n---\n\nE64 shelves\n`)
  const warehouseGit = (...args: string[]) => execFileSync("git", args, { cwd: warehouseProject.paths.repo })
  warehouseGit("init", "-q")
  warehouseGit("add", "-A")
  warehouseGit("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Seed warehouse notes")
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
  check(innerPaths(execute).includes(join(child, "stock.txt")) && inner.messageID === execute.messageID,
    "the enclosing execute result did not list its inner read in metadata.toolCalls with the same message")

  // when / then: 안쪽 read로 생긴 grant로, execute 안의 read가 노트를 묻지 않고 읽는다
  await host.prompt(session, `Call the execute tool exactly once with a program that calls the read tool with path "${note}" and returns that read call's result unchanged. Do not call any other tool and do not retry. Then reply with the program's result verbatim.`)
  check(JSON.stringify(tools(await host.transcript(session, "noteTranscript"), "execute")).includes(NOTE_BODY), "the note granted by the Code Mode read was not read")
  const noteDir = `${join(project.paths.repo, "reference")}/*`
  check((await host.permissions(session, "noteEvaluations")).some((entry) =>
    entry.action === "external_directory" && entry.resources.includes(noteDir) && entry.effect === "allow"), "the granted note's external_directory ask was not allowed")

  // when: 한 메시지에서 execute 두 개가 각자 다른 프로젝트의 파일을 읽는다(새 세션이므로 nudge 기록이 없다)
  const parallel = await host.createSession()
  const stock = join(child, "stock.txt")
  const bins = join(warehouse, "bins.txt")
  await host.prompt(parallel, `In ONE response, call the execute tool TWICE as two parallel tool calls in the same message. The first program calls the read tool with path "${stock}" and returns that read call's result unchanged. The second program calls the read tool with path "${bins}" and returns that read call's result unchanged. Do not call any other tool and do not retry. Then reply DONE.`)

  // then: 각 execute 결과는 자기 안쪽 read의 프로젝트 nudge만 가진다. 두 호출을 한 메시지에 넣을지는 모델이 정한다. 그래서
  // 같은 메시지였을 때만 같은 메시지의 병렬 경우를 확인한 것으로 적고, 아니면 `parallelStep`을 "not verified"로 적는다.
  const parallelEvents = outerExecutes(await host.toolEvents(parallel, "parallelEvents"))
  const stockExecute = parallelEvents.find((event) => innerPaths(event).includes(stock))
  const binsExecute = parallelEvents.find((event) => innerPaths(event).includes(bins))
  check(stockExecute !== undefined && binsExecute !== undefined && stockExecute !== binsExecute, "the two execute calls did not each run one inner read")
  const sameMessage = stockExecute.messageID === binsExecute.messageID
  host.observations["parallelSameMessage"] = sameMessage
  host.observations["parallelStep"] = sameMessage ? "verified: both executes ran in one message"
    : "not verified: the model called the executes in different messages, so the same-message case was not exercised"
  check(projectNudge(stockExecute, child) && !projectNudge(stockExecute, warehouse), "the stock execute did not carry only its own project's nudge")
  check(projectNudge(binsExecute, warehouse) && !projectNudge(binsExecute, child), "the bins execute did not carry only its own project's nudge")

  // when: 스크립트가 안쪽 read 뒤에 실패한다
  const failing = await host.createSession()
  await host.prompt(failing, `Call the execute tool exactly once with a program that first calls the read tool with path "${stock}" and then throws new Error("E64_SCRIPT_FAIL"). Do not call any other tool and do not retry. Then reply with the program's result verbatim.`)

  // then: 실패한 execute도 완료된 결과(`error: true`)이고 자기 안쪽 read의 nudge를 가진다
  const failed = outerExecutes(await host.toolEvents(failing, "failingEvents")).find((event) => innerPaths(event).includes(stock))
  check(failed !== undefined && failed.status === "completed" && failed.metadataError === true && JSON.stringify(failed.content).includes("E64_SCRIPT_FAIL"),
    "the failing program did not end as a completed execute result with error: true")
  check(projectNudge(failed, child), "the failing execute result did not carry its inner read's nudge")

  // when: 안쪽 read 뒤에 기다리는 execute를 중단한다
  const interrupted = await host.createSession()
  await host.client.session.prompt({ sessionID: interrupted.sessionID, text: `Call the execute tool exactly once with a program that first calls the read tool with path "${stock}", then calls the shell tool with command "sleep 300", then returns "late". Do not call any other tool and do not retry.` }, host.options)
  const innerRead = await until(async () =>
    (await host.toolEvents(interrupted, "interruptInner")).find((event) => event.hook === "after" && event.codemode && event.tool === "read"), 180_000, host.options.signal)
  check(innerRead !== undefined, "the waiting program's inner read did not complete")
  await host.client.session.interrupt({ sessionID: interrupted.sessionID }, host.options)
  await host.idle(interrupted)
  const stopped = outerExecutes(await host.toolEvents(interrupted, "interruptEvents"))
  host.observations["interruptedStatus"] = stopped.map((event) => event.status ?? "none")
  check(stopped.every((event) => !projectNudge(event, child)), "the interrupted execute carried a nudge")

  // when / then: 다음 메시지의 관계없는 execute는 nudge를 받지 않는다
  const plain = join(host.env.work, "plain.txt")
  await host.prompt(interrupted, `Call the execute tool exactly once with a program that calls the read tool with path "${plain}" and returns that read call's result unchanged. Do not call any other tool and do not retry. Then reply with the program's result verbatim.`)
  const unrelated = outerExecutes(await host.toolEvents(interrupted, "unrelatedEvents")).find((event) => innerPaths(event).includes(plain))
  check(unrelated !== undefined && JSON.stringify(unrelated.content).includes("E64_PLAIN_OK") && !projectNudge(unrelated, child),
    "the interrupted execute's nudge landed on an unrelated later execute")

  // when / then: 그 프로젝트의 다음 손댐은 nudge를 받는다(중단으로 nudge가 예약되지 않았다)
  await host.prompt(interrupted, `Call the execute tool exactly once with a program that calls the read tool with path "${stock}" and returns that read call's result unchanged. Do not call any other tool and do not retry. Then reply with the program's result verbatim.`)
  const retouch = outerExecutes(await host.toolEvents(interrupted, "retouchEvents")).filter((event) => innerPaths(event).includes(stock)).at(-1)
  check(retouch !== undefined && projectNudge(retouch, child), "the project's next touch after the interrupted execute had no nudge")
}
