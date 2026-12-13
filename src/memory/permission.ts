// 세션에 바인딩된 자기 memory repo를 `read` 도구로 읽을 때만 opencode 권한을 허용한다. senpi에는 opencode 같은 권한 묻기가
// 없어서 자기 repo 읽기가 막히지 않는다. 이 훅은 그 동작에 맞춘다. 쓰기, 다른 identity, 다른 도구는 opencode 규칙 그대로이다.
//
// opencode는 작업 디렉터리 밖 파일을 읽을 때 `external_directory`(자원 `<디렉터리>/*`)와 `read`(자원은 입력 경로 그대로)를
// 차례로 평가한다. 평가의 `source.id`는 직접 호출이면 `read` 호출 id이고, Code Mode 안이면 `execute` 호출 id이다. 그래서
// `execute.before`/`execute.after`로 진행 중인 호출을 추적한다. Code Mode `execute` 안에서는 그 세션에서 진행 중인 하위 호출이
// 모두 `read`일 때만 읽기로 본다.
import { isAbsolute, relative, sep } from "node:path"
import { memoryReadLocation, readPath } from "./read-path.ts"
import type { MemorySessions } from "./sessions.ts"

type Evaluation = {
  readonly sessionID: string
  readonly action: string
  readonly resources: ReadonlyArray<string>
  readonly source?: unknown
  effect: string
}
type ToolEvent = { readonly tool: string; readonly sessionID: string; readonly id: string; readonly codemode: boolean }

export function createOwnRepoReadPermission(sessions: MemorySessions, directory: string) {
  const calls = new Map<string, { readonly tool: string; readonly sessionID: string; readonly codemode: boolean }>()

  const isReadCall = (sessionID: string, source: unknown): boolean => {
    const id = isRecord(source) && typeof source.id === "string" ? source.id : undefined
    const call = id === undefined ? undefined : calls.get(id)
    if (call === undefined) return false
    if (call.tool === "read") return true
    if (call.tool !== "execute") return false
    const nested = [...calls.values()].filter((entry) => entry.codemode && entry.sessionID === sessionID)
    return nested.length > 0 && nested.every((entry) => entry.tool === "read")
  }

  return {
    before(event: ToolEvent): void {
      calls.set(event.id, { tool: event.tool, sessionID: event.sessionID, codemode: event.codemode })
    },
    after(event: Pick<ToolEvent, "id">): void {
      calls.delete(event.id)
    },
    async evaluate(event: Evaluation): Promise<void> {
      // 사용자가 설정한 deny는 그대로 둔다. 묻기(ask)만 허용으로 바꾼다.
      if (event.effect !== "ask" || event.resources.length === 0) return
      if (event.action !== "external_directory" && event.action !== "read") return
      if (!isReadCall(event.sessionID, event.source)) return
      const session = sessions.peek(event.sessionID)
      if (session === undefined) return
      const repo = session.paths.repo
      const inside =
        event.action === "external_directory"
          ? event.resources.every((resource) => isRepoDirectoryPattern(repo, resource))
          : event.resources.every((resource) => {
              const path = readPath(resource, directory)
              return path !== undefined && memoryReadLocation(repo, path) !== undefined
            })
      if (inside) event.effect = "allow"
    },
  }
}

/** `external_directory`의 자원은 `<디렉터리>/*`이다. 그 디렉터리가 repo 자신이거나 repo 안이어야 한다(`.git` 제외). */
function isRepoDirectoryPattern(repo: string, resource: string): boolean {
  if (!resource.endsWith("/*") && !resource.endsWith(`${sep}*`)) return false
  const dir = resource.slice(0, -2)
  const rel = relative(repo, dir)
  if (rel === "") return true
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
  return memoryReadLocation(repo, dir) !== undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
