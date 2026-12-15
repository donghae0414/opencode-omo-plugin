import { spawnSync } from "node:child_process"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { SEED } from "./e44.ts"
import { dreamRuns, memoryPaths, waitForDream } from "./dream-support.ts"
import { estimateSystemTokens } from "../../src/memory/commands/tokens.ts"

// E49는 pressure dream을 실제 서버에서 확인한다(omo pressure-dream-admission.ts, wiring.ts:386-395, status.ts:251-262,
// dream-trigger-gates.ts). `compile_warn_tokens`를 1000으로 낮춘다. 시드 repo의 system/ 추정은 그 0.8배(800 토큰)를 넘는다.
// 1. 첫 사용자 입력(시드를 만드는 turn)의 bind 때는 repo가 없으므로 pressure가 없다.
// 2. 다음 사용자 turn이 끝나면 settle 뒤의 확인이 pressure를 보고 dream을 예약한다. run ledger의 origin은 pressure이다. 미반영 양과
//    `min_hours_between`은 pressure dream을 막지 않는다(이 turn은 짧다).
export const E49_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 0 } }, compile_warn_tokens: 1000 },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}

export async function e49(host: QaHost) {
  // given
  const paths = memoryPaths(host)
  const a = await host.createSession()
  await host.plugin()
  await host.prompt(a, SEED)
  const tokens = await estimateSystemTokens(paths.repo)
  host.observations.systemTokens = tokens
  check(tokens.totalTokens >= 800, `the seeded system/ estimate ${tokens.totalTokens} is below the pressure target`)
  check(dreamRuns(paths).length === 0, "a dream started at bind, before the repository existed")

  // when
  await host.prompt(a, "Reply with the single word OK.")

  // then
  const run = await waitForDream(paths, "pressure", host.options.signal)
  host.observations.pressureDream = { runId: run.runId, ledger: run.ledger }
  check(Array.isArray(run.ledger.conversationIds) && run.ledger.conversationIds.length === 0, "the pressure dream selected conversations")
  host.observations.head = spawnSync("git", ["log", "--format=%h %s", "-2"], { cwd: paths.repo, encoding: "utf8" }).stdout
}
