// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-taskkill.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 하네스가 Bun 경로를 주므로 shebang은 쓰지 않는다. 주석은 한국어로 쓴다.
import { readFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"

const args = process.argv.slice(2)
const runDir = process.env.OMO_MEMORY_SUPERVISOR_TASKKILL_RUN_DIR
if (runDir === undefined) throw new Error("termination fixture requires a run directory")
const child = JSON.parse(readFileSync(join(runDir, "child-started.json"), "utf8")) as { readonly pid: number }
// taskkill /T는 모델의 후손도 종료한다; 선택적 픽스처 손자를 위해 그것을 반영한다.
let descendantPids: number[] = []
try {
  const grandchild = JSON.parse(readFileSync(join(runDir, "grandchild.json"), "utf8")) as { readonly pid: number }
  descendantPids = [grandchild.pid]
} catch {
  descendantPids = []
}
const kill = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal)
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error
  }
}

const signalGroupIndex = args.indexOf("--signal-group")
if (signalGroupIndex >= 0) {
  const targetPid = Number(args[signalGroupIndex + 1])
  const signal = args[signalGroupIndex + 2]
  if (!Number.isInteger(targetPid) || (signal !== "SIGTERM" && signal !== "SIGKILL")) {
    throw new Error("signal-group fixture requires a pid and supported signal")
  }
  kill(child.pid, signal)
  if (signal === "SIGKILL") kill(targetPid, signal)
} else {
  const pidIndex = args.indexOf("/pid")
  const targetPid = Number(args[pidIndex + 1])
  if (!Number.isInteger(targetPid)) throw new Error("taskkill fixture requires a pid")
  await writeFile(join(runDir, "taskkill-invocation.json"), `${JSON.stringify({ args })}\n`, "utf8")
  for (const pid of [child.pid, targetPid, ...descendantPids]) kill(pid, "SIGKILL")
}
