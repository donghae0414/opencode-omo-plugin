import { mkdirSync, writeFileSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { ABSTENTION_LINE, PEOPLE_ASK_PERSONA } from "../../src/memory/commands/people-ask.ts"
import { until } from "./e36.ts"
import { memoryCommand } from "./e37.ts"

// E55는 people 기록과 /people을 실제 서버에서 확인한다(omo facts-people-payload.ts, facts-batch-apply.ts:140-148,
// commands/people*.ts, palace/people.ts, commands/sleeptime.ts의 people 줄).
// 1. 사람에 대한 사실을 말하는 실제 대화 뒤에 facts 추출기가 그 사실을 people/<slug>/(card와 observations)에 쓰고 notes/facts에는 쓰지 않는다.
// 2. /people은 roster와 관계 그래프를, /people <이름>은 card와 관찰을 보인다. /sleeptime은 People 줄을 보인다.
// 3. 새 세션의 /people <이름> --ask는 앞 세션의 대화를 검색 근거로 쓰고 답한다. --ask 자식 요청은 persona 하나와 도구 0개이고,
//    SEARCH HITS에 앞 세션의 줄이 있다. 근거가 없는 사람에게는 자식을 띄우지 않고 ABSTENTION_LINE을 보인다.
// 4. provider fake의 근거로 session.list와 session.context의 실제 모양을 영수증에 남긴다.
export const E55_OPTIONS = {
  memory: { facts: { debounce_settles: 1 } },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}
export const PERSON_FACT =
  "My coworker Priya Raman is the release manager for the billing service, and she prefers written status updates over meetings. " +
  "Reply with one short sentence and call no tools."
const EXTRACTION_DEADLINE_MS = 150_000

async function personDir(repo: string, name: RegExp): Promise<string | undefined> {
  const entries = await readdir(join(repo, "people")).catch(() => [] as string[])
  return entries.find((entry) => name.test(entry))
}

async function notesMention(repo: string, needle: RegExp): Promise<boolean> {
  const files = await readdir(join(repo, "notes", "facts")).catch(() => [] as string[])
  for (const file of files) if (needle.test(await readFile(join(repo, "notes", "facts", file), "utf8"))) return true
  return false
}

async function probedSessions(host: QaHost): Promise<readonly string[]> {
  const seen = await host.client.rpc.call({ rpcID: "qa-tool-probe", method: "sessions", location: { directory: host.env.work }, input: {} }, host.options)
  return isRecord(seen.output) && Array.isArray(seen.output.sessionIDs) ? (seen.output.sessionIDs as string[]) : []
}

export async function e55(host: QaHost) {
  // given: memory 도구로 쓴 적이 없는 identity
  const identity = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const repo = identity.paths.repo
  const talk = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when: 사람에 대한 사실을 말한다. 턴이 정상으로 끝나면 추출기가 그 사실을 기록한다
  await host.prompt(talk, PERSON_FACT)
  const talkSession = await host.client.session.get({ sessionID: talk.sessionID }, host.options)
  check(isRecord(talkSession) && talkSession.outcome === "succeeded", "the person-fact turn did not succeed")
  const slug = await until(() => personDir(repo, /priya/), EXTRACTION_DEADLINE_MS, host.options.signal)
  host.observations.personSlug = slug
  check(slug !== undefined, "the facts extractor wrote no people/<slug>/ record for Priya")
  const observations = await until(
    async () => (await readFile(join(repo, "people", slug, "observations.md"), "utf8").catch(() => undefined)),
    EXTRACTION_DEADLINE_MS,
    host.options.signal,
  )
  const card = await readFile(join(repo, "people", slug, "card.md"), "utf8").catch(() => undefined)
  host.observations.personObservations = observations
  host.observations.personCard = card
  check(observations !== undefined && /written status updates|release manager/i.test(observations), "people/<slug>/observations.md does not hold the stated fact")
  check(card?.includes("kind: person") === true, "people/<slug>/card.md is not a person card")
  check(!(await notesMention(repo, /Priya/)), "the person fact also landed in notes/facts")

  // then: /people roster, /people <이름>, /sleeptime
  const roster = (await memoryCommand(host, talk, "people", "", "peopleRoster")).message ?? ""
  check(roster.includes(`${slug}  `) && /# People \(\d+\)/.test(roster), "/people did not list the person in the roster")
  const shown = (await memoryCommand(host, talk, "people", "Priya Raman", "peopleCard")).message ?? ""
  check(shown.includes(`(${slug})`) && shown.includes("## Observations") && /written status updates|release manager/i.test(shown),
    "/people <name> did not show the card with its observations")
  const sleeptime = (await memoryCommand(host, talk, "sleeptime", "", "sleeptime")).message ?? ""
  check(sleeptime.includes("People: on\nPeople entries: max 40 entries\nPeople chars: max 200 chars"), "/sleeptime has no People lines")

  // 실제 모양: provider가 읽는 session.list 한 항목과 session.context 메시지
  const listed = await host.client.session.list({}, host.options)
  host.observations.observedSessionList = isRecord(listed) && Array.isArray(listed.data) ? listed.data.slice(0, 3) : listed
  host.observations.observedTalkContext = await host.client.session.context({ sessionID: talk.sessionID }, host.options)

  // when: 새 세션에서 --ask를 묻는다. 근거는 card, 관찰, 앞 세션(talk)의 대화 검색이다
  const next: Session = await host.createSession()
  const before = new Set(await probedSessions(host))
  const asked = (await memoryCommand(host, next, "people", `${slug} --ask "Which kind of status updates does Priya prefer?"`, "peopleAsk")).message ?? ""
  check(asked !== ABSTENTION_LINE && /written/i.test(asked), "/people --ask did not answer from the evidence")
  const askSession = (await probedSessions(host)).find((sessionID) => !before.has(sessionID))
  host.observations.askSession = askSession
  check(askSession !== undefined, "no --ask session made a model request")
  const askRequests = await host.contexts({ sessionID: askSession }, "askRequests")
  check(askRequests.length > 0 && askRequests.every((request) => request.tools.length === 0), "the --ask request offered tools")
  check(askRequests.every((request) => request.system.length === 1 && request.system[0]!.head.startsWith(PEOPLE_ASK_PERSONA.slice(0, 60))),
    "the --ask request carries system text beyond the people-ask persona")
  const prompt = askRequests[0]!.messages[0]
  check(prompt?.role === "user" && askRequests[0]!.messages.length === 1, "the --ask request carries messages beyond the question")
  const askPrompt = `${prompt.head}${prompt.tail}`
  check(/SEARCH HITS\n\d{4}-\d\d-\d\dT[^\n]*Priya Raman/.test(askPrompt), "SEARCH HITS hold no line from the earlier conversation")
  const children = await host.client.session.list({}, host.options)
  check(!JSON.stringify(children).includes(askSession), "the --ask session was not removed")

  // when / then: 근거가 없는 사람은 자식을 띄우지 않고 ABSTENTION_LINE이다
  mkdirSync(join(repo, "people", "zebulon-quarrington"), { recursive: true })
  writeFileSync(join(repo, "people", "zebulon-quarrington", "card.md"), "---\ndescription: Person - Zebulon Quarrington\nkind: person\n---\n")
  const quiet = new Set(await probedSessions(host))
  const abstained = await memoryCommand(host, next, "people", 'zebulon-quarrington --ask "Does Zebulon ship on Fridays?"', "peopleAbstain")
  check(abstained.message === ABSTENTION_LINE, "/people --ask without evidence did not abstain with the exact line")
  check((await probedSessions(host)).every((sessionID) => quiet.has(sessionID)), "an --ask without evidence launched a child")

  // 실제 모양: 도구 호출과 그 결과가 있는 session.context(provider의 toolResult 문서 근거)
  writeFileSync(join(host.env.work, "people-qa.txt"), "Priya Raman keeps a tea mug on her desk.\n")
  const reader = await host.createSession()
  await host.prompt(reader, 'Use the read tool to read the file "people-qa.txt" in the working directory, then reply with the single word DONE.')
  host.observations.observedToolContext = await host.client.session.context({ sessionID: reader.sessionID }, host.options)
}
