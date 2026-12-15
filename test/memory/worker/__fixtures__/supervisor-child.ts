// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-child.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 모델 누락 시 실측 OpenCode 2.5.1 stdout JSON 오류를 낸다. 주석은 한국어로 쓴다.
import { existsSync, watch } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { createConnection } from "node:net"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const [mode, runDir] = process.argv.slice(2)
if (mode === undefined || runDir === undefined) throw new Error("mode and runDir are required")

const writeMarker = async (name: string, value: unknown): Promise<void> => {
  await writeFile(join(runDir, name), `${JSON.stringify(value)}\n`, "utf8")
}

if (mode === "inspect") {
  const ledger = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8")) as Record<string, unknown>
  await writeMarker("child-observation.json", {
    pid: ledger.pid,
    processStart: ledger.processStart,
    childPid: ledger.childPid,
    childProcessStart: ledger.childProcessStart,
  })
  process.exit(23)
}

if (mode === "model-not-found") {
  console.log(JSON.stringify({
    type: "error", timestamp: 1797264278691, sessionID: "ses_fixture",
    error: { type: "provider.no-route", message: "Model unavailable: extension-only/primary" },
  }))
  process.exit(1)
} else if (mode === "with-grandchild") {
  // 실제 반사 CLI를 반영하라: tool/agent 후손은 자체 pid만이 아니라 소유한다.
  const { spawn } = await import("node:child_process")
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => undefined, 60_000)"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })
  grandchild.unref()
  await writeMarker("grandchild.json", { pid: grandchild.pid })
} else if (mode === "graceful" || mode === "with-stubborn-grandchild") {
  let terminating = false
  process.on("SIGTERM", () => {
    if (terminating) return
    terminating = true
    void writeMarker("child-terminated.json", { signal: "SIGTERM" }).then(() => process.exit(0))
  })
  if (mode === "with-stubborn-grandchild") {
    const { spawn } = await import("node:child_process")
    const grandchild = spawn(process.execPath, [fileURLToPath(import.meta.url), "stubborn-grandchild", runDir], {
      stdio: "ignore",
      windowsHide: true,
    })
    grandchild.unref()
    await writeMarker("grandchild.json", { pid: grandchild.pid })
  }
} else if (mode === "held-exit") {
  // SIGTERM 후 깔끔하게 종료하지만, 테스트가 release-exit를 쓴 후에만 그렇다. 그래서 테스트는 데드라인 발생과 자식 종료 사이에서 시계를 옮길 수 있다.
  let terminating = false
  process.on("SIGTERM", () => {
    if (terminating) return
    terminating = true
    void writeMarker("child-terminated.json", { signal: "SIGTERM" }).then(() => {
      const exitWhenReleased = () => {
        if (existsSync(join(runDir, "release-exit"))) process.exit(0)
      }
      watch(runDir, exitWhenReleased)
      exitWhenReleased()
    })
  })
} else if (mode === "stubborn") {
  process.on("SIGTERM", () => {
    void writeMarker("child-terminated.json", { signal: "SIGTERM" })
  })
} else if (mode === "stubborn-grandchild") {
  process.on("SIGTERM", () => undefined)
} else if (mode === "release-exit") {
  // 테스트가 release-exit를 쓴 후, 데드라인 이전에 스스로 23으로 종료한다.
  const exitWhenReleased = () => {
    if (existsSync(join(runDir, "release-exit"))) process.exit(23)
  }
  watch(runDir, exitWhenReleased)
  exitWhenReleased()
}

const exitPort = Number(process.env.OMO_MEMORY_SUPERVISOR_EXIT_PORT)
if (mode !== "with-stubborn-grandchild" && Number.isInteger(exitPort)) {
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port: exitPort }, resolve)
    socket.once("error", reject)
  })
}
if (mode !== "stubborn-grandchild") await writeMarker("child-started.json", { pid: process.pid })
setInterval(() => undefined, 60_000)
