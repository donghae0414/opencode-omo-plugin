import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { waitFor } from "./e43.ts"
import { SEED } from "./e44.ts"
import { dreamRuns, largeTurn, memoryPaths, readJson, waitForDream } from "./dream-support.ts"

// E48은 shutdown dream을 실제 서버에서 확인한다(omo shutdown-drain.ts, wiring-shutdown.ts, dream-trigger.ts `shutdownEvaluator`,
// 오너 결정 B3b-Q3).
// 1. 미반영 양이 8192 바이트를 넘는 turn 뒤에 서버를 끈다(SIGTERM, 2초 안에 끝나지 않으면 SIGKILL). 플러그인을 끄는 drain이 dream을
//    예약하고 분리된 자식을 시작한다. run ledger의 origin은 shutdown이다.
// 2. 서버가 끝난 뒤에도 자식은 계속 돈다. 자식의 supervisor가 run의 `outcome.json`을 서버가 끝난 뒤에 쓴다.
// idle 창(기본 30분)과 입력 수는 이 turn에 닿지 않으므로 이 dream은 shutdown에서만 온다.
export const E48_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 0 } } },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}

export async function e48(host: QaHost) {
  // given
  const paths = memoryPaths(host)
  const a = await host.createSession()
  await host.plugin()
  await host.prompt(a, SEED)
  await host.prompt(a, largeTurn("the deployment checklist"))
  check(dreamRuns(paths).length === 0, "a dream started before the server stopped")

  // when: 서버를 끈다(QaHost.restart는 SIGTERM으로 끄고 새 서버를 시작한다)
  // `stoppedAt`은 옛 서버 프로세스가 끝난 시각이다(새 서버 시작 전). 자식의 결과 기록은 그 뒤여야 한다.
  const pid = host.env.serverPid
  const { stoppedAt } = await host.restart()
  host.observations.stoppedServer = { pid, stoppedAt }

  // then 1: drain이 shutdown dream을 예약하고 자식을 시작했다
  const run = await waitForDream(paths, "shutdown", host.options.signal)
  host.observations.runs = dreamRuns(paths)

  // then 2: 자식은 서버보다 오래 살고 결과를 쓴다
  const outcomePath = join(paths.reflection, "runs", run.runId, "outcome.json")
  await waitFor(join(paths.reflection, "runs", run.runId), () => (existsSync(outcomePath) ? true : undefined), host.options.signal)
  const outcome = readJson(outcomePath)
  host.observations.outcome = { ...outcome, writtenAt: statSync(outcomePath).mtimeMs }
  check(statSync(outcomePath).mtimeMs > stoppedAt, "the dream child wrote its outcome before the server stopped")
}
