import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

const MARKER = "E31_NESTED_RULE_MARKER"

// 이 플러그인은 nested-agents-md를 옮기지 않는다. opencode read가 하위 디렉터리 AGENTS.md를 synthetic 메시지로
// 세션마다 한 번 넣는지 확인한다. 이 동작이 그 행을 제외로 둔 근거이다.
export async function e31(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await mkdir(join(host.env.work, "nested"), { recursive: true })
  await writeFile(join(host.env.work, "nested", "AGENTS.md"), `# Nested rules\n\n${MARKER}: answer in one word.\n`)
  await writeFile(join(host.env.work, "nested", "note.txt"), "note one\n")
  await writeFile(join(host.env.work, "nested", "other.txt"), "note two\n")

  // when
  await host.prompt(session, "Use the read tool on nested/note.txt, then use it on nested/other.txt. Use no other tool, then reply DONE.")

  // then
  const messages = await host.transcript(session, "nested")
  const reads = tools(messages, "read").filter((part) => part.state.status === "completed")
  check(reads.length >= 2, "the model did not complete two reads")
  const injected = messages.flatMap((message) => message.type === "synthetic" && message.text.includes(MARKER) ? [message] : [])
  host.observations.injected = injected.map((message) => ({ description: message.description, head: message.text.slice(0, 120) }))
  check(injected.length === 1, `the nested AGENTS.md was injected ${injected.length} times, not once`)
  check(injected[0]!.text.startsWith(`Instructions from: ${join(host.env.work, "nested", "AGENTS.md")}`),
    "the injected message does not name the nested AGENTS.md")
}
