import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { mkdir, readdir, readFile, rm, stat, writeFile, copyFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, isRecord, type QaHost } from "../lib/e2e-host.ts"
import { memoryCommand } from "./e37.ts"

// E65와 E66은 `/palace`(omo 원본 palace/command-runtime.ts)를 실제 서버에서 확인한다(오너 결정 Q5).
// - E65: 서버 환경에 원격 표시(TMUX, SSH_*)가 없다. 서버는 opener(`xdg-open`)를 실행한다. 서버 PATH의 대역 `xdg-open`이 받은 인자를
//   파일에 쓰고 0으로 끝난다(이 머신의 실제 브라우저를 열지 않음). 경로 알림은 없다.
// - E66: 서버 환경에 TMUX가 있다. opener를 실행하지 않고 경로를 info 알림(TUI toast)으로 보인다.
// 두 경우 모두 HTML은 `<identity>/runtime/viewers/palace-<시각>.html`(파일 0600, 디렉터리 0700)이고, 서버 로그에 경로 한 줄이 있다
// (opencode 서버 플러그인은 TUI 연결 여부를 알 수 없어서 늘 남긴다). 생성된 HTML은 탭 화면 확인을 위해 증거 디렉터리에 복사한다.
const LOCAL = { TMUX: "", SSH_CONNECTION: "", SSH_TTY: "", SSH_CLIENT: "" }

/** 서버 환경이다. 대역 `xdg-open`이 있는 디렉터리를 PATH 앞에 두고, 대역이 인자를 쓸 파일을 `QA_PALACE_OPENED`로 준다. */
export function palaceServerEnv(remote: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "e65-opener-"))
  const opened = join(dir, "opened.txt")
  writeFileSync(join(dir, "xdg-open"), `#!/bin/sh\nprintf '%s\\n' "$@" >> "$QA_PALACE_OPENED"\n`, { mode: 0o755 })
  return { ...LOCAL, ...(remote ? { TMUX: "/tmp/qa-tmux,1,0" } : {}), PATH: `${dir}:${process.env.PATH ?? ""}`, QA_PALACE_OPENED: opened }
}

function openedFile(host: QaHost): string {
  const path: unknown = Reflect.get(host.env.env, "QA_PALACE_OPENED")
  check(typeof path === "string", "the QA server has no opener record path")
  return path
}

const EVIDENCE = join(".omo/evidence/palace")

async function seed(host: QaHost) {
  const { id, paths } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  await mkdir(join(paths.repo, "system"), { recursive: true })
  await mkdir(join(paths.repo, "notes"), { recursive: true })
  await writeFile(join(paths.repo, "system", "persona.md"), "---\ndescription: who the agent is\n---\n\nE65 palace persona\n")
  await writeFile(join(paths.repo, "notes", "deploy.md"), "---\ndescription: deploy notes\n---\n\nE65 palace external note\n")
  const git = (...args: string[]) => execFileSync("git", args, { cwd: paths.repo })
  git("init", "-q")
  git("add", "-A")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "feat(reflection): seed palace notes")
  return { id, paths }
}

async function viewer(viewers: string) {
  const names = (await readdir(viewers)).filter((name) => /^palace-.*\.html$/.test(name))
  check(names.length === 1, `expected one palace viewer, found ${names.length}`)
  const path = join(viewers, names[0]!)
  const [file, dir] = await Promise.all([stat(path), stat(viewers)])
  check((file.mode & 0o777) === 0o600 && (dir.mode & 0o777) === 0o700, "the viewer file or directory mode is not owner-only")
  const html = await readFile(path, "utf8")
  check(html.includes("E65 palace persona") && html.includes("deploy notes"), "the viewer does not hold the committed notes")
  return path
}

async function logged(host: QaHost, path: string) {
  const lines = (await readFile(host.env.serverLog, "utf8")).split("\n").filter((line) => line.includes(`/palace: ${path}`))
  host.observations.palaceLogLines = lines
  check(lines.length === 1, `the server log has ${lines.length} /palace path lines, not one`)
}

export async function e65(host: QaHost) {
  const OPENED = openedFile(host)
  try {
    // given: 바인딩될 identity의 커밋된 노트
    const { paths } = await seed(host)
    await host.plugin()
    const session = await host.createSession()
    const feed = await host.events()
    const after = feed.events.length

    // when
    await host.command(session, "", "palace")

    // then: HTML, 서버 opener 호출, 서버 로그 한 줄, 알림 없음
    const path = await viewer(paths.viewers)
    const opened = (await readFile(OPENED, "utf8")).trim().split("\n")
    host.observations.opened = opened
    check(opened.length === 1 && opened[0] === path, "the server opener did not receive the viewer path once")
    await logged(host, path)
    check(!feed.events.slice(after).some((event) => event.type === "rpc.opencode-omo-plugin.notice" && sessionEvent(session.sessionID)(event)),
      "a local /palace that opened the viewer also sent a notice")
    await mkdir(EVIDENCE, { recursive: true })
    await copyFile(path, join(EVIDENCE, "e65-palace.html"))
  } finally {
    await rm(dirname(OPENED), { recursive: true, force: true })
  }
}

export async function e66(host: QaHost) {
  const OPENED = openedFile(host)
  try {
    // given: 서버 환경에 TMUX가 있다
    const { paths } = await seed(host)
    await host.plugin()
    const session = await host.createSession()
    const feed = await host.events()
    const after = feed.events.length

    // when
    const outcome = await memoryCommand(host, session, "palace", "", "palaceRemote")

    // then: HTML, 경로 info 알림, opener 호출 없음, 서버 로그 한 줄
    check(outcome.error === undefined, `/palace failed: ${outcome.error}`)
    const path = await viewer(paths.viewers)
    const notice = feed.events.slice(after).find((event) => event.type === "rpc.opencode-omo-plugin.notice" && sessionEvent(session.sessionID)(event))
    const data: unknown = notice?.data
    host.observations.palaceNotice = data ?? null
    check(isRecord(data) && data.title === "/palace" && data.variant === "info" && data.message === path,
      "the remote /palace did not show the viewer path as an info notice")
    check(await readFile(OPENED, "utf8").then(() => false, () => true), "the remote /palace ran the opener")
    await logged(host, path)
  } finally {
    await rm(dirname(OPENED), { recursive: true, force: true })
  }
}
