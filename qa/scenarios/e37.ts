import { spawnSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"

// E37은 모델 turn이 필요 없는 memory 명령을 실제 서버에서 확인한다. repo가 없는 identity에서 시작한다.
// /memory, /memory adopt, /memfs init|status|backup|restore|reset|diff|tokens|sync, /memory-repository set|status|push|unset
// (실행 루트 안의 로컬 bare repo), /facts, /doctor, /doctor --json, /memory doctor.
// 결과는 TUI 알림(`rpc.opencode-omo-plugin.notice`)으로, senpi가 error 수준으로 알리는 결과는 명령 오류로 온다(#19 /agreements와 같음).

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  check(result.status === 0, `git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

/** 명령 하나를 보내고, 그 세션의 그 명령 알림(본문과 수준) 또는 명령 오류 텍스트를 돌려준다. */
type CommandOutcome = { readonly message?: string; readonly variant?: string; readonly error?: string }

export async function memoryCommand(
  host: QaHost, session: Session, name: string, text: string, label: string, title = `/${name}`,
): Promise<CommandOutcome> {
  const feed = await host.events()
  const after = feed.events.length
  const outcome = await host.command(session, text, name).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
  )
  if ("error" in outcome) {
    host.observations[label] = outcome
    return { error: outcome.error }
  }
  const notice = await feed.wait("rpc.opencode-omo-plugin.notice", {
    after,
    match: (event) => sessionEvent(session.sessionID)(event) && (event.data as { readonly title?: unknown }).title === title,
  })
  const data = notice.data as { readonly message?: unknown; readonly variant?: unknown }
  const result = { message: String(data.message), variant: String(data.variant) }
  host.observations[label] = result
  return result
}

export async function e37(host: QaHost) {
  // given: repo가 없는 identity와 실행 루트 안의 bare mirror
  const identity = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const repo = identity.paths.repo
  const bare = join(host.env.root, "mirror.git")
  git(host.env.root, "init", "--bare", "--quiet", "--initial-branch=main", bare)
  const session = await host.createSession()
  await host.plugin()
  const run = (name: string, text: string, label: string, title?: string) => memoryCommand(host, session, name, text, label, title)

  // when / then: repo가 없으면 /memory는 /memfs init과 /memory-init을 안내한다
  const before = await run("memory", "", "memoryBeforeInit")
  check(before.error === `no memory repository for ${identity.id} at ${repo}; run /memfs init or /memory-init to create one`, "/memory did not refuse a missing repository")

  // /memfs init은 senpi seed로 repo를 만든다
  const init = await run("memfs", "init", "memfsInit")
  check(new RegExp(`^initialized memory repository at ${repo} \\(HEAD [0-9a-f]{8}\\)$`).test(init.message ?? ""), "/memfs init did not initialize the repository")
  const status = await run("memfs", "status", "memfsStatus")
  check(status.variant === "info" && status.message?.includes("Working tree: clean") && status.message.includes("Mirror: not configured"), "/memfs status is not a clean repository without a mirror")

  // 다른 writer가 남긴 편집은 /memory adopt가 external 커밋으로 받고, /memory가 그 파일을 보인다
  mkdirSync(join(repo, "reference"), { recursive: true })
  writeFileSync(join(repo, "reference", "qa-outside.md"), "---\ndescription: QA outside note\n---\nWritten outside the memory tool.\n")
  const adopted = await run("memory", "adopt", "memoryAdopt")
  check(/^adopted the external edit as [0-9a-f]{8}:\n- reference\/qa-outside\.md$/.test(adopted.message ?? ""), "/memory adopt did not commit the outside edit")
  check(git(repo, "log", "-1", "--format=%B").includes("Omo-Writer: external"), "the adopted commit lacks the external writer trailer")
  const view = await run("memory", "", "memoryView")
  check(view.message?.startsWith(`# Memory: ${identity.id}\nHEAD: `) === true && view.message.includes("## External memory (committed)\n- reference/qa-outside.md"), "/memory does not show the adopted file")

  // backup, 이름 없는 restore(목록), 이름 있는 restore, --force 없는 reset 거부, reset --force
  const backup = await run("memfs", "backup", "memfsBackup")
  const backupPath = /^backup written to (.+)$/.exec(backup.message ?? "")?.[1]
  check(backupPath !== undefined, "/memfs backup did not write a backup")
  const backupName = backupPath.slice(identity.paths.root.length + 1)
  const unnamed = await run("memfs", "restore", "memfsRestoreUnnamed")
  check(unnamed.error === `specify a backup name: /memfs restore <name>; available: ${backupName}`, "/memfs restore without a name did not list the backups")
  git(repo, "rm", "-q", "reference/qa-outside.md")
  const restored = await run("memfs", `restore ${backupName}`, "memfsRestore")
  check(restored.message?.startsWith(`restored ${backupName} into ${repo}; safety backup at `) === true, "/memfs restore did not restore the named backup")
  check(git(repo, "ls-files").includes("reference/qa-outside.md"), "the restored repository lacks the backed-up file")
  const unforced = await run("memfs", "reset", "memfsResetUnforced")
  check(unforced.error === "reset requires --force in a noninteractive session (no confirmation UI available): /memfs reset --force", "/memfs reset ran without --force")
  const reset = await run("memfs", "reset --force", "memfsReset")
  check(/^reset complete; backup at .+; new HEAD [0-9a-f]{8}$/.test(reset.message ?? ""), "/memfs reset --force did not reset the repository")
  check(!git(repo, "ls-files").includes("reference/qa-outside.md"), "the reset repository still has the old file")

  // 더러운 작업 트리에서 status와 diff는 warning이고 tokens는 system 파일을 센다. senpi처럼 reset 뒤의 repo는 seed가 없는 빈 repo이다
  mkdirSync(join(repo, "system"), { recursive: true })
  writeFileSync(join(repo, "system", "persona.md"), "---\ndescription: QA persona\n---\nQA persona body.\n")
  const dirty = await run("memfs", "status", "memfsStatusDirty")
  check(dirty.variant === "warning" && dirty.message?.includes("Working tree: dirty - 1 entry"), "/memfs status did not warn about the dirty tree")
  // git diff는 추적하는 파일의 변경만 보인다. 새 파일을 index에 올리면(intent-to-add) diff에 나온다
  git(repo, "add", "-N", "system/persona.md")
  const diff = await run("memfs", "diff", "memfsDiff")
  check(diff.variant === "warning" && diff.message?.includes("+QA persona body."), "/memfs diff did not show the change")
  const tokens = await run("memfs", "tokens", "memfsTokens")
  check(tokens.message?.startsWith(`# System prompt token estimate (bytes/4): ${identity.id}\nTotal: ~`) === true && tokens.message.includes("system/persona.md"), "/memfs tokens did not count system/persona.md")
  git(repo, "rm", "-q", "--cached", "system/persona.md")
  rmSync(join(repo, "system", "persona.md"))

  // mirror: set은 첫 push를 하고, 새 커밋은 push할 때까지 ahead이고, /memfs sync와 /memory-repository push가 올리고, unset 뒤에는 없다
  const noMirror = await run("memory-repository", "status", "repositoryStatusBefore")
  check(noMirror.message === "no memory repository configured; set one with /memory-repository set <url>", "/memory-repository status did not report a missing mirror")
  const set = await run("memory-repository", `set file://${bare}`, "repositorySet")
  check(set.message === `memory repository set to file://${bare}; initial push succeeded`, "/memory-repository set did not push to the bare mirror")
  mkdirSync(join(repo, "reference"), { recursive: true })
  writeFileSync(join(repo, "reference", "qa-later.md"), "---\ndescription: QA later note\n---\nCommitted after the mirror was set.\n")
  git(repo, "add", "reference/qa-later.md")
  git(repo, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "qa later note")
  const ahead = await run("memory-repository", "status", "repositoryStatusAhead")
  check(ahead.message?.includes("Commits ahead of mirror: 1") === true, "a commit after set did not count as ahead (no post-commit push)")
  const synced = await run("memfs", "sync", "memfsSync")
  check(synced.message === `pushed main to file://${bare}`, "/memfs sync did not push")
  check(git(bare, "rev-parse", "main") === git(repo, "rev-parse", "HEAD"), "the bare mirror does not have the repository HEAD")
  const pushed = await run("memory-repository", "push", "repositoryPush")
  check(pushed.message === `pushed main to file://${bare}`, "/memory-repository push did not push")
  const unset = await run("memory-repository", "unset", "repositoryUnset")
  check(unset.message === "memory repository unset; commits stay local from now on", "/memory-repository unset did not unset the mirror")
  const syncWithout = await run("memfs", "sync", "memfsSyncWithoutMirror")
  check(syncWithout.error === "no memory repository mirror configured; set one with /memory-repository set <url>", "/memfs sync did not refuse without a mirror")

  // /facts와 /doctor
  const facts = await run("facts", "", "facts")
  check(facts.message === `# Facts pipeline: ${identity.id}\n\nqueued: 0 pending\nno failing batches`, "/facts did not show an empty pipeline")
  const doctor = await run("doctor", "", "doctor")
  const names = (doctor.message ?? "").split("\n").map((line) => /^\[(ok|warn|fail)\] ([\w:-]+):/.exec(line)?.[2]).filter(Boolean)
  host.observations.doctorChecks = names
  check(JSON.stringify(names) === JSON.stringify(["repository", "repository-integrity", "frontmatter", "persona", "soul-seed", "locks", "tokens", "projection", "audit"]),
    "/doctor did not run exactly the checks of the features this plugin has")
  const json = await run("doctor", "--json", "doctorJson")
  const report = JSON.parse(json.message ?? "{}") as Record<string, unknown>
  check(JSON.stringify(Object.keys(report)) === JSON.stringify(["identity", "level", "checks", "audit", "skills", "receipts", "quarantinedRuns", "runtimeSize"]), "/doctor --json keys differ from senpi")
  const viaMemory = await run("memory", "doctor", "memoryDoctor")
  check(viaMemory.message?.startsWith(`# Memory doctor: ${identity.id}`) === true, "/memory doctor did not run the doctor")
}
