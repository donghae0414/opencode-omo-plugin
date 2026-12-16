// omo 원본 omo-senpi `components/memory/palace/command-runtime.ts:13-41`와 `components/memory/wiring.ts:310-316`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: 명령을 실행한 세션의 바인딩과 플러그인 설정을 읽는다. 결과를 모델 컨텍스트에 보내지 않는다.
import { CommandOutput, type MemoryCommandDeps } from "../commands/shared"
import { identityContext } from "../context"
import { generatePalaceHtml } from "./generator"
import { reportPalace } from "./report"

const UNBOUND_NOTICE = "memory is not bound in this session, so /palace has nothing to render"

export async function runPalaceCommand(deps: MemoryCommandDeps, sessionID: string): Promise<void> {
  const output = new CommandOutput(deps, sessionID, "/palace")
  const session = await deps.sessions.get(sessionID)
  if (session === undefined) {
    await output.respond(UNBOUND_NOTICE, "warning")
    return
  }

  const people = deps.settings.people
  const now = deps.now ?? Date.now
  const { path } = await generatePalaceHtml(identityContext(session), {
    now: () => new Date(now()),
    people: { enabled: people.enabled, limits: { maxEntries: people.max_entries, maxEntryChars: people.max_entry_chars } },
  })
  await reportPalace(path, output, deps)
}
