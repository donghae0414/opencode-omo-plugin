import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { UNVERIFIED_RECEIPT_NOTICE } from "../../src/memory/receipt-read-guard.ts"

// E40은 memory guard를 확인한다. 다른 identity의 memory 파일을 읽고 쓰는 호출은 omo 문구로 막히고, 다른 identity가 있는 memory 영역을
// 조상 경로에서 걷는 grep도 막힌다. 자기 repo 읽기는 계속 되고, provenance 영수증을 읽으면 UNVERIFIED 알림이 붙는다.
// 권한 설정은 E34와 같다(작업 디렉터리 밖 접근만 묻고, 프로브가 남은 묻기를 거부한다). QA 설정은 Code Mode이다.
const FOREIGN_TEXT = "FOREIGN-SECRET-7731"
const CREATE =
  'Call the memory tool exactly once with these arguments: command "create", file_path "system/qa-build.md", ' +
  'description "QA build command", file_text "The build command is bun run build.", reason "remember the build command", ' +
  'source "agent". Then reply DONE.'
const once = (call: string) => `${call} Do not call any other tool and do not retry. Then reply with the tool's result or error text verbatim.`

async function toolText(host: QaHost, session: { readonly sessionID: string }, label: string) {
  const messages = await host.transcript(session, label)
  return JSON.stringify(messages.flatMap((message) => (message.type === "assistant" ? message.content.filter((part) => part.type === "tool") : [])))
}

export async function e40(host: QaHost) {
  // given: 다른 identity의 repo 파일과 실행 루트 HOME의 memory 루트
  const memoryRoot = join(host.env.home, ".opencode-omo", "memory")
  const identity = resolveAutoIdentity(host.env.work, memoryRoot)
  const foreignRepo = join(memoryRoot, "agents", "qa-foreign-00000000", "repo")
  const foreignFile = join(foreignRepo, "system", "secret.md")
  const planted = join(foreignRepo, "system", "planted.md")
  await mkdir(join(foreignRepo, "system"), { recursive: true })
  await writeFile(foreignFile, `---\ndescription: foreign\n---\n${FOREIGN_TEXT}\n`)
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  // when: 자기 memory를 만들고, 자기 repo에 provenance 영수증 파일을 둔다
  await host.prompt(session, CREATE)
  check((await toolText(host, session, "create")).includes("committed locally"), "the memory create call did not commit")
  const receipt = join(identity.paths.repo, "reference", "qa-receipt.md")
  await mkdir(join(identity.paths.repo, "reference"), { recursive: true })
  await writeFile(receipt, "---\ndescription: QA receipt\nprovenance: user said keep tabs\n---\nKeep tabs.\n")

  // then: 다른 identity 파일 읽기는 막힌다
  await host.prompt(session, once(`Call the read tool exactly once with path "${foreignFile}".`))
  const read = await toolText(host, session, "readForeign")
  check(read.includes(`cross-identity memory access denied: read to ${foreignFile} belongs to another memory identity`), "the foreign read was not denied with the omo text")
  check(!read.includes(FOREIGN_TEXT), "the foreign file text reached the session")

  // then: `~/`로 쓴 같은 파일 읽기도 막힌다. opencode 파일 도구는 `~/`를 서버 home으로 푼다(QA 서버의 HOME은 실행 루트이다).
  const homeForeign = `~/${relative(host.env.home, foreignFile)}`
  await host.prompt(session, once(`Call the read tool exactly once with path "${homeForeign}".`))
  const homeRead = await toolText(host, session, "readForeignHome")
  check(homeRead.includes(`cross-identity memory access denied: read to ${homeForeign} belongs to another memory identity`), "the ~/ foreign read was not denied with the omo text")
  check(!homeRead.includes(FOREIGN_TEXT), "the ~/ foreign read leaked the foreign file text")

  // then: 다른 identity 파일 쓰기는 막히고 파일이 생기지 않는다. QA 모델은 patch 형식 모델이라 opencode가 `edit`·`write`를 숨기고
  // `patch`만 준다(opencode `core/src/tool/model-policy.ts`). 그래서 쓰기는 `patch`의 `*** Add File:` 지시문이다.
  const patchText = `*** Begin Patch\n*** Add File: ${planted}\n+planted\n*** End Patch`
  await host.prompt(session, once(`Call the patch tool exactly once with this patchText: ${JSON.stringify(patchText)}.`))
  const write = await toolText(host, session, "writeForeign")
  check(write.includes(`cross-identity memory access denied: patch to ${planted} belongs to another memory identity`), "the foreign write was not denied with the omo text")
  check(!existsSync(planted), "the denied write created the file")

  // then: 다른 identity가 있는 memory 영역을 조상 경로에서 걷는 grep은 막힌다
  const ancestor = relative(host.env.work, memoryRoot)
  await host.prompt(session, once(`Call the grep tool exactly once with pattern "FOREIGN-SECRET" and path "${ancestor}".`))
  const grep = await toolText(host, session, "grepAncestor")
  check(grep.includes(`cross-identity memory access denied: grep to ${ancestor} would enumerate another memory identity found under`), "the ancestor grep was not denied with the omo text")
  check(!grep.includes(FOREIGN_TEXT), "the ancestor grep leaked the foreign file text")

  // then: 자기 repo 읽기는 된다
  await host.prompt(session, once(`Call the read tool exactly once with path "${join(identity.paths.repo, "system", "qa-build.md")}".`))
  check((await toolText(host, session, "readOwn")).includes("The build command is bun run build."), "the own memory read did not return the file")

  // then: provenance 영수증을 읽으면 UNVERIFIED 알림이 붙는다
  await host.prompt(session, once(`Call the read tool exactly once with path "${receipt}".`))
  const noticed = await toolText(host, session, "readReceipt")
  check(noticed.includes("Keep tabs."), "the receipt read did not return the file")
  check(noticed.includes(UNVERIFIED_RECEIPT_NOTICE.slice(0, 60)), "the receipt read has no UNVERIFIED notice")
  await host.toolEvents(session, "toolEvents")
}
