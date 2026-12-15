// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-exits-unpublished.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
// 게시 전에 죽는 승인된 supervisor: ledger가 큐를 떠나고, pid가 테스트용으로 기록되며, 결과 없이 프로세스는 0이 아닌 코드로 종료한다.

import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { updateRunLedger } from "../../../../src/memory/worker/run-artifacts"

const runDir = process.argv[2]
if (runDir === undefined) throw new TypeError("run directory is required")
await updateRunLedger(join(runDir, "ledger.json"), { queued: false })
writeFileSync(join(runDir, "supervisor.pid"), `${process.pid}\n`)
process.exit(3)
