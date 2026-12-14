import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { ProbedRequest, QaHost } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { memoryCommand } from "./e37.ts"

// E39는 `<memory_notice>` 줄과 /recompile을 실제 서버에서 확인한다(senpi prompt-notice.ts, projection-pin.ts, projection-expiry.ts).
// nudge는 2 user turn마다로 줄인다. 한 세션에서:
// 1. 곧 만료되는 system 파일을 커밋하고 첫 프롬프트로 pin한다.
// 2. pin 뒤에 다른 writer가 system 파일을 커밋하고, 만료 시각이 지난다.
// 3. 두 번째 프롬프트의 요청에는 nudge, pin 뒤 변경, 만료 줄이 senpi 순서로 한 notice에 있고, system 블록은 pin한 그대로이다.
// 4. 세 번째 프롬프트에는 같은 변경과 만료를 다시 알리지 않는다.
// 5. /recompile 뒤의 프롬프트는 HEAD로 다시 컴파일한다.
export const E39_OPTIONS = { memory: { nudge: { every_user_turns: 2 } } }

const REPLY = "Reply with the single word OK and call no tools."
const MARKER = "QA-RECOMPILE-MARKER"
// 첫 프롬프트(모델 turn)가 끝난 뒤에 만료되어야 pin 때 살아 있는 항목이 된다. 느린 모델 turn보다 넉넉하게 잡는다.
const EXPIRY_MS = 120_000

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  check(result.status === 0, `git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

function commit(repo: string, path: string, content: string) {
  mkdirSync(join(repo, path, ".."), { recursive: true })
  writeFileSync(join(repo, path), content)
  git(repo, "add", path)
  git(repo, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", `qa: ${path}`)
}

const memoryPart = (request: ProbedRequest | undefined, id: string) =>
  request?.system.find((part) => part.head.startsWith(`<!-- opencode-omo-memory:${id}:begin -->`))
const notices = (request: ProbedRequest | undefined) =>
  (request?.messages ?? []).filter((message) => message.role === "user" && message.tail.startsWith("<memory_notice>")).map((message) => message.tail)

export async function e39(host: QaHost) {
  // given: 곧 만료되는 system 파일이 있는 repo
  const identity = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const repo = identity.paths.repo
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  check((await memoryCommand(host, session, "memfs", "init", "memfsInit")).message !== undefined, "/memfs init failed")
  const expiresAt = new Date(Date.now() + EXPIRY_MS).toISOString().replace(/\.\d{3}Z$/, "Z")
  commit(repo, "system/qa-outage.md", `---\ndescription: QA outage\nexpires: ${expiresAt}\n---\nThe QA provider is down.\n`)

  // when: 첫 프롬프트로 pin하고, 다른 writer가 커밋하고, 만료 시각이 지난 뒤 두 번째와 세 번째 프롬프트
  await host.prompt(session, REPLY)
  check(Date.now() < Date.parse(expiresAt), "the first prompt outlasted the expiry window")
  commit(repo, "system/qa-recompile.md", `---\ndescription: QA recompile\n---\n${MARKER}\n`)
  // 만료 시각이 지나야 하는 시나리오이다. 시간 자체가 검사 대상이다.
  await Bun.sleep(Math.max(0, Date.parse(expiresAt) - Date.now() + 1_000))
  await host.prompt(session, REPLY)
  await host.prompt(session, REPLY)
  const requests = await host.contexts(session, "requests")
  host.observations.notices = requests.map(notices)

  // then: 두 번째 프롬프트의 요청에 세 줄이 senpi 순서로 있고, 블록은 pin한 그대로이다
  const second = requests.find((request) => notices(request).length > 0)
  const notice = notices(second).at(-1) ?? ""
  const pinned = new RegExp(
    "^<memory_notice>\\n" +
      "- 2 user turns since your last memory save\\. Save durable facts now, or decide nothing qualifies\\.\\n" +
      "- Memory changed after this session's prompt was pinned to [0-9a-f]{7}: added system/qa-recompile\\.md\\. The prompt keeps the pinned copy; read a file when it matters now\\.\\n" +
      "- Expired since this prompt was pinned \\(no longer true\\): system/qa-outage\\.md\\.\\n" +
      "</memory_notice>$",
  )
  check(pinned.test(notice), "the second prompt's notice lacks the nudge, change or expiry line")
  check(memoryPart(second, identity.id)?.tail.includes(MARKER) === false, "the pinned block already shows the commit made after the pin")
  // notice는 senpi의 숨은 메시지처럼 그 사용자 메시지 뒤에 남아 뒤 요청에도 있다. 세 번째 메시지의 새 notice는 nudge(3 turn)만 있다
  const last = notices(requests.at(-1))
  check(last.length === 2 && last[0] === notice, "the second prompt's notice did not stay after its message")
  check(last[1] === "<memory_notice>\n- 3 user turns since your last memory save. Save durable facts now, or decide nothing qualifies.\n</memory_notice>",
    "the third prompt announced the change or expiry again")

  // when / then: /recompile 뒤의 프롬프트는 HEAD로 컴파일한다
  const recompile = await memoryCommand(host, session, "recompile", "", "recompile")
  check(recompile.message === `memory prompt cache cleared for ${identity.id}; the next agent run recompiles from HEAD (the current run keeps its prompt)`, "/recompile did not answer")
  await host.prompt(session, REPLY)
  const after = (await host.contexts(session, "afterRecompile")).at(-1)
  check(memoryPart(after, identity.id)?.tail.includes(MARKER) === true, "the request after /recompile does not show the new commit")
}
