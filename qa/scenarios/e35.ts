import { existsSync } from "node:fs"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

// E35는 `memory.enabled: false`를 확인한다. senpi처럼 memory 도구는 등록되어 있고, 호출하면 unbound 오류를 준다.
// projection 블록은 없고, 실행 루트의 HOME에 memory 저장소를 만들지 않는다. 도구 섹션(`## memory`)은 memory가 직접 도구일 때만 들어가는데,
// QA 설정에서는 Code Mode가 memory를 가지므로(실측) 여기서는 보지 않는다. 그 규칙은 단위 테스트가 확인한다.
export const E35_OPTIONS = { memory: { enabled: false } }

const CALL =
  'Call the memory tool exactly once with these arguments: command "create", file_path "system/qa.md", ' +
  'description "QA", file_text "QA note.", reason "qa", source "agent". ' +
  "Do not retry. Then reply with the tool's result or error text verbatim."

export async function e35(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()

  // when
  const tools = await host.toolNames("tools")
  await host.prompt(session, CALL)
  const transcript = await host.transcript(session, "call")
  const requests = await host.contexts(session, "requests")

  // then
  check(tools.includes("memory"), "the memory tool is not registered when memory is disabled")
  const results = JSON.stringify(transcript.flatMap((message) => (message.type === "assistant" ? message.content.filter((part) => part.type === "tool") : [])))
  check(results.includes("no memory identity bound to this session yet"), "the memory call did not return the unbound error")
  const system = requests[0]?.system ?? []
  check(!system.some((part) => part.head.startsWith("<!-- opencode-omo-memory:")), "a disabled memory still projected a memory block")
  check(!existsSync(join(host.env.home, ".opencode-omo")), "a disabled memory created a memory directory")
}
