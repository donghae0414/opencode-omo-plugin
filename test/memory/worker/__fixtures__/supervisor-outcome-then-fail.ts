// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-outcome-then-fail.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { join } from "node:path"

import { readRunJson, writeRunJsonAtomic, type RunLaunchManifest } from "../../../../src/memory/worker/run-artifacts"

const runDir = process.argv[2]
if (runDir === undefined) throw new TypeError("run directory is required")
const launch = await readRunJson<RunLaunchManifest>(join(runDir, "launch.json"))
await writeRunJsonAtomic(join(runDir, "publishing.json"), {
  version: 1,
  runId: launch.runId,
  attempt: launch.attempt,
  finishedAt: new Date().toISOString(),
})
await writeRunJsonAtomic(join(runDir, "outcome.json"), {
  version: 1,
  runId: launch.runId,
  attempt: launch.attempt,
  finishedAt: new Date().toISOString(),
  childExit: { code: null, signal: "SIGTERM" },
  timedOut: true,
})
// 게시 시작 후, 실행 정리 완료 전에 supervisor 충돌을 시뮬레이션한다.
process.exit(1)
