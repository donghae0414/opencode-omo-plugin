// reflection 자식(`opencode run --format json`)의 출력을 omo가 senpi `-p` 출력에서 읽는 값으로 바꾼다. 연결 코드는 이 패키지의 MIT 코드이다.
// - senpi `-p`는 마지막 답만 stdout에 쓰고 오류를 stderr에 쓴다. omo는 stdout을 실행 보고서(`reflection-recap.ts`)로, stderr 끝을 실패
//   detail(`run-finalization*.ts`)로 읽는다.
// - `opencode run --format json`은 stdout에 이벤트 한 줄씩을 쓴다(opencode 2.5.1 실측): `{"type":"step_start",...}`,
//   `{"type":"text",...,"part":{"type":"text","text":"OK",...}}`, `{"type":"step_finish",...}`, 실패하면
//   `{"type":"error",...,"error":{"type":"provider.no-route","message":"Model unavailable: openai/no-such-model-xyz"}}`(exit 1).
//   stderr는 비어 있다. 그래서 보고서는 `text` 이벤트의 글이고, 실패 detail에는 stderr 끝 뒤에 `error` 이벤트 줄을 더한다.
import { join } from "node:path"

import { readRunTextTail } from "./run-artifacts"

/** `text` 이벤트의 글을 차례대로 잇는다. JSON 이벤트 줄이 아니면 그 줄을 그대로 둔다(옛 기록과 테스트). */
export function opencodeReportText(stdout: string): string {
  return stdout
    .split("\n")
    .flatMap((line) => {
      const event = parseEvent(line)
      if (event === undefined) return line.trim().length === 0 ? [] : [line]
      const part = event.part
      return event.type === "text" && isRecord(part) && typeof part.text === "string" ? [part.text] : []
    })
    .join("\n")
}

/** `error` 이벤트마다 `<type>: <message>` 한 줄이다. */
export function opencodeErrorText(stdout: string): string {
  return stdout
    .split("\n")
    .flatMap((line) => {
      const event = parseEvent(line)
      if (event?.type !== "error" || !isRecord(event.error) || typeof event.error.message !== "string") return []
      return [typeof event.error.type === "string" ? `${event.error.type}: ${event.error.message}` : event.error.message]
    })
    .join("\n")
}

/** omo가 읽는 `child-stderr.log` 끝에 stdout의 opencode 오류 이벤트를 더한다. */
export async function readChildFailureText(runDir: string, maxBytes: number): Promise<string> {
  const [stderr, stdout] = await Promise.all([
    readRunTextTail(join(runDir, "child-stderr.log"), maxBytes),
    readRunTextTail(join(runDir, "child-stdout.log"), maxBytes),
  ])
  return [stderr.trim(), opencodeErrorText(stdout)].filter((part) => part.length > 0).join("\n")
}

function parseEvent(line: string): Record<string, unknown> | undefined {
  if (!line.startsWith("{")) return undefined
  try {
    const value: unknown = JSON.parse(line)
    return isRecord(value) && typeof value.type === "string" ? value : undefined
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
