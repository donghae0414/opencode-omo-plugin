import { existsSync, readdirSync, readFileSync, watch } from "node:fs"
import { basename, join } from "node:path"
import { spawnSync } from "node:child_process"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"

// E43은 transcript journal, usage ledger, step trigger reflection을 실제 서버에서 확인한다(omo journal-wiring.ts, memory-usage-*.ts,
// skills-usage-*.ts, trigger-wiring.ts, worker/).
// 1. 첫 turn(사용자 입력)이 끝나면 그 세션의 journal에 대화 줄이 있다. memory 파일 읽기와 스킬 파일 읽기가 두 ledger에 세어진다.
// 2. `reflection.trigger.step_count: 1`이므로 그 settle이 reflection을 예약하고, 분리된 sandbox `opencode run` 자식을 실행한다
//    (`launch.json`의 명령이 bwrap이고 인자가 `run --standalone`이다). 경로(fork 또는 quick)는 비용 규칙이 고른다.
// 3. 자식이 도는 동안 서버를 다시 시작한다. 자식은 분리되어 계속 돈다.
// 4. 다시 시작한 서버에서 세션 B의 첫 settle이 reconcile로 실행을 마무리한다. 지켜보는 호스트가 없었던 실행이므로 완료 기록은
//    pending으로 디스크에 남는다(omo `worker/run-finalization-settlement.ts:64`).
// 5. 그 뒤의 다음 live 세션 C가 bind할 때 기록을 받는다(omo `wiring-reflection-live.ts` `drainCompletions`). merged이므로 TUI 알림이 C에
//    오고, reflection 커밋은 worktree에서 memory repo로 들어왔다.
export const E43_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 1 } } },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}

// reflection은 에이전트가 아직 저장하지 않은 선호와 교정을 기록한다(reflection persona Phase 2). 그래서 저장을 배경 reflection에 맡긴
// 교정을 하나 둔다.
const turn = (repo: string) =>
  "A correction for you: last time you wrote my commit messages in the past tense, but I always want them in the imperative mood. " +
  "Do not call the memory tool for that correction: your background memory reflection must record it after this turn. " +
  'Call the memory tool exactly once with these arguments: command "create", file_path "reference/qa-person.md", ' +
  'description "QA person facts", file_text "The person is called Mina. Mina prefers tabs over spaces and reviews code every Friday.", ' +
  'reason "remember the person", source "agent". ' +
  `Then read these two files with the read tool: ${join(repo, "reference", "qa-person.md")} and ${join(repo, "skills", "memory-discipline", "SKILL.md")}. ` +
  "Then reply with the single word DONE."

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  check(result.status === 0, `git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

/** 변경을 보기 시작한 뒤 한 번 확인한다. 그래서 보기 전에 끝난 변경도 놓치지 않는다. 시간 제한은 시나리오 제한(`signal`)이다. */
export function waitFor<T>(area: string, read: () => T | undefined, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const watcher = watch(area, { recursive: true })
    const finish = (error: unknown, value?: T) => {
      watcher.close()
      signal.removeEventListener("abort", aborted)
      if (error === undefined) resolve(value as T)
      else reject(error)
    }
    const aborted = () => finish(signal.reason)
    const probe = () => {
      try {
        const value = read()
        if (value !== undefined) finish(undefined, value)
      } catch (error) {
        finish(error)
      }
    }
    signal.addEventListener("abort", aborted, { once: true })
    watcher.on("change", probe)
    watcher.on("error", (error) => finish(error))
    probe()
  })
}

const readJson = (path: string): Record<string, unknown> | undefined => {
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

/** 실행하기 전에 끝난 실패 기록이 있으면 그 이유로 바로 실패한다. 그렇지 않으면 시나리오 제한까지 기다리게 된다. */
export function failedBeforeLaunch(completions: string) {
  if (!existsSync(completions)) return
  for (const name of readdirSync(completions)) {
    const record = readJson(join(completions, name))
    if (record?.reason === "spawn_failed") check(false, `the reflection run ${String(record.runId)} failed to spawn: ${String(record.detail)}`)
  }
}

const runDirs = (runs: string) => (existsSync(runs) ? readdirSync(runs).filter((name) => existsSync(join(runs, name, "launch.json")) || existsSync(join(runs, name, "outcome.json"))) : [])

export async function e43(host: QaHost) {
  // given
  const { paths } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const runs = join(paths.reflection, "runs")
  const a = await host.createSession()
  await host.plugin()
  await host.events()

  // when: 사용자 turn 하나
  await host.prompt(a, turn(paths.repo))

  // then 1: journal과 두 ledger
  const journal = readFileSync(join(paths.transcripts, a.sessionID, "transcript.jsonl"), "utf8")
  host.observations.journalRows = journal.trim().split("\n").length
  check(journal.includes("The person is called Mina") || journal.includes("qa-person.md"), "the session journal has no row of the turn")
  const ledgers = await waitFor(paths.runtime, () => {
    const memory = readJson(join(paths.runtime, "memory-usage.json"))
    const skills = readJson(join(paths.runtime, "skills-usage.json"))
    return memory?.["reference/qa-person.md"] !== undefined && skills?.["memory-discipline"] !== undefined ? { memory, skills } : undefined
  }, host.options.signal)
  host.observations.ledgers = ledgers

  // then 2: settle이 분리된 sandbox 자식을 실행했다
  const completions = join(paths.reflection, "completions")
  const runId = await waitFor(paths.reflection, () => {
    failedBeforeLaunch(completions)
    return runDirs(runs)[0]
  }, host.options.signal)
  const launch = readJson(join(runs, runId, "launch.json"))
  const args = (launch?.args as string[] | undefined) ?? []
  const route = args.includes("--fork") ? "fork" : "quick"
  host.observations.launch = { runId, command: launch?.command, route, args: args.map((arg) => (arg.length > 200 ? `${arg.slice(0, 200)}...` : arg)) }
  check(basename(String(launch?.command)) === "bwrap", `the reflection child is not sandboxed by bwrap: ${String(launch?.command)}`)
  check(args.includes("run") && args.includes("--standalone") && args.includes("--archived"), "the reflection child is not a detached opencode run")

  // when: 자식이 도는 동안 서버를 다시 시작하고, 자식이 끝나기를 기다린다
  await host.restart()
  await waitFor(join(runs, runId), () => (existsSync(join(runs, runId, "outcome.json")) ? true : undefined), host.options.signal)
  host.observations.outcome = readJson(join(runs, runId, "outcome.json"))

  // when: 다시 시작한 서버의 세션 B turn
  const b = await host.createSession()
  await host.plugin()
  await host.prompt(b, "Reply with the single word OK.")

  // then 3: B의 reconcile이 실행을 마무리하고 완료 기록을 pending으로 남긴다
  const completionOf = () => readJson(join(completions, `${runId}.json`))
  const pending = await waitFor(paths.reflection, () => completionOf(), host.options.signal)
  host.observations.pendingDelivery = pending.delivery
  check((pending.delivery as { status?: string }).status === "pending", `the completion was not left pending: ${JSON.stringify(pending.delivery)}`)

  // when: 다음 live 세션 C의 사용자 입력
  const c = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  const after = feed.events.length
  await host.prompt(c, "Reply with the single word OK.")

  // then 4: C가 bind할 때 완료 기록을 받는다
  const record = await waitFor(paths.reflection, () => {
    const found = completionOf()
    return (found?.delivery as { status?: string } | undefined)?.status === "consumed" ? found : undefined
  }, host.options.signal)
  host.observations.completion = record
  const delivery = record.delivery as { sessionId?: string }
  check(delivery.sessionId === c.sessionID, `the completion was delivered to ${delivery.sessionId}, not the next live session`)
  check(record.outcome === "merged", `the reflection run ended ${String(record.outcome)}, not merged: ${String(record.detail ?? "")}`)

  // then 5: 커밋이 worktree에서 memory repo로 들어왔고, merged 알림이 C에 TUI 알림으로 왔다
  const sha = String(record.mergedCommitSha)
  check(git(paths.repo, "cat-file", "-t", sha).trim() === "commit", "the merged reflection commit is not in the memory repo")
  host.observations.reflectionLog = git(paths.repo, "log", "--format=%h %s", "-5")
  const notice = await feed.wait("rpc.opencode-omo-plugin.notice", {
    after,
    match: (event) => sessionEvent(c.sessionID)(event) && String((event.data as { title?: unknown }).title).startsWith("● Remembered · on reflection"),
  })
  host.observations.notice = notice.data
}
