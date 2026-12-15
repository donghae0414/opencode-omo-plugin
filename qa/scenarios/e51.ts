import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { opencodeReportText } from "../../src/memory/worker/child-output.ts"
import { memoryCommand } from "./e37.ts"
import { childToolCalls, SEED } from "./e44.ts"
import { E45_MODEL } from "./e45.ts"
import { git, memoryPaths, runLedger, waitForCompletion } from "./dream-support.ts"
import { DREAM_FOCUS } from "./e46.ts"

// E51은 가격이 있는 OpenRouter 모델로 dream 한 번을 실제 서버에서 확인한다. 모델 호출에 비용이 들므로 직접 고른 실행에서만 돌린다
// (`QA_SCENARIOS=E51`, 기본 전체 실행에서는 빠진다). 설정은 E45와 같다(세션 모델과 quick 모델이 OpenRouter 모델).
// 두 세션의 대화 뒤에 `/dream --conversation <A>,<B>`가 dream을 예약하고, 자식(가격이 있으므로 비용 규칙이 경로를 고름)이 memory
// worktree에서 커밋해 repo로 merge한다.
export const E51_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 0 } } },
  categories: { quick: { model: E45_MODEL } },
}
export const E51_CONFIG = { model: E45_MODEL, small_model: E45_MODEL }

export async function e51(host: QaHost) {
  // given
  const paths = memoryPaths(host)
  const a = await host.createSession()
  const b = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.prompt(a, SEED)
  await host.prompt(a, "Before you change anything in my code, explain the change first. Do not call the memory tool. Reply with the single word OK.")
  await host.prompt(b, "Again: always explain a change to me before you make it. Do not call the memory tool. Reply with the single word OK.")

  // when
  const dream = await memoryCommand(host, a, "dream", `--conversation ${a.sessionID},${b.sessionID} ${DREAM_FOCUS}`, "dream")
  check(dream.error === undefined && /^dream run \S+ reserved$/.test(dream.message ?? ""), `/dream did not reserve a run: ${JSON.stringify(dream)}`)
  const runId = /^dream run (\S+) reserved$/.exec(dream.message ?? "")?.[1] ?? ""
  host.observations.ledger = runLedger(paths, runId)

  // then
  const record = await waitForCompletion(paths, runId, host.options.signal)
  const stdout = join(paths.reflection, "runs", runId, "child-stdout.log")
  host.observations.completion = { outcome: record.outcome, model: record.model, route: record.route, origin: record.origin, filesChanged: record.filesChanged, detail: record.detail }
  host.observations.report = existsSync(stdout) ? opencodeReportText(readFileSync(stdout, "utf8")) : undefined
  host.observations.childTools = existsSync(stdout) ? childToolCalls(readFileSync(stdout, "utf8")) : undefined
  check(record.outcome === "merged", `the OpenRouter dream ended ${String(record.outcome)}: ${String(record.detail ?? host.observations.report ?? "")}`)
  check(git(paths.repo, "cat-file", "-t", String(record.mergedCommitSha)).trim() === "commit", "the merged dream commit is not in the memory repo")
  host.observations.repoLog = git(paths.repo, "log", "--format=%h %s", "-4")
}
