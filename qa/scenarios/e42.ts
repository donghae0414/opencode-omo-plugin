import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { UNVERIFIED_RECEIPT_NOTICE } from "../../src/memory/receipt-read-guard.ts"
import { E34_CONFIG } from "./e34.ts"

// E42는 Code Mode 안의 read가 받는 영수증 알림을 확인한다. opencode는 `full_codemode` 실험 플래그가 켜져 있을 때만 read를 Code Mode
// 카탈로그에 넣는다(`core/src/tool/plugin/read.ts`의 `codemode` 옵션). 그래서 E42는 이 플래그를 켠 서버에서 실행한다(E40의 기본 QA
// 설정에서는 스크립트가 `tools.read`를 찾지 못한다: 실측 "Unknown tool 'read'"). 알림은 파일 내용으로 정해지므로 영수증 파일은 작업
// 디렉터리에 둔다.
export const E42_CONFIG = { ...E34_CONFIG, experimental: { full_codemode: true } }

export async function e42(host: QaHost) {
  // given: provenance 영수증 파일
  const receipt = join(host.env.work, "notes", "qa-receipt.md")
  await mkdir(join(host.env.work, "notes"), { recursive: true })
  await writeFile(receipt, "---\ndescription: QA receipt\nprovenance: user said keep tabs\n---\nKeep tabs.\n")
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  // when: Code Mode 스크립트가 영수증을 읽고 read 결과를 그대로 돌려준다
  await host.prompt(session, `Call the execute tool exactly once with a program that calls the read tool with path "${receipt}" and returns that read call's result unchanged. Do not call any other tool and do not retry. Then reply with the program's result verbatim.`)

  // then: Code Mode read의 output은 read 모양 그대로이고 content 끝에 알림이 있다
  const events = await host.toolEvents(session, "toolEvents")
  const read = events.find((event) => event.hook === "after" && event.codemode && event.tool === "read")
  check(read !== undefined, "the model did not read the receipt inside Code Mode")
  const output = read.output
  check(isRecord(output) && output["type"] === "text" && typeof output["content"] === "string" && output["content"].includes("Keep tabs.") &&
    output["content"].endsWith(`\n\n${UNVERIFIED_RECEIPT_NOTICE}`), "the Code Mode read output has no UNVERIFIED notice")

  // then: 스크립트가 돌려준 execute 결과에도 알림이 있다
  const execute = tools(await host.transcript(session, "receipt"), "execute")
  check(JSON.stringify(execute).includes(UNVERIFIED_RECEIPT_NOTICE.slice(0, 60)), "the execute result has no UNVERIFIED notice")
}
