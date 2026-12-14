// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-never-publishes.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { join } from "node:path"

import { updateRunLedger, writeRunJsonAtomic } from "../../../../src/memory/worker/run-artifacts"
import { waitForRunSentinel } from "../../../../src/memory/worker/run-sentinel"

const runDir = process.argv[2]
if (runDir === undefined) throw new TypeError("run directory is required")
// 이 픽스처는 무한 대기열 실행이 아닌 중단된 슈퍼바이저를 모델링한다.
await updateRunLedger(join(runDir, "ledger.json"), { queued: false })
await waitForRunSentinel(join(runDir, "release"), Date.now() + 30_000, Date.now)
await writeRunJsonAtomic(join(runDir, "released.json"), { released: true })
