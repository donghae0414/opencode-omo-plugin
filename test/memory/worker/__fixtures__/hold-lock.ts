// senpi omo-senpi `components/memory/worker/__fixtures__/hold-lock.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 자기 프로세스의 신원으로 잠금을 얻는다. 부모가 stdin을 닫을 때까지 살아 있으므로 회수되지 않는다.
// 준비 상태를 기다리는 대신 stdout의 준비 신호를 받는다.

import { writeFileSync } from "node:fs"
import { connect } from "node:net"

import { acquireLock } from "../../../../src/memory/core/locks/acquire"
import { createLockRecord } from "../../../../src/memory/core/locks/lock-record"

const lockPath = process.argv[2]
if (lockPath === undefined) throw new Error("lock path is required")

const record = await createLockRecord("facts-finalize", { runId: "hold-lock-fixture" })
await acquireLock(lockPath, record, { waitTimeoutMs: 10_000, retryDelayMs: 10 })
process.stdout.write("held\n")

await new Promise<void>((resolve) => {
  const done = (): void => {
    const marker = process.env.EXIT_MARKER
    if (marker !== undefined) writeFileSync(marker, "exited\n")
    // 제어 채널이 닫힌 뒤에도 stdin이 이벤트 루프를 유지하므로 함께 닫는다.
    process.stdin.destroy()
    resolve()
  }
  process.stdin.once("end", done)
  process.stdin.once("close", done)
  process.stdin.once("error", done)
  process.stdin.resume()
  const port = process.env.CONTROL_PORT
  if (port !== undefined) {
    const control = connect({ host: "127.0.0.1", port: Number(port) })
    control.once("close", done)
    control.once("error", done)
  }
})
