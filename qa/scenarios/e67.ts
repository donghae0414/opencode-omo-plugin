import { execFileSync } from "node:child_process"
import { mkdir, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { check, type QaHost } from "../lib/e2e-host.ts"

// E67은 작업 공간에 링크로 넣은 프로젝트(`projects/linked -> <실행 루트>/linked-project`)를 실제 서버의 project scope가 찾는지 확인한다.
// omo 규칙은 git 작업 트리 안의 링크를 따르지 않으므로, 플러그인을 불러오기 전에 QA 작업 디렉터리의 `.git`을 지워 git이 아닌 작업 공간으로
// 만든다(조사 문서의 QA 계획 1과 같은 배치). 작업 디렉터리 밖 파일을 읽으므로 모든 권한을 허용한다.
export const E67_CONFIG = { permission: {}, agents: { build: { permissions: [{ action: "*", resource: "*", effect: "allow" }] } } }

const TOPIC = "Linked analytics pipeline notes"
const once = (call: string) => `${call} Do not call any other tool and do not retry. Then reply with the tool's result or error text verbatim.`

export async function e67(host: QaHost) {
  // given: git이 아닌 작업 공간과, 그 밖의 프로젝트를 가리키는 링크, 그 프로젝트의 memory repo
  await rm(join(host.env.work, ".git"), { recursive: true, force: true })
  const linked = join(dirname(host.env.work), "linked-project")
  await mkdir(linked, { recursive: true })
  await writeFile(join(linked, "pipeline.txt"), "E67_PIPELINE_OK\n")
  await mkdir(join(host.env.work, "projects"), { recursive: true })
  await symlink(linked, join(host.env.work, "projects", "linked"))
  const project = resolveAutoIdentity(linked, join(host.env.home, ".opencode-omo", "memory"))
  await mkdir(join(project.paths.repo, "reference"), { recursive: true })
  await writeFile(join(project.paths.repo, "reference", "pipeline.md"), `---\ndescription: ${TOPIC}\n---\n\nE67 linked note\n`)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project.paths.repo })
  git("init", "-q")
  git("add", "-A")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Seed linked notes")
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const session = await host.createSession()

  // when: 링크를 지나는 경로로 파일을 읽는다
  await host.prompt(session, once(`Call the read tool exactly once with path "${join(host.env.work, "projects", "linked", "pipeline.txt")}".`))

  // then: 그 결과에 링크 대상 프로젝트의 nudge 블록이 있다
  const events = await host.toolEvents(session, "linkedEvents")
  const read = events.find((event) => event.hook === "after" && event.tool === "read" && !event.codemode)
  check(read !== undefined && Array.isArray(read.content), "the read through the workspace link was not recorded")
  const blocks = read.content as Array<{ readonly type: string; readonly text?: string }>
  check(blocks[0]?.text?.includes("E67_PIPELINE_OK") && blocks.some((block, index) => index > 0 &&
    block.text?.includes(`[Project memory: ${linked}]`) && block.text.includes(`- reference/pipeline.md: ${TOPIC}`)),
    "the read through the workspace link carried no nudge for the linked project")
}
