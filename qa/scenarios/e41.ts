import { existsSync, watch } from "node:fs"
import { mkdir, readdir, utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"

// E41은 일회성(transient) identity를 확인한다. 서브에이전트 세션(parentID가 있음)의 memory 쓰기는 `transient-runs/<token>/agents/<id>`에
// 가고, durable `agents/<id>`에는 repo가 생기지 않는다. 서버를 다시 시작하면(토큰의 pid가 없어짐) 하루 넘게 idle한 실행을 sweep이
// omo 규칙대로 지우거나(memory 없음), 옮기거나(durable 루트 없음), 남기고 한 번 알린다(durable 루트 있음). 세 경로는 전제
// 조건으로 고정해서 한 실행에서 모두 확인한다. 그 뒤 부모 세션의 쓰기는 durable repo에 간다.
const RUN_TOKEN = /^[0-9a-z]+-(\d+)-[0-9a-z]+$/
const SUB_CREATE =
  'Call the memory tool exactly once with these arguments: command \\"create\\", file_path \\"system/qa-sub.md\\", ' +
  'description \\"QA sub\\", file_text \\"Subagent note.\\", reason \\"qa\\", source \\"agent\\". Then reply DONE.'
const SPAWN =
  `Call the subagent tool exactly once with agent "general", description "memory write", and this prompt: "${SUB_CREATE}" ` +
  "After the subagent call returns, end your turn without any other tool call."
const PARENT_CREATE =
  'Call the memory tool exactly once with these arguments: command "create", file_path "system/qa-parent.md", ' +
  'description "QA parent", file_text "Parent note.", reason "qa", source "agent". Then reply DONE.'

async function runTokens(area: string) {
  return existsSync(area) ? (await readdir(area)).filter((name) => !name.startsWith(".")) : []
}

async function ageTree(path: string, at: Date) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) await ageTree(child, at)
    await utimes(child, at, at)
  }
  await utimes(path, at, at)
}

/**
 * sweep은 transient 영역 안만 바꾼다(실행 지우기, `agents/`로 옮기기, `.stranded-reported` 기록). 그래서 영역을 재귀로 보고
 * 변경 사건마다 상태를 확인한다. 사건을 놓치지 않도록 서버를 다시 시작하기 전에 보기 시작한다. 시간 제한은 시나리오 전체 제한(`signal`)뿐이다.
 */
function watchUntil(area: string, done: () => boolean, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const watcher = watch(area, { recursive: true })
    const finish = (error?: unknown) => {
      watcher.close()
      signal.removeEventListener("abort", aborted)
      if (error === undefined) resolve()
      else reject(error)
    }
    const aborted = () => finish(signal.reason)
    signal.addEventListener("abort", aborted, { once: true })
    watcher.on("change", () => {
      if (done()) finish()
    })
    watcher.on("error", finish)
  })
}

async function plant(path: string, text: string) {
  await mkdir(join(path, ".."), { recursive: true })
  await writeFile(path, text)
}

export async function e41(host: QaHost) {
  // given
  const memoryRoot = join(host.env.home, ".opencode-omo", "memory")
  const identity = resolveAutoIdentity(host.env.work, memoryRoot)
  const area = join(memoryRoot, "transient-runs")
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  // when: 부모가 서브에이전트에게 memory 쓰기를 시킨다
  await host.prompt(session, SPAWN)

  // then: 쓰기는 transient 실행 루트에 가고 durable repo는 없다
  const parent = await host.transcript(session, "parent")
  const call = tools(parent, "subagent").find((part) => part.state.status === "completed")
  check(call?.state.status === "completed", "the parent did not complete a subagent call")
  const child = isRecord(call.state.metadata) ? call.state.metadata.sessionID : undefined
  check(typeof child === "string", "the subagent call has no child session id")
  // opencode subagent 호출은 자식을 백그라운드로 돌리고 바로 돌아온다(실측). 자식 세션이 끝날 때까지 기다린다.
  await host.idle({ sessionID: child })
  await host.transcript({ sessionID: child }, "child")
  await host.toolEvents({ sessionID: child }, "childToolEvents")
  const tokens = await runTokens(area)
  host.observations["transientRuns"] = tokens
  check(tokens.length === 1 && RUN_TOKEN.test(tokens[0] ?? ""), `expected one transient run, found ${JSON.stringify(tokens)}`)
  const token = tokens[0] as string
  const transientRepo = join(area, token, "agents", identity.id, "repo")
  check(existsSync(join(transientRepo, "system", "qa-sub.md")), "the subagent write did not land in the transient run")
  check(!existsSync(identity.paths.repo), "the subagent write created the durable repo")

  // given: 주인이 죽은 실행 두 개를 더 둔다. 하나는 memory가 없고(지워짐), 하나는 durable 루트가 없는 identity의 repo를
  // 가진 서브에이전트 실행 모양이다(승격됨). 서브에이전트의 실행은 durable `agents/<id>`가 있으면 옮기지 않고 한 번
  // 알린다(stranded). 부모 세션의 facts 큐도 repo 없이 `agents/<id>/runtime/`을 만들 수 있다. 그 시점에 기대지 않도록
  // 재시작 전에 durable 루트를 만들어 stranded 경로를 고정한다.
  const removable = join(area, "aaaa-999999-zz")
  const promotable = join(area, "bbbb-999998-zz")
  const promoted = join(memoryRoot, "agents", "qa-promote-00000000", "repo", "system", "persona.md")
  await plant(join(removable, "agents", "qa-gone-00000000", "runtime", "locks", "memory-write.lock"), "{}\n")
  await plant(join(promotable, "agents", "qa-promote-00000000", "repo", "system", "persona.md"), "rescued memory")
  check(!existsSync(join(memoryRoot, "agents", "qa-promote-00000000")), "the promotable identity already has a durable root")
  await mkdir(join(identity.paths.root, "runtime"), { recursive: true })
  check(!existsSync(identity.paths.repo), "the durable repo exists before the restart")

  // when: 실행을 이틀 전으로 돌리고 서버를 다시 시작한다(토큰의 pid가 없어짐)
  host.observations["transientRunPid"] = Number(RUN_TOKEN.exec(token)?.[1])
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  for (const run of [join(area, token), removable, promotable]) await ageTree(run, twoDaysAgo)
  const stranded = join(area, ".stranded-reported", `${token}__${identity.id}`)
  const swept = watchUntil(area, () => !existsSync(removable) && !existsSync(promotable) && existsSync(stranded), host.options.signal)
  await host.restart()
  await host.plugin()

  // then: sweep이 memory 없는 실행을 지우고, durable 루트가 없는 실행은 옮기고, durable 루트가 있는 서브에이전트 실행은 남기고 알린다
  await swept
  check(existsSync(promoted), "the sweep did not promote the run whose identity has no durable root")
  check(existsSync(join(transientRepo, "system", "qa-sub.md")), "the sweep removed or moved a stranded run that holds memory")
  check(!existsSync(join(identity.paths.repo, "system", "qa-sub.md")), "the sweep merged a run into an existing durable identity")

  // when / then: 부모(최상위) 세션의 쓰기는 durable repo에 가고 transient 실행을 만들지 않는다
  const runsBefore = await runTokens(area)
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.prompt(session, PARENT_CREATE)
  check(existsSync(join(identity.paths.repo, "system", "qa-parent.md")), "the parent write did not land in the durable repo")
  check(JSON.stringify(await runTokens(area)) === JSON.stringify(runsBefore), "the parent write created a transient run")
}
