// omo 원본 omo-senpi `components/memory/palace/report.ts:26-35`, `command-runtime.ts:29-51`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: opencode 서버 플러그인은 TUI 연결 여부를 알 수 없다. `packages/plugin/src/promise/rpc.ts:19-22`의 emit은 수신 여부를 반환하지
// 않고, `packages/server/src/event-feed.ts:57,97-109`는 이벤트 종류만 추적한다. 따라서 경로를 서버 로그에 한 번 남긴 뒤 브라우저를 열거나 알림을 보낸다.
import { execFile } from "node:child_process"
import type { CommandOutput, MemoryCommandDeps } from "../commands/shared"

const REMOTE_ENV_KEYS = ["TMUX", "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT"] as const
const OPENER_TIMEOUT_MS = 30_000

export type PalaceExec = (
  command: string,
  args: readonly string[],
) => Promise<{ readonly code: number }>

export async function reportPalace(
  path: string,
  output: CommandOutput,
  deps: Pick<MemoryCommandDeps, "log" | "palace">,
): Promise<void> {
  deps.log?.(`/palace: ${path}`)
  const { env = process.env, platform = process.platform, exec } = deps.palace ?? {}
  if (exec === undefined || REMOTE_ENV_KEYS.some((key) => (env[key] ?? "").length > 0)) {
    await output.respond(path)
    return
  }

  const [command, ...args] = platform === "darwin" ? ["open"] : platform === "win32" ? ["start", ""] : ["xdg-open"]
  const result = await exec(command, [...args, path]).catch(() => undefined)
  if (result?.code !== 0) await output.respond(path)
}

export const execPalaceOpener: PalaceExec = (command, args) => new Promise((resolve, reject) => {
  const options = { windowsHide: true, timeout: OPENER_TIMEOUT_MS }
  const done = (error: Error | null) => {
    if (error !== null) reject(error)
    else resolve({ code: 0 })
  }
  if (command === "start") {
    // `start`는 cmd의 내장 명령이다. 경로는 명령문에 넣지 않고 환경 변수로 넘긴다.
    execFile("cmd.exe", ["/d", "/v:off", "/s", "/c", '"start "" "%OMO_PALACE_VIEWER%" "'], {
      ...options,
      windowsVerbatimArguments: true,
      env: { ...process.env, OMO_PALACE_VIEWER: args[1] },
    }, done)
    return
  }
  execFile(command, args, options, done)
})
