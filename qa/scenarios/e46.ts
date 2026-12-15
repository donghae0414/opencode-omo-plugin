import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { hostname } from "node:os"
import { basename, join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { opencodeReportText } from "../../src/memory/worker/child-output.ts"
import { memoryCommand } from "./e37.ts"
import { childToolCalls, SEED } from "./e44.ts"
import { failedBeforeLaunch, waitFor } from "./e43.ts"
import { git, memoryPaths, readJson, runLedger, waitForCompletion } from "./dream-support.ts"

// E46은 /sleeptime의 dream 줄, /dream(manual), /doctor의 새 검사와 `--fix [--dry-run]`을 실제 서버에서 확인한다(omo commands/sleeptime.ts,
// commands/dream.ts, dream-trigger-fire.ts, commands/doctor-runtime.ts, doctor-checks.ts, doctor-reservation.ts, doctor-receipts.ts,
// wiring-static.ts:279-292).
// 1. /sleeptime은 dream 설정 6줄과 `Dream now` 안내를 보인다.
// 2. 두 세션의 대화 뒤에 `/dream --conversation <A>,<B> <focus>`가 dream run을 예약한다. 자식은 분리된 sandbox `opencode run`이고(`launch.json`),
//    run ledger의 kind는 dream, origin은 manual이다. 자식은 worktree에서 커밋하고 run은 memory repo로 merge된다.
// 3. /doctor는 새 검사(worktrees, abandoned-runs, quarantined-runs, receipts, reservation, reflection-health, runtime-size)를 보이고,
//    receipts는 방금 merge된 dream을 보인다.
// 4. 죽은 launcher의 예약(ghost reservation)을 심으면 /doctor가 경고하고, `--fix --dry-run`은 고칠 것을 보이기만 하고 파일을 두고,
//    `--fix`는 예약을 치운다.
// 플랫폼 조건: Linux에서만 실행한다. 자식 sandbox가 `bwrap`인지 확인하고(2), 죽은 launcher는 이 시나리오가 시작해서 끝난 프로세스의
// pid로 만든다(4). 그 pid는 시나리오 동안 다시 쓰이지 않는다고 본다.
export const E46_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 0 } } },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}

const LINE = "I explain a change before I make it."
// focus는 두 대화를 합치는 dream 작업이고, 결과를 확인할 수 있게 persona에 한 줄을 적게 한다.
export const DREAM_FOCUS =
  `Across these conversations the user asked, more than once, that I explain each change before I make it. ` +
  `Consolidate that: append the sentence "${LINE}" as a new last line of system/persona.md, and commit that change.`

// 3a `core/reflection/reservation.ts`의 예약 기록 모양이다. launcher는 이 호스트에서 방금 끝난 프로세스의 pid이다.
const ghost = (runId: string, launcherPid: number) => ({
  runId,
  reservedAt: "2026-08-18T07:01:33.240Z",
  launcherPid,
  launcherHostname: hostname(),
  launcherProcessStart: "ps-lstart:old",
  request: { trigger: "dream", origin: "shutdown", conversationIds: [], snapshots: [] },
})

export async function e46(host: QaHost) {
  // given
  const paths = memoryPaths(host)
  const a = await host.createSession()
  const b = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.prompt(a, SEED)
  await host.prompt(a, "Before you change anything in my code, explain the change first. Do not call the memory tool. Reply with the single word OK.")
  await host.prompt(b, "Again: always explain a change to me before you make it. Do not call the memory tool. Reply with the single word OK.")

  // when / then 1: /sleeptime
  const sleeptime = await memoryCommand(host, a, "sleeptime", "", "sleeptime")
  check(sleeptime.error === undefined, `/sleeptime failed: ${sleeptime.error}`)
  for (const line of [
    "Dream: on", "Dream idle: idle 30 minutes", "Dream spacing: min 24h between", "Dream shutdown: shutdown launch on",
    "Dream select: select max 5", "Dream select chars: max 150000 chars", "Dream now: /dream [--auto|--recent N|--conversation <ids>] [focus]",
  ]) check(sleeptime.message?.includes(line), `/sleeptime lacks "${line}"`)

  // when / then 2: /dream
  const dream = await memoryCommand(host, a, "dream", `--conversation ${a.sessionID},${b.sessionID} ${DREAM_FOCUS}`, "dream")
  check(dream.error === undefined && /^dream run \S+ reserved$/.test(dream.message ?? ""), `/dream did not reserve a run: ${JSON.stringify(dream)}`)
  const runId = /^dream run (\S+) reserved$/.exec(dream.message ?? "")?.[1] ?? ""
  // 예약 뒤의 launch가 run ledger와 `launch.json`을 쓴다. 마무리는 `launch.json`을 지우므로 두 파일이 같이 있을 때 읽는다.
  const { ledger, launch } = await waitFor(paths.reflection, () => {
    failedBeforeLaunch(join(paths.reflection, "completions"))
    const found = runLedger(paths, runId)
    const launched = readJson(join(paths.reflection, "runs", runId, "launch.json"))
    return found !== undefined && launched !== undefined ? { ledger: found, launch: launched } : undefined
  }, host.options.signal)
  host.observations.ledger = ledger
  check(ledger.kind === "dream" && ledger.origin === "manual", `the run ledger is not a manual dream: ${JSON.stringify(ledger)}`)
  const args = (launch?.args as string[] | undefined) ?? []
  host.observations.launch = { command: launch?.command, kind: launch?.kind, route: args.includes("--fork") ? "fork" : "quick" }
  check(basename(String(launch.command)) === "bwrap" && args.includes("run") && args.includes("--standalone"), `the dream child is not a sandboxed detached opencode run: ${String(launch.command)}`)
  const record = await waitForCompletion(paths, runId, host.options.signal)
  const stdout = join(paths.reflection, "runs", runId, "child-stdout.log")
  host.observations.completion = { outcome: record.outcome, origin: record.origin, kind: record.kind, filesChanged: record.filesChanged, detail: record.detail }
  host.observations.report = existsSync(stdout) ? opencodeReportText(readFileSync(stdout, "utf8")) : undefined
  host.observations.childTools = existsSync(stdout) ? childToolCalls(readFileSync(stdout, "utf8")) : undefined
  check(record.outcome === "merged", `the dream ended ${String(record.outcome)}: ${String(record.detail ?? host.observations.report ?? "")}`)
  check(git(paths.repo, "cat-file", "-t", String(record.mergedCommitSha)).trim() === "commit", "the merged dream commit is not in the memory repo")
  check(readFileSync(join(paths.repo, "system", "persona.md"), "utf8").includes(LINE), "the dream did not change system/persona.md")
  const state = readJson(join(paths.runtime, "dream", "state.json"))
  host.observations.dreamState = state
  check(typeof state?.last_dream_at === "string", "runtime/dream/state.json has no last_dream_at")
  host.observations.repoLog = git(paths.repo, "log", "--format=%h %s", "-4")

  // when / then 3: /doctor
  const doctor = await memoryCommand(host, a, "doctor", "", "doctor")
  check(doctor.error === undefined, `/doctor failed: ${doctor.error}`)
  for (const prefix of ["[ok] worktrees:", "[ok] abandoned-runs:", "[ok] quarantined-runs:", "[ok] receipts: dream merged", "[ok] reservation:", "] reflection-health:", "[ok] runtime-size:"])
    check(doctor.message?.includes(prefix), `/doctor lacks "${prefix}"`)

  // when / then 4: 죽은 launcher의 예약
  const active = join(paths.reflection, "active.lock")
  check(!existsSync(active), "a reservation is still active after the dream finished")
  const exited = Bun.spawnSync([process.execPath, "-e", ""])
  check(exited.exitCode === 0, "the short-lived launcher process did not run")
  writeFileSync(active, JSON.stringify(ghost("reflection-run-990", exited.pid)))
  const warned = await memoryCommand(host, a, "doctor", "", "doctorGhost")
  check(warned.message?.includes("[warn] reservation:") && warned.message.includes("reflection-run-990"), `/doctor did not warn about the ghost: ${warned.message ?? warned.error}`)
  const dry = await memoryCommand(host, a, "doctor", "--fix --dry-run", "doctorFixDryRun")
  const dryLines = (dry.message ?? "").split("\n").filter((line) => line.startsWith("[fix]"))
  host.observations.dryRunFixLines = dryLines
  check(dryLines.some((line) => line.includes("WOULD FIX") && line.includes("active.lock")), `--fix --dry-run did not show the fix: ${dry.message ?? dry.error}`)
  check(existsSync(active), "--fix --dry-run removed the reservation")
  const fixed = await memoryCommand(host, a, "doctor", "--fix", "doctorFix")
  const fixLines = (fixed.message ?? "").split("\n").filter((line) => line.startsWith("[fix]"))
  host.observations.fixLines = fixLines
  check(fixLines.some((line) => line.includes("FIXED") && line.includes("active.lock")), `--fix did not fix the reservation: ${fixed.message ?? fixed.error}`)
  check(!existsSync(active), "--fix left the ghost reservation in place")
  check(fixed.message?.includes("[ok] reservation: no active reservation"), "/doctor --fix still reports a reservation")
}
