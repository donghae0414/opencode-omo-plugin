import { existsSync } from "node:fs"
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
//
// E42는 앞에 공백이 있는 patch 헤더의 거부도 확인한다. 직접 호출하는 `patch`는 freeform 도구이고 Lark 문법이 헤더를 줄 맨 앞에 둔다
// (`core/src/tool/patch-grammar.txt`, `core/src/tool/plugin/patch.ts`). 그래서 모델은 들여쓴 헤더를 보낼 수 없다(실측: 모델이
// 들여쓰기를 빼고 보냄). `full_codemode`에서는 Code Mode 스크립트가 `patchText` 문자열로 `patch`를 부르므로 문법이 없다.
// opencode patch 파서는 헤더 줄을 trim()한 뒤 읽는다(`util/src/patch.ts`).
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

  // given: 다른 identity의 repo(실행 루트 HOME의 memory 루트)
  const foreignSystem = join(host.env.home, ".opencode-omo", "memory", "agents", "qa-foreign-00000000", "repo", "system")
  await mkdir(foreignSystem, { recursive: true })
  await writeFile(join(foreignSystem, "secret.md"), "---\ndescription: foreign\n---\nforeign\n")
  const indented = join(foreignSystem, "indented.md")
  const patchText = `*** Begin Patch\n  *** Add File: ${indented}\n+planted\n*** End Patch`

  // when: Code Mode 스크립트가 들여쓴 `*** Add File:` 헤더의 patch를 부른다
  await host.prompt(
    session,
    `Call the execute tool exactly once with a program that calls the patch tool with patchText set to exactly this JSON string value, keeping the two spaces before "*** Add File:": ${JSON.stringify(patchText)}. The program must catch any error and return its message. Do not call any other tool and do not retry. Then reply with the program's result verbatim.`,
  )

  // then: 스크립트의 patch 호출은 들여쓴 헤더로 실패했고, 결과는 omo 문구이고, 파일은 생기지 않는다. guard가 먼저 던지므로 프로브의
  // execute.before에는 patch 기록이 없다. 그래서 execute 결과의 `toolCalls`(실측 `{ tool, status, input }`)로 본다.
  const calls = (await host.toolEvents(session, "patchEvents"))
    .filter((event) => event.hook === "after" && event.tool === "execute")
    .flatMap((event) => (isRecord(event.output) && Array.isArray(event.output["toolCalls"]) ? event.output["toolCalls"] : []))
  check(calls.some((call) => isRecord(call) && call["tool"] === "patch" && call["status"] === "error" && isRecord(call["input"]) &&
    typeof call["input"]["patchText"] === "string" && call["input"]["patchText"].includes(`\n  *** Add File: ${indented}`)),
    "the Code Mode patch call did not carry the indented Add File header")
  const denied = tools(await host.transcript(session, "patchIndented"), "execute")
  check(JSON.stringify(denied).includes(`cross-identity memory access denied: patch to ${indented} belongs to another memory identity`), "the indented-header foreign patch was not denied with the omo text")
  check(!existsSync(indented), "the denied indented-header patch created the file")

  // when: Code Mode 스크립트가 경로 중간에 `\r`이 있는 `*** Add File:` 헤더의 patch를 부른다. opencode patch 파서는 `\n`으로만 줄을
  // 나누므로 경로는 `/tmp\r/..<다른 identity 경로>`이고, lexical resolve가 `/tmp\r/..`를 없앤다.
  const carriage = join(foreignSystem, "carriage.md")
  const carriagePath = `/tmp\r/..${carriage}`
  const carriageText = `*** Begin Patch\n*** Add File: ${carriagePath}\n+planted\n*** End Patch`
  await host.prompt(
    session,
    `Call the execute tool exactly once with a program that calls the patch tool with patchText set to exactly this JSON string value, keeping the carriage return (\\r) inside the path: ${JSON.stringify(carriageText)}. The program must catch any error and return its message. Do not call any other tool and do not retry. Then reply with the program's result verbatim.`,
  )

  // then: 스크립트의 patch 호출은 `\r`이 있는 헤더로 실패했고, 결과는 omo 문구이고, 파일은 생기지 않는다. 문구 안의 `\r`은 기록의
  // JSON 표기에 따라 달라지므로 `\r` 앞뒤의 문구를 확인한다. `\r`이 실제로 갔는지는 `toolCalls`의 `patchText`로 확인한다.
  const carriageCalls = (await host.toolEvents(session, "carriageEvents"))
    .filter((event) => event.hook === "after" && event.tool === "execute")
    .flatMap((event) => (isRecord(event.output) && Array.isArray(event.output["toolCalls"]) ? event.output["toolCalls"] : []))
  check(carriageCalls.some((call) => isRecord(call) && call["tool"] === "patch" && call["status"] === "error" && isRecord(call["input"]) &&
    typeof call["input"]["patchText"] === "string" && call["input"]["patchText"].includes(`\n*** Add File: ${carriagePath}\n`)),
    "the Code Mode patch call did not carry the Add File header with a carriage return in its path")
  const carriageDenied = JSON.stringify(tools(await host.transcript(session, "patchCarriage"), "execute"))
  check(carriageDenied.includes("cross-identity memory access denied: patch to /tmp") &&
    carriageDenied.includes(`/..${carriage} belongs to another memory identity`), "the carriage-return foreign patch was not denied with the omo text")
  check(!existsSync(carriage), "the denied carriage-return patch created the file")
}
