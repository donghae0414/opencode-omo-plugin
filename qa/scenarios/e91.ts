import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

// 같은 이름의 사용자 명령이 있을 때 `/ulw-plan`을 실제 서버에서 본다. omo는 같은 이름의 호스트 명령이 있으면 번들 스킬 명령으로
// 바꾸지 않는다(`skill-commands/bare-skill-command.ts`의 `shadowed`). opencode는 설정 명령 플러그인을 외부 플러그인 뒤에
// 적용하므로(`core/src/plugin/internal.ts`의 `post`) 같은 이름의 사용자 명령이 나중에 들어가서 이긴다. 시작 뒤에 더한 파일도 같다.
const USER_DESCRIPTION = "E91 user ulw-plan command"
const USER_TEMPLATE = "E91 USER TEMPLATE. Reply with the single word OK and call no tools."
const LATE_DESCRIPTION = "E91 user ulw-execute command added after start"

function commandFile(description: string, template: string) {
  return `---\ndescription: ${description}\n---\n${template}\n\n$ARGUMENTS\n`
}

async function description(host: QaHost, directory: string, name: string) {
  const { data } = await host.client.command.list({ location: { directory } }, host.options)
  return data.find((command) => command.name === name)?.description
}

export async function e91(host: QaHost) {
  // given: 플러그인이 시작하기 전에 프로젝트에 사용자 명령 파일 `.opencode/command/ulw-plan.md`가 있다
  const project = join(host.env.root, "projects", "e91")
  const commands = join(project, ".opencode", "command")
  await mkdir(commands, { recursive: true })
  await writeFile(join(commands, "ulw-plan.md"), commandFile(USER_DESCRIPTION, USER_TEMPLATE))
  const session = await host.createSession(project)
  await host.plugin(project)
  const feed = await host.events()

  // then: 명령 목록의 `/ulw-plan`은 사용자 명령이다
  const listed = await description(host, project, "ulw-plan")
  host.observations.listedUlwPlan = listed
  check(listed === USER_DESCRIPTION, `the listed /ulw-plan is not the user command: ${listed}`)

  // when: 사용자가 /ulw-plan 명령을 친다
  await host.command(session, "e91 arguments", "ulw-plan")
  await host.idle(session)

  // then: 사용자 메시지는 사용자 템플릿이고 ulw-plan 스킬이 붙지 않는다
  const messages = await host.transcript(session, "userCommand")
  const user = messages.find((message) => message.type === "user")
  check(user !== undefined && user.type === "user", "the /ulw-plan command left no user message")
  const skills = isRecord(user) && Array.isArray(user.skills) ? user.skills.map((skill: unknown) => (isRecord(skill) ? skill.id : undefined)) : []
  host.observations.commandUser = { text: user.text, skills }
  check(user.text.startsWith(USER_TEMPLATE), `the /ulw-plan user message is not the user template: ${user.text.slice(0, 200)}`)
  check(user.text.includes("e91 arguments"), "the user template did not get the command arguments")
  check(!skills.includes("ulw-plan"), `the user command run has the ulw-plan skill attached: ${JSON.stringify(skills)}`)

  // when: 플러그인이 시작한 뒤에 `/ulw-execute` 사용자 명령 파일을 더한다
  const cursor = feed.events.length
  await writeFile(join(commands, "ulw-execute.md"), commandFile(LATE_DESCRIPTION, "E91 LATE TEMPLATE."))
  await feed.wait("command.updated", { after: cursor, match: (event) => event.location?.directory === project })

  // then: 다시 로드한 뒤에도 사용자 명령이 이긴다
  const late = await description(host, project, "ulw-execute")
  host.observations.lateUlwExecute = late
  check(late === LATE_DESCRIPTION, `the listed /ulw-execute is not the user command added after start: ${late}`)
}
