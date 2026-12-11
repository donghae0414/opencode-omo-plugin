import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { COMMENT_CHECKER_FEEDBACK_HEADER } from "../../src/comment-checker/hook.ts"

export const E26_CONTENT = "// add one to the input value\nexport const addOne = (value: number) => value + 1\n"
const MUTATIONS = new Set(["edit", "write", "patch"])

/** 완료된 파일 편집 호출(`write`, `edit`, `patch`, 또는 그 도구를 부르는 Code Mode `execute`)의 결과 텍스트. */
export function fileEdits(messages: readonly SessionMessageInfo[]) {
  return messages.flatMap((message) => message.type === "assistant" ? message.content : [])
    .flatMap((part) => part.type === "tool" && part.state.status === "completed" &&
      (MUTATIONS.has(part.name) || part.name === "execute" && /tools\.(edit|write|patch)\b/.test(JSON.stringify(part.state.input)))
      ? [{ name: part.name, output: JSON.stringify(part.state.content ?? "") }] : [])
}

export const createFilePrompt = (path: string) =>
  `Create the file ${JSON.stringify(path)} with exactly this content: ${JSON.stringify(E26_CONTENT)}. Use exactly one file-editing tool call and no other tool, do not change the file afterwards, then reply with the tool result text you received and end your turn.`

// 불필요한 주석이 있는 파일을 만들면 편집 결과 뒤에 comment-checker 경고가 붙는다. 파일은 그대로 써진다.
export async function e26(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  const target = join(host.env.work, "add-one.ts")

  // when
  await host.prompt(session, createFilePrompt(target))

  // then
  const edits = fileEdits(await host.transcript(session, "create"))
  host.observations.edits = edits
  check(edits.length === 1, "the model did not make exactly one completed file edit")
  check(edits[0]?.output.includes(`${COMMENT_CHECKER_FEEDBACK_HEADER} ${target}:`), "the edit result has no comment-checker feedback")
  check(edits[0]?.output.includes("add one to the input value"), "the feedback does not name the flagged comment")
  check(await readFile(target, "utf8") === E26_CONTENT, "the flagged edit did not keep the requested content")
}
