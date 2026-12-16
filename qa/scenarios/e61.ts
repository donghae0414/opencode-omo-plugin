import { execFileSync } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { KIBITZER_WAKES_FILENAME, kibitzerSidecarSessionDir } from "../../src/memory/kibitzer/observe-paths.ts"
import type { KibitzerWakeRecord } from "../../src/memory/kibitzer/observe-record.ts"
import { check, isRecord, type QaHost } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { E57_OPTIONS } from "./e57.ts"

// E61은 실제 서버에서 실행 중인 kibitzer 자식에 들어간 steer가 소비된 뒤, 같은 자식의 다음 wake 요청에도 원래 자리에
// 한 번 남는지 본다. senpi는 소비한 steer를 자식 세션 기록에 남긴다(agent-session.ts:5121-5132).
// 프로브가 자식의 첫 요청을 멈춘 동안 두 번째 입력이 다른 노트와 일치한다. 그 봉투는 실행 중인 turn의 steer가 된다.
export const E61_OPTIONS = E57_OPTIONS

const NOTES = [
  { path: "notes/canary.md", topic: "Kubernetes progressive canary rollout readiness", hint: "The canary error threshold is exactly 0.37 percent." },
  { path: "notes/vacuum.md", topic: "PostgreSQL vacuum freeze transaction age", hint: "The vacuum review starts at 713 million transactions." },
  { path: "notes/tls.md", topic: "TLS certificate rotation expiry monitoring", hint: "The expiry alarm fires at 29 days." },
] as const
const NEXT = "Reply with exactly DONE. Do not call tools or repeat any reference material."

type Row = { readonly kind: string; readonly source?: string; readonly text?: string }

async function rows(path: string): Promise<Row[]> {
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return ""
  })
  return text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as Row)
}

export async function e61(host: QaHost) {
  const { paths } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  await mkdir(join(paths.repo, "notes"), { recursive: true })
  for (const { path, topic, hint } of NOTES) await writeFile(join(paths.repo, path), `---\ndescription: ${topic}\n---\n\n# ${topic}\n\n${hint}\n`)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: paths.repo })
  git("init", "-q")
  git("add", "notes")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Seed E61 notes")
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  const parent = await host.createSession()
  const dir = kibitzerSidecarSessionDir(paths.recall, parent.sessionID)
  const control = async (action: string, note?: (typeof NOTES)[number]) => {
    const { output } = await host.client.rpc.call({
      rpcID: "qa-tool-probe", method: "e58", location: { directory: host.env.work },
      input: { action, sessionID: parent.sessionID, ...(note && { path: note.path, hint: note.hint }) },
    }, host.options)
    check(isRecord(output), "invalid probe response")
    return output
  }
  const wakes = async (count: number, label: string) => {
    const records = await until(async () => {
      const text = await readFile(join(dir, KIBITZER_WAKES_FILENAME), "utf8").catch(() => "")
      const parsed = text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as KibitzerWakeRecord)
      host.observations[label] = parsed
      return parsed.length >= count ? parsed : undefined
    }, 60_000, host.options.signal)
    check(records !== undefined, `the kibitzer wake did not settle: ${label}`)
    return records
  }

  // 첫 입력이 자식을 만들고, 프로브가 그 첫 요청을 멈춘다.
  await control("arm-idle", NOTES[0])
  await host.prompt(parent, `Acknowledge this topic: ${NOTES[0].topic}. ${NEXT}`)
  check(await until(async () => (await control("status")).childHeld === true ? true : undefined, 30_000, host.options.signal),
    "the kibitzer did not reach its first request")
  const children = () => feed.events.flatMap(event => event.type === "session.created" && event.data.agent === "memory-kibitzer" ? [event.data] : [])
  const [child] = children()
  check(child !== undefined, "no kibitzer session was created")

  // 자식이 멈춘 동안 두 번째 입력이 다른 노트와 일치한다. 그 봉투는 실행 중인 turn의 steer가 된다.
  // 입력 wake는 `inbox.delivered`에서 시작한다. 부모 turn은 모델 호출을 기다리므로, 그 turn이 끝나면 steer 제안은 이미 처리되었다.
  // 그렇지 않았다면 아래의 `steered === 1` 확인이 실패한다.
  await host.prompt(parent, `Acknowledge this topic: ${NOTES[1].topic}. ${NEXT}`)
  await control("child")
  const first = await wakes(1, "firstWake")
  host.observations.firstWakeSteered = first[0]?.steered
  check(first[0]?.steered === 1, "the second input did not steer the running kibitzer turn")
  const audit = await rows(join(dir, "child.jsonl"))
  host.observations.childAuditAfterSteer = audit.map(({ kind, source }) => ({ kind, source }))
  const steer = audit.find(row => row.kind === "input" && row.source === "steer")
  check(steer?.text?.includes(NOTES[1].path) === true, "the child audit has no steer input for the second note")
  const steerText = steer.text!
  // steer가 소비되지 않았다면 sidecar가 그 봉투를 follow-up으로 다시 보낸다. 그러면 이 확인은 뜻이 없다.
  check(!audit.some(row => row.kind === "input" && row.source === "follow_up" && row.text?.includes(NOTES[1].path)),
    "the steer was not consumed in its turn; it was replayed as a follow-up")
  await host.idle({ sessionID: child.sessionID })
  const before = await host.contexts({ sessionID: child.sessionID }, "childRequestsAfterFirstWake")

  // 세 번째 입력이 같은 자식을 follow-up으로 깨운다.
  await host.prompt(parent, `Acknowledge this topic: ${NOTES[2].topic}. ${NEXT}`)
  await wakes(2, "secondWake")
  await host.idle({ sessionID: child.sessionID })
  const after = (await host.contexts({ sessionID: child.sessionID }, "childRequestsAfterSecondWake")).slice(before.length)
  check(children().length === 1 && after.length > 0, "the follow-up did not reuse the same kibitzer session")
  const next = after[0]!
  const steerAt = next.messages.map((message, index) => ({ message, index })).filter(({ message }) => message.role === "user" && message.tail === steerText.slice(-6000))
  const followUpAt = next.messages.findIndex(message => message.role === "user" && message.tail.includes(NOTES[2].path))
  host.observations.nextWakeShape = { roles: next.messages.map(message => message.role), steerAt: steerAt.map(({ index }) => index), followUpAt }
  check(steerAt.length === 1 && followUpAt > steerAt[0]!.index,
    "the consumed steer was not in the next wake's request exactly once, before the follow-up input")
}
