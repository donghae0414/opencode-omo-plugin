import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { COMMENT_CHECKER_FEEDBACK_HEADER, COMMENT_CHECKER_UNAVAILABLE } from "../../src/comment-checker/hook.ts"
import { COMMENT_CHECKER_ENV_KEY } from "../../src/comment-checker/resolver.ts"
import { E26_CONTENT, createFilePrompt, fileEdits } from "./e26.ts"

const CHECKER_SCOPE = "@code-yeongyu"

/**
 * comment-checker 패키지만 없는 플러그인 사본을 만든다. 소스는 복사한다(심볼릭 링크이면 실제 경로의 node_modules를
 * 찾는다). 다른 의존성은 원본 node_modules를 가리키는 링크이다. `env`는 OpenCode 서버에 줄 환경이다.
 * `bun run qa:e2e`는 이 저장소의 `node_modules/.bin`(comment-checker shim이 있다)을 `PATH`에 넣는다. 그래서
 * `comment-checker`가 있는 디렉터리를 `PATH`에서 뺀다.
 */
export async function pluginWithoutChecker(spec: string) {
  const root = await mkdtemp(join(tmpdir(), "opencode-omo-plugin-nochecker-"))
  await Promise.all(["src", "skills", "package.json"].map((name) => cp(join(spec, name), join(root, name), { recursive: true })))
  await mkdir(join(root, "node_modules"))
  for (const name of await readdir(join(spec, "node_modules"))) {
    if (name !== CHECKER_SCOPE) await symlink(join(spec, "node_modules", name), join(root, "node_modules", name))
  }
  const path = (process.env.PATH ?? "").split(delimiter).filter((dir) => dir && !existsSync(join(dir, "comment-checker")))
  return {
    path: root,
    env: { PATH: path.join(delimiter), [COMMENT_CHECKER_ENV_KEY]: undefined },
    remove: () => rm(root, { recursive: true, force: true }),
  }
}

// 바이너리가 없으면 편집은 그대로 성공하고, 결과에 경고가 없고, 서버 로그에 비활성 로그가 한 번만 있다.
export async function e27(host: QaHost) {
  // given
  const server = host.env.env
  check(!Reflect.get(server, COMMENT_CHECKER_ENV_KEY), `${COMMENT_CHECKER_ENV_KEY} is set, so the binary is not absent`)
  const serverPath: unknown = Reflect.get(server, "PATH")
  check(!String(serverPath ?? "").split(delimiter).some((dir) => dir && existsSync(join(dir, "comment-checker"))),
    "comment-checker is on the server PATH, so the binary is not absent")
  const session = await host.createSession()
  await host.plugin()
  const first = join(host.env.work, "first.ts")
  const second = join(host.env.work, "second.ts")

  // when
  await host.prompt(session, createFilePrompt(first))
  await host.prompt(session, createFilePrompt(second))

  // then
  const edits = fileEdits(await host.transcript(session, "create"))
  host.observations.edits = edits
  check(edits.length === 2, "the model did not make exactly two completed file edits")
  check(edits.every((edit) => !edit.output.includes(COMMENT_CHECKER_FEEDBACK_HEADER)), "an edit result has comment-checker feedback")
  check(await readFile(first, "utf8") === E26_CONTENT && await readFile(second, "utf8") === E26_CONTENT,
    "a write without the checker did not keep the requested content")
  const log = await readFile(host.env.serverLog, "utf8")
  const notices = log.split("\n").filter((line) => line.includes(COMMENT_CHECKER_UNAVAILABLE))
  host.observations.notices = notices
  check(notices.length === 1, `the server log has ${notices.length} comment-checker unavailable lines, not one`)
}
