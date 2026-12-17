// senpi omo-senpi `components/memory/read-classifier-wiring.ts`(oh-my-openagent 7a8ffcb2d6)의 memory 읽기 분류를 opencode `read` 도구의
// `execute.after` 훅으로 옮겼다. 분류 규칙(바인딩된 모든 identity repo, `.git` 아래 제외, repo 밖을 가리키는 링크 제외)은 원문과 같고,
// `read-path.ts`의 `memoryReadLocation`을 쓴다.
// 바꾼 점(오너 결정 Q4): senpi는 read 카드 머리줄을 `✦ <opener> <repo 기준 경로>`로 바꾼다. opencode 플러그인은 read 행을 바꿀 수 없다.
// 그래서 결과 metadata의 `loaded`에 repo 기준 경로를 더한다. opencode는 그 경로마다 read 행 아래에 `↳ Loaded <경로>` 줄을 그린다(TUI,
// 웹, 데스크톱). 문구는 opencode가 정하므로 opener는 없다. metadata는 모델에 가지 않으므로 모델이 받는 결과는 같다.
// Code Mode 안의 `read`도 같은 훅을 지난다. opencode는 그 metadata를 `execute` 호출의 `toolCalls` 행에 둔다.
import { memoryReadLocation, readPath } from "./read-path.ts"
import type { MemorySessions } from "./sessions.ts"

type ReadEvent = {
  readonly tool: string
  readonly input: unknown
} & ({ readonly status: "completed"; result: { metadata?: Record<string, unknown> } } | { readonly status: "error" })

export function createMemoryReadLoaded(sessions: Pick<MemorySessions, "list">, directory: string) {
  return {
    after(event: ReadEvent): void {
      if (event.tool !== "read" || event.status !== "completed") return
      const input = event.input
      if (input === null || typeof input !== "object" || !("path" in input) || typeof input.path !== "string") return
      const path = readPath(input.path, directory)
      if (path === undefined) return
      const label = memoryLabel(sessions, path)
      if (label === undefined) return
      const metadata = event.result.metadata ?? {}
      const loaded = Array.isArray(metadata.loaded) ? metadata.loaded : []
      if (loaded.includes(label)) return
      event.result.metadata = { ...metadata, loaded: [...loaded, label] }
    },
  }
}

/** omo처럼 지금 바인딩된 모든 identity의 repo를 본다. 처음 맞는 repo의 라벨을 쓴다. */
function memoryLabel(sessions: Pick<MemorySessions, "list">, path: string): string | undefined {
  const repos = new Set(sessions.list().map((session) => session.paths.repo))
  for (const repo of repos) {
    const location = memoryReadLocation(repo, path)
    if (location !== undefined) return location.label
  }
  return undefined
}
