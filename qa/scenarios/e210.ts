import { readFile } from "node:fs/promises"
import { readmeFullOptions } from "../../test/helpers/readme-config.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { assistantTexts } from "./e89.ts"

// E210은 README의 "전체 설정" 블록(모든 옵션 키의 기본값)을 플러그인 옵션으로 준 실제 opencode serve를 본다.
// 판정은 플러그인 목록의 활성 상태, 서버 로그의 옵션 보고 줄 수(0), 모델 응답이다.

export const E210_OPTIONS = await readmeFullOptions()

const REPLY = "E210-OK"

export async function e210(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, `Reply with the single word ${REPLY}.`)
  const replies = assistantTexts(await host.transcript(session, "reply"))
  host.observations.replies = replies
  check(replies.some((text) => text.includes(REPLY)), `the model reply has no ${REPLY}`)
  const log = await readFile(host.env.serverLog, "utf8")
  const reports = log.split("\n").filter((line) => line.includes('option "') || line.includes('option \\"'))
  host.observations.optionReports = reports.map((line) => line.slice(0, 500))
  host.observations.optionKeys = Object.keys(E210_OPTIONS)
  check(reports.length === 0, `the server log has ${reports.length} option report(s)`)
}
