import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { until } from "./e36.ts"
import { memoryCommand } from "./e37.ts"
import { PERSON_FACT } from "./e55.ts"

// E56은 `memory.people.enabled: false`를 실제 서버에서 확인한다(omo facts-batch-apply.ts:140-148, commands/people-runtime.ts:72-74).
// 1. 사람에 대한 사실은 facts 추출기가 notes/facts의 월별 파일에 쓰고, people/<slug>/는 만들지 않는다.
// 2. /people은 omo 문구로 거부한다. /sleeptime은 People: off를 보인다.
export const E56_OPTIONS = {
  memory: { facts: { debounce_settles: 1 }, people: { enabled: false } },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}
const EXTRACTION_DEADLINE_MS = 150_000

export async function e56(host: QaHost) {
  // given
  const identity = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const repo = identity.paths.repo
  const talk = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when
  await host.prompt(talk, PERSON_FACT)
  const talkSession = await host.client.session.get({ sessionID: talk.sessionID }, host.options)
  check(isRecord(talkSession) && talkSession.outcome === "succeeded", "the person-fact turn did not succeed")
  const noted = await until(async () => {
    const files = await readdir(join(repo, "notes", "facts")).catch(() => [] as string[])
    for (const file of files) {
      const text = await readFile(join(repo, "notes", "facts", file), "utf8")
      if (/Priya/.test(text)) return { file, text }
    }
    return undefined
  }, EXTRACTION_DEADLINE_MS, host.options.signal)
  host.observations.notesFact = noted

  // then
  check(noted !== undefined, "the person fact did not land in notes/facts with people disabled")
  check(!existsSync(join(repo, "people")), "a people/ record was created with people disabled")
  const refused = await memoryCommand(host, talk, "people", "", "peopleDisabled")
  check(refused.error === "people records are disabled (memory.people.enabled)", "/people did not refuse with people disabled")
  const sleeptime = (await memoryCommand(host, talk, "sleeptime", "", "sleeptime")).message ?? ""
  check(sleeptime.includes("People: off\n"), "/sleeptime does not show People: off")
}
