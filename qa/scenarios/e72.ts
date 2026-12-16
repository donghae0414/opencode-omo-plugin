import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, tools, type QaHost } from "../lib/e2e-host.ts"
import { E42_CONFIG } from "./e42.ts"
import { E68_CONFIG, bigFixture, compactAndWait } from "./e68.ts"

export const E72_CONFIG = E68_CONFIG
/** Code Mode(`full_codemode`)와 창 200,000(입구 상한 10,000 토큰)이다. */
export const E73_CONFIG = { ...E42_CONFIG, ...E68_CONFIG }
const RESTORED_HEAD = "[Restored context after compaction - files and skills from before compaction]"
const PROJECTED = /\[tool result projected: kept \d+ of ~\d+ tokens\]/

// E72는 압축 뒤 복원(오너 결정 Q7)을 본다. 압축 전에 읽고 쓴 파일이 다음 입력 하나에 숨은 메시지로 들어가고, 남긴 꼬리에 있는 파일은 빠진다.
export async function e72(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()
  const session = await host.createSession()
  const notes = join(host.env.work, "e72-notes.md")
  await writeFile(notes, "E72 notes\n")
  await host.prompt(session, `Call read exactly once with the absolute path "${notes}". After the result, reply exactly DONE.`)
  const written = join(host.env.work, "e72-written.md")
  // opencode 2.5.1에는 `write` 도구가 없다. 모델은 파일을 `patch`(Add File)나 shell로 만든다(실측). senpi처럼 shell은 기록하지 않으므로 patch를 쓰게 한다.
  await host.prompt(session, `Create the file "${written}" with the single line "E72 written" by calling the patch tool exactly once with an "*** Add File:" patch. Do not use the shell. After the result, reply exactly DONE.`)
  for (const name of ["e72-a.txt", "e72-b.txt", "e72-c.txt"]) {
    const path = await bigFixture(host.env.work, name)
    await host.prompt(session, `Please read the file "${path}" once (no offset or limit) and tell me in one short sentence what its lines look like.`)
  }

  // when: 수동 압축 뒤 두 입력
  await compactAndWait(host, session)
  await host.prompt(session, "Reply with exactly OK and call no tools.")
  const first = (await host.contexts(session, "afterFirstPrompt")).at(-1)!
  await host.prompt(session, "Reply with exactly OK again and call no tools.")
  const second = (await host.contexts(session, "afterSecondPrompt")).at(-1)!

  // then: 첫 입력 바로 뒤에 복원 메시지 하나가 있고, 압축 전에 읽고 쓴 파일이 senpi 모양으로 있다
  const restored = (request: typeof first) => request.messages.filter((message) => message.role === "user" && message.head.startsWith(RESTORED_HEAD))
  const [message] = restored(first)
  host.observations.restored = message ?? null
  check(restored(first).length === 1 && message !== undefined, "the first prompt after compaction did not get one restoration message")
  check(message.tail.includes(`<file label="${notes}">${notes} (read)</file>`) && message.tail.includes(`<file label="${written}">${written} (edit)</file>`),
    "the restoration message does not list the files read and written before compaction")
  check(!message.tail.includes("e72-c.txt"), "a file in the kept tail was restored again")
  // then: 복원은 한 번뿐이다. 다음 요청에는 첫 입력 뒤의 그 메시지만 그대로 있다
  check(restored(second).length === 1, "the restoration was injected again on the next prompt")
}

// E73은 입구 상한(오너 결정 Q8 a)이 Code Mode 안쪽 호출의 결과는 바꾸지 않고, 모델이 받는 바깥 execute 결과는 줄이는지 본다.
export async function e73(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const session = await host.createSession()
  const path = await bigFixture(host.env.work, "e73.txt")
  await host.prompt(session, `Call the execute tool exactly once with a program that calls the read tool with path "${path}" and returns that read call's result unchanged. Do not call any other tool and do not retry. Then reply exactly DONE.`)
  const events = await host.toolEvents(session, "toolEvents")
  const inner = events.find((event) => event.hook === "after" && event.codemode && event.tool === "read") as { contentLength?: number } | undefined
  const outer = tools(await host.transcript(session, "transcript"), "execute")
  host.observations.innerLength = inner?.contentLength ?? null
  check(inner !== undefined && (inner.contentLength ?? 0) > 40_000, "the Code Mode read result was changed by admission")
  check(PROJECTED.test(JSON.stringify(outer)), "the execute result the model sees was not projected at admission")
}
