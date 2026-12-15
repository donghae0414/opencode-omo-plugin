// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-finished-child.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: terminal precedence 테스트 전용 파일 이름을 쓴다.
import { writeFile } from "node:fs/promises"
import { join } from "node:path"

const runDir = process.argv[2]
if (runDir === undefined) throw new TypeError("run directory is required")

await writeFile(join(runDir, "child-finished.json"), `${JSON.stringify({ finished: true })}\n`, "utf8")
