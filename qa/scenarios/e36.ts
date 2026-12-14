import { spawnSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"

// E36은 agreements 원장을 실제 서버에서 확인한다. /agreements 명령은 사람의 쓰기(human-command 커밋)이고 결과를 TUI 알림으로 보인다.
// QA 서버의 HOME은 실행 루트 아래이다(qa-env). memory 루트는 그 HOME의 `.opencode-omo/memory`이다.
const CREATE =
  'Call the memory tool exactly once with these arguments: command "create", file_path "system/qa-build.md", ' +
  'description "QA build command", file_text "The build command is bun run build.", reason "remember the build command", ' +
  'source "agent". Then reply DONE.'

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  check(result.status === 0, `git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

/** 명령 하나를 보내고, 그 세션의 /agreements 알림 본문 또는 명령 오류 텍스트를 돌려준다. */
async function agreements(host: QaHost, session: Session, text: string, label: string) {
  const feed = await host.events()
  const after = feed.events.length
  const outcome = await host.command(session, text, "agreements").then(
    (result) => ({ result }),
    (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
  )
  host.observations[label] = outcome
  if ("error" in outcome) return { error: outcome.error }
  const notice = await feed.wait("rpc.opencode-omo-plugin.notice", {
    after,
    match: (event) => sessionEvent(session.sessionID)(event) && (event.data as { readonly title?: unknown }).title === "/agreements",
  })
  const message = String((notice.data as { readonly message?: unknown }).message)
  host.observations[`${label}Notice`] = message
  return { message }
}

export async function e36(host: QaHost) {
  // given
  const memoryRoot = join(host.env.home, ".opencode-omo", "memory")
  const identity = resolveAutoIdentity(host.env.work, memoryRoot)
  const repo = identity.paths.repo
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  // when / then: repo가 없으면 senpi 문구로 거부한다
  const early = await agreements(host, session, "list", "listBeforeRepo")
  check(JSON.stringify(early).includes("memory repository is not initialized yet"), "/agreements did not refuse a session without a memory repository")

  // when: 첫 memory 쓰기로 repo를 만들고, 사람이 약속을 더하고 확인하고 지운다
  await host.prompt(session, CREATE)
  const messages = await host.transcript(session, "create")
  check(JSON.stringify(messages).includes("committed locally"), "the memory create call did not commit")
  const added = await agreements(host, session, "add --project Ask before deleting a branch.", "add")
  const id = /^([0-9a-f]{10}) {2}\[project\] \[human\] broken x0$/m.exec(added.message ?? "")?.[1]
  check(id !== undefined, "/agreements add did not list the new human agreement")
  const ledger = await readFile(join(repo, "system", "agreements.md"), "utf8")
  host.observations.ledgerAfterAdd = ledger
  check(ledger.includes("Ask before deleting a branch."), "the ledger file does not hold the added agreement")
  const addCommit = git(repo, "log", "-1", "--format=%an%n%B")
  host.observations.addCommit = addCommit
  check(addCommit.includes("Human\nadd agreement") && addCommit.includes("Omo-Writer: human-command") && addCommit.includes(`Omo-Session: ${session.sessionID}`),
    "the /agreements add commit lacks the human author or trailers")
  const acked = await agreements(host, session, `ack ${id}`, "ack")
  check(JSON.stringify(acked).includes("made no effective changes"), "acknowledging an unbroken agreement was not refused as no change")
  const dropped = await agreements(host, session, `drop ${id}`, "drop")
  check(dropped.message?.endsWith("\nno agreements yet; /agreements add <text> records one in your words") === true, "/agreements drop did not leave an empty ledger")
  const missing = await agreements(host, session, `drop ${id}`, "dropMissing")
  check(JSON.stringify(missing).includes(`no agreement has id ${id}`), "dropping a removed agreement did not name the missing id")
}
