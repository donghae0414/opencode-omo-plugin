// senpi omo-senpi `components/memory/read-versions.ts`(oh-my-openagent ceec5ecc4b)를 opencode `read` 도구의
// `execute.before`/`execute.after` 훅으로 옮겼다.
// 바꾼 점: opencode `read` 결과의 텍스트에는 줄 번호가 붙어 있어서 파일 내용과 같지 않다. 그래서 senpi가 범위 읽기에 쓰는
// 방법만 쓴다: 읽기 앞뒤의 파일 stamp가 같으면 디스크 바이트의 sha256을, 다르면 "changed during read"를 기록한다.
// Code Mode 안의 `read`도 같은 훅을 지난다.
import { resolve } from "node:path"
import { readFile, stat } from "./core/fs/resilient"
import { memoryContentVersion } from "./core/tools/observed-versions"
import { memoryReadLocation, readPath } from "./read-path.ts"
import type { MemorySession, MemorySessions } from "./sessions.ts"

type ReadObservation = { readonly target: string; readonly canonicalPath: string; readonly stamp: string | undefined }

type ToolEvent = { readonly tool: string; readonly sessionID: string; readonly id: string; readonly input: unknown }

export function createMemoryReadVersionCapture(sessions: MemorySessions, directory: string) {
  const starts = new Map<string, { readonly session: MemorySession; readonly observation: ReadObservation }>()
  return {
    async before(event: ToolEvent): Promise<void> {
      if (event.tool !== "read" || !isRecord(event.input) || typeof event.input.path !== "string") return
      const path = readPath(event.input.path, directory)
      if (!path?.endsWith(".md")) return
      const session = await sessions.get(event.sessionID)
      if (session === undefined) return
      const repo = session.paths.repo
      const location = memoryReadLocation(repo, path)
      if (location === undefined) return
      const target = resolve(repo, location.label)
      starts.set(event.id, { session, observation: { target, canonicalPath: location.canonicalPath, stamp: await fileStamp(target) } })
    },
    async after(event: ToolEvent & { readonly status: "completed" | "error" }): Promise<void> {
      const start = starts.get(event.id)
      starts.delete(event.id)
      if (start === undefined || event.status !== "completed") return
      await recordReadVersion(start.session, start.observation)
    },
  }
}

async function recordReadVersion(
  { observedVersions: versions, observedAliases: aliases }: MemorySession,
  { target, canonicalPath, stamp }: ReadObservation,
): Promise<void> {
  let version = "changed during read"
  if (stamp !== undefined && stamp === (await fileStamp(target))) {
    const bytes = await readFile(target).catch(() => undefined)
    if (bytes !== undefined && stamp === (await fileStamp(target))) version = memoryContentVersion(bytes)
  }
  versions.set(target, version)
  versions.set(canonicalPath, version)
  aliases.delete(canonicalPath)
  if (target !== canonicalPath) aliases.set(target, canonicalPath)
}

async function fileStamp(path: string): Promise<string | undefined> {
  const info = await stat(path, { bigint: true }).catch(() => undefined)
  return info?.isFile() ? `${info.dev}:${info.ino}:${info.ctimeNs}:${info.size}` : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
