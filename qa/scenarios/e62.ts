import { sessionEvent } from "../lib/e2e-events.ts"
import { check, isRecord, type QaHost } from "../lib/e2e-host.ts"
import { memoryCommand } from "./e37.ts"

// E62는 `memory.enabled: false`에서도 `/search`가 실제 opencode 세션을 읽는지 본다. omo는 memory 설정과 상관없이
// `/search`에 세션 폴더를 넘긴다(omo `wiring-static.ts:270,335`, `commands/search.ts:63-80`).
export const E62_OPTIONS = { disabled_tools: ["todo"], backstop: false, memory: { enabled: false } }

const QUERY = "cobaltheron"

export async function e62(host: QaHost) {
  await host.plugin()
  const talk = await host.createSession()
  const command = await host.createSession()
  const feed = await host.events()
  const done = feed.events.length
  const { id } = await host.prompt(talk, `${QUERY} is the label. Reply with just OK. Do not repeat the label or call tools.`)
  await feed.wait("session.execution.succeeded", { after: done, match: sessionEvent(talk.sessionID) })
  const after = feed.events.length
  const result = await memoryCommand(host, command, "search", QUERY, "memoryOffSearch")
  const notice = feed.events.slice(after).find(event => event.type === "rpc.opencode-omo-plugin.notice" &&
    sessionEvent(command.sessionID)(event) && isRecord(event.data) && event.data.title === "/search")
  const data: unknown = notice?.data
  host.observations.memoryOffSearch = { error: result.error ?? null, data: data ?? null }
  check(result.error === undefined, `/search failed with memory disabled: ${result.error}`)
  check(isRecord(data) && typeof data.message === "string" && data.message.startsWith(`# Search: "${QUERY}" - 1 result`) &&
    data.message.includes(`session ${talk.sessionID}`) && data.message.includes(`entry ${id}`),
    "/search with memory disabled did not return the earlier session's message")
}
