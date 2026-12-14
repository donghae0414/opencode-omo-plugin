// senpi omo-senpi `components/memory/commands/agreements.ts`(oh-my-openagent ceec5ecc4b)를 옮겼다.
// /agreements는 system/agreements.md에 대한 사람의 명령이다. 사람이 쓴 항목(`by: human`)을 만들고, 바꾸고, 확인하고, 지울 수 있는 유일한
// 쓰기 경로이다. 자동화는 memory-core의 agreements guard가 그 변경을 거부한다.
// 바꾼 점:
// - senpi `respond`(사람에게만 보이는 알림) 대신 `/todo`처럼 TUI 알림(notice)으로 결과를 보이고, 오류는 명령 오류로 던진다.
// - opencode 명령에는 인자 힌트 칸이 없어 senpi `argumentHint`를 설명 끝에 붙인다(오너 결정).
// - senpi `bustPromptCache`는 부르지 않는다. 이 플러그인의 컴파일 캐시는 revision을 키로 쓰므로 새 커밋은 새로 컴파일한다.
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { agreementItemsOf, readAgreementsWorktree, renderAgreementsFile } from "./core/agreements/ledger-file"
import { sortAgreements } from "./core/agreements/format"
import { ackAgreement, addHumanAgreement, dropAgreement } from "./core/agreements/mutate"
import { agreementTextProblem, cleanAgreementText } from "./core/agreements/record"
import { AGREEMENTS_PATH, type AgreementItem } from "./core/agreements/types"
import { existsSync, mkdir, writeFile } from "./core/fs/resilient"
import { GitMemoryRepo } from "./core/git/repo"
import { withLock } from "./core/locks/acquire"
import { memoryWriterLockPath } from "./core/locks/domains"
import { createLockRecord } from "./core/locks/lock-record"
import { strippedLegacyUserHeader } from "./core/tools/claim-frontmatter"
import { commitMemoryWrite, type MemoryWriteLock } from "./core/tools/commit-write"
import type { Notice } from "../goal/notice.ts"
import type { MemorySession, MemorySessions } from "./sessions.ts"
import { describeCommand } from "./commands/register.ts"

const USAGE = "usage: /agreements [list] | add [--project] <agreement> | ack <id> | drop <id>"
const DESCRIPTION = describeCommand(
  "List, add, acknowledge, or drop your standing agreements with the agent.",
  "[list] | add [--project] <text> | ack <id> | drop <id>",
)

type Deps = {
  readonly sessions: Pick<MemorySessions, "get">
  readonly notify: (sessionID: string, notice: Notice) => Promise<void>
  readonly now?: () => number
}

export function registerAgreementsCommand(command: Pick<Plugin.Context["command"], "transform">, deps: Deps) {
  return command.transform((editor) => editor.add({
    name: "agreements",
    description: DESCRIPTION,
    async execute({ sessionID, prompt }) {
      const session = await deps.sessions.get(sessionID)
      if (session === undefined) throw new Error("memory is not bound to this session; start a session with memory enabled and retry")
      if (!existsSync(join(session.paths.repo, ".git")))
        throw new Error("memory repository is not initialized yet; run /memfs init first")
      const [verb = "list", ...rest] = prompt.text.trim().split(/\s+/).filter(Boolean)
      const repo = new GitMemoryRepo({ dir: session.paths.repo, agentId: session.identity })
      const show = (message: string) => deps.notify(sessionID, { variant: "info", title: "/agreements", message })
      if (verb === "list") return show(renderList(agreementItemsOf(await readAgreementsWorktree(repo.dir))))
      if (verb === "add") {
        const project = rest[0] === "--project"
        const text = cleanAgreementText((project ? rest.slice(1) : rest).join(" "))
        const problem = agreementTextProblem(text)
        if (problem !== undefined) throw new Error(`${problem}\n${USAGE}`)
        const today = new Date(deps.now?.() ?? Date.now()).toISOString().slice(0, 10)
        return show(await write(session, repo, sessionID, "add agreement", (items) =>
          addHumanAgreement(items, text, project ? "project" : "global", today)))
      }
      if ((verb === "ack" || verb === "drop") && rest.length === 1 && rest[0] !== undefined) {
        const id = rest[0]
        const change = verb === "ack" ? ackAgreement : dropAgreement
        return show(await write(session, repo, sessionID, `${verb} agreement ${id}`, (items) => change(items, id), `no agreement has id ${id}`))
      }
      throw new Error(USAGE)
    },
  }))
}

async function write(
  session: MemorySession,
  repo: GitMemoryRepo,
  sessionID: string,
  reason: string,
  change: (items: readonly AgreementItem[]) => readonly AgreementItem[] | undefined,
  missing = "nothing to change",
): Promise<string> {
  let unknown = false
  try {
    const result = await commitMemoryWrite({
      repo,
      lock: writerLock(session),
      reason,
      author: { agentId: session.identity, authorName: "Human" },
      writer: "human-command",
      provenance: { sessionId: sessionID, userTurns: 0 },
      successLabel: `/agreements ${reason}`,
      apply: async () => {
        const existing = await readAgreementsWorktree(repo.dir)
        const next = change(agreementItemsOf(existing))
        if (next === undefined) {
          unknown = true
          return { affectedPaths: [] }
        }
        await mkdir(join(repo.dir, "system"), { recursive: true })
        const rendered = renderAgreementsFile(existing, next)
        await writeFile(join(repo.dir, AGREEMENTS_PATH), rendered, "utf8")
        return strippedLegacyUserHeader(existing, rendered)
          ? { affectedPaths: [AGREEMENTS_PATH], strippedPaths: [AGREEMENTS_PATH] }
          : { affectedPaths: [AGREEMENTS_PATH] }
      },
    })
    return `${result.message}\n${renderList(agreementItemsOf(await readAgreementsWorktree(repo.dir)))}`
  } catch (error) {
    if (unknown) throw new Error(missing)
    throw error
  }
}

function writerLock(session: MemorySession): MemoryWriteLock {
  return async (domain, operation) => {
    if (domain !== "memory-write") throw new Error(`unsupported lock domain '${domain}'`)
    const record = await createLockRecord(`/agreements (${session.identity})`)
    return withLock(memoryWriterLockPath(session.paths.locks), record, operation, { waitTimeoutMs: 5_000 })
  }
}

function renderList(items: readonly AgreementItem[]): string {
  if (items.length === 0) return "no agreements yet; /agreements add <text> records one in your words"
  const ordered = sortAgreements(items)
  const flagged = ordered.filter((item) => item.status === "needs-human")
  return [...flagged, ...ordered.filter((item) => item.status !== "needs-human")]
    .map((item) =>
      [
        `${item.id}  [${item.scope}] [${item.by}] broken x${item.n}${item.status === "needs-human" ? "  NEEDS-HUMAN" : ""}`,
        `  ${item.text}`,
        `  since ${item.since ?? "?"}, last ${item.last ?? "never"}`,
      ].join("\n"),
    )
    .join("\n")
}
