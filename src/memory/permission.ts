// 세션에 바인딩된 자기 memory repo를 `read` 도구로 읽을 때만 opencode 권한을 허용한다. senpi에는 opencode 같은 권한 묻기가
// 없어서 자기 repo 읽기가 막히지 않는다. 이 훅은 그 동작에 맞춘다. 쓰기, 다른 identity, 다른 도구는 opencode 규칙 그대로이다.
//
// opencode는 작업 디렉터리 밖 파일을 읽을 때 `external_directory`(자원 `<디렉터리>/*`)와 `read`(자원은 입력 경로 그대로)를
// 차례로 평가한다. 평가의 `source.id`는 직접 호출이면 `read` 호출 id이고, Code Mode 안이면 `execute` 호출 id이다. 그래서
// `execute.before`/`execute.after`로 진행 중인 호출을 추적한다. 호출의 세션이 평가의 세션과 같아야 한다. Code Mode `execute`는
// 같은 세션·같은 메시지에서 진행 중인 `execute`가 그것 하나이고, 그 메시지의 하위 호출(opencode는 하위 호출에 `execute`의 문맥을
// 그대로 준다)이 모두 `read`일 때만 읽기로 본다. 출처가 분명하지 않으면 opencode 규칙(ask)을 그대로 둔다.
//
// 경로 판단은 senpi omo-senpi `components/memory/project-memory-grants.ts`(oh-my-openagent ceec5ecc4b)의 규칙을 따른다.
// oh-my-openagent 4cda6c98f2까지의 수정(6bf0887a19, e04fd565f8, a683abc783)의 경로 해석기를 쓴다.
// - repo 루트의 정규 경로(realpath)를 처음 확인한 평가에서 고정한다(바인딩할 때는 repo가 아직 없을 수 있다). 그 뒤 루트가 다른
//   곳으로 풀리면 허용하지 않는다.
// - 대상의 정규 경로가 고정한 루트 안이어야 한다. 경로를 풀 수 없으면 문자열 기준으로 허용하지 않는다.
// - 첫 구성 요소가 `.git`이면 허용하지 않는다. senpi처럼 모든 플랫폼에서 소문자로 바꾸어 비교한다. 대소문자를 구분하지 않는
//   볼륨(win32, macOS 기본 APFS, Linux casefold)에서는 `.GIT`도 실제 git 메타데이터이다. 루트 비교는 win32에서만 소문자로 한다.
// `read`로 repo 안의 디렉터리를 읽으면(디렉터리 목록) 같은 규칙으로 허용한다. senpi는 자기 repo 읽기를 묻지 않기 때문이다.
//
// project-memory-grants(omo 원본 12aa4f6e90 `project-memory-grants.ts`)로 grant된 프로젝트 노트의 `read`도 같은 출처 규칙으로 허용한다
// (오너 결정 Q4). 판정은 `isGrantedProjectMemoryNoteRead`이다. omo `isGrantedProjectMemoryRead`(루트 자신, `.git`, `system/` 제외)에
// 디렉터리 대상과 없는 대상 제외를 더한다. opencode `read`는 디렉터리 목록과 없는 파일의 비슷한 이름을 돌려주고 senpi `read`는 그렇지 않기 때문이다. 그래서 grant는 노트
// 파일 읽기만 연다. `read` 평가의 자원은 그 판정을 지나야 한다. `external_directory` 평가의 자원(`<디렉터리>/*`, opencode
// `core/src/file-access.ts:322-324`)은 같은 호출이 읽는 grant된 노트 파일의 디렉터리일 때만 허용한다. 그래서 grant보다 넓은 디렉터리 허용은
// 생기지 않는다.
import { posix, win32 } from "node:path"
import { realpathSync } from "./core/fs/resilient"
import { resolveSegmentwise } from "./guard-path-resolution.ts"
import { isDarwinAutomountTriggerPath, readPath } from "./read-path.ts"
import { identityContext } from "./context"
import { isGrantedProjectMemoryNoteRead, type ProjectMemoryNoteReadOptions } from "./project-memory-grants.ts"
import type { MemorySessions } from "./sessions.ts"

type Evaluation = {
  readonly sessionID: string
  readonly action: string
  readonly resources: ReadonlyArray<string>
  readonly source?: unknown
  effect: string
}
type ToolEvent = {
  readonly tool: string; readonly sessionID: string; readonly messageID: string; readonly id: string; readonly codemode: boolean; readonly input?: unknown
}
type Call = Omit<ToolEvent, "id" | "input"> & { readonly path?: string }
type Paths = typeof posix

/** 테스트만 넘긴다. `platform`은 경로 표기를, `fs`는 grant 판정의 파일시스템을 바꾼다. */
export interface OwnRepoReadPermissionOptions {
  readonly platform?: NodeJS.Platform
  readonly fs?: Pick<ProjectMemoryNoteReadOptions, "realpath" | "lstat" | "stat">
}

export function createOwnRepoReadPermission(sessions: MemorySessions, directory: string, options: OwnRepoReadPermissionOptions = {}) {
  const platform = options.platform ?? process.platform
  const windows = platform === "win32"
  const paths = windows ? win32 : posix
  const calls = new Map<string, Call>()
  const roots = new Map<string, string>()

  /** 평가의 출처가 읽기 호출이면 그 `read` 호출들(직접 호출이면 그것 하나, Code Mode이면 하위 호출)이다. 아니면 undefined이다. */
  const readCalls = (sessionID: string, source: unknown): readonly Call[] | undefined => {
    const id = isRecord(source) && typeof source.id === "string" ? source.id : undefined
    const call = id === undefined ? undefined : calls.get(id)
    if (call === undefined || call.sessionID !== sessionID || call.codemode) return undefined
    if (call.tool === "read") return [call]
    if (call.tool !== "execute") return undefined
    const sameMessage = [...calls.values()].filter((entry) => entry.sessionID === sessionID && entry.messageID === call.messageID)
    const executes = sameMessage.filter((entry) => !entry.codemode && entry.tool === "execute")
    const nested = sameMessage.filter((entry) => entry.codemode)
    return executes.length === 1 && nested.length > 0 && nested.every((entry) => entry.tool === "read") ? nested : undefined
  }

  /** 고정한 정규 루트이다. 처음이면 지금 값을 고정한다. 지금 루트가 고정한 값과 다르면 undefined이다. */
  const canonicalRoot = (sessionID: string, repo: string): string | undefined => {
    const current = tryCanonical(repo, paths)
    if (current === undefined) return undefined
    const pinned = roots.get(sessionID)
    if (pinned === undefined) {
      roots.set(sessionID, current)
      return current
    }
    return samePath(pinned, current, paths, windows) ? pinned : undefined
  }

  /** 대상이 루트 안(`.git` 제외)이면 루트 기준 상대 경로를 준다. 루트 자신은 "" 이다. */
  const insideRoot = (root: string, target: string): string | undefined => {
    const lexical = paths.resolve(target)
    if (!windows && isDarwinAutomountTriggerPath(lexical)) return undefined
    let canonical: string
    try {
      // opencode read는 푼 경로를 연다. 권한 검사에도 같은 대상을 쓴다.
      canonical = resolveSegmentwise(lexical, { platform })
    } catch (error) {
      if (error instanceof Error) return undefined
      throw error
    }
    const rel = paths.relative(windows ? root.toLowerCase() : root, windows ? canonical.toLowerCase() : canonical)
    if (rel === ".." || rel.startsWith(`..${paths.sep}`) || paths.isAbsolute(rel)) return undefined
    const first = rel.split(paths.sep)[0] ?? ""
    if (first.toLowerCase() === ".git") return undefined
    return rel
  }

  return {
    before(event: ToolEvent): void {
      const path = event.tool === "read" ? readTarget(event.input) : undefined
      calls.set(event.id, {
        tool: event.tool, sessionID: event.sessionID, messageID: event.messageID, codemode: event.codemode, ...(path === undefined ? {} : { path }),
      })
    },
    after(event: Pick<ToolEvent, "id">): void {
      calls.delete(event.id)
    },
    forget(sessionID: string): void {
      roots.delete(sessionID)
    },
    async evaluate(event: Evaluation): Promise<void> {
      // 사용자가 설정한 deny는 그대로 둔다. 묻기(ask)만 허용으로 바꾼다.
      if (event.effect !== "ask" || event.resources.length === 0) return
      if (event.action !== "external_directory" && event.action !== "read") return
      const reads = readCalls(event.sessionID, event.source)
      if (reads === undefined) return
      const session = sessions.peek(event.sessionID)
      if (session === undefined) return
      if (ownRepoRead(event, session.paths.repo) || grantedProjectRead(event, identityContext(session), reads)) event.effect = "allow"
    },
  }

  function ownRepoRead(event: Evaluation, repo: string): boolean {
    const root = canonicalRoot(event.sessionID, repo)
    if (root === undefined) return false
    return event.action === "external_directory"
      ? event.resources.every((resource) => {
          const dir = directoryOfPattern(resource, paths)
          return dir !== undefined && insideRoot(root, dir) !== undefined
        })
      : event.resources.every((resource) => {
          const path = readPath(resource, directory, paths.resolve)
          const rel = path === undefined ? undefined : insideRoot(root, path)
          return rel !== undefined && rel !== ""
        })
  }

  function grantedProjectRead(event: Evaluation, context: ReturnType<typeof identityContext>, reads: readonly Call[]): boolean {
    const granted = (path: string) => isGrantedProjectMemoryNoteRead(context, path, { ...options.fs, platform })
    if (event.action === "read")
      return event.resources.every((resource) => {
        const path = readPath(resource, directory, paths.resolve)
        return path !== undefined && granted(path)
      })
    const targets = reads.flatMap((call) => {
      const path = call.path === undefined ? undefined : readPath(call.path, directory, paths.resolve)
      return path !== undefined && granted(path) ? [path] : []
    })
    return event.resources.every((resource) => {
      const dir = directoryOfPattern(resource, paths)
      return dir !== undefined && targets.some((target) => samePath(dir, paths.dirname(target), paths, windows))
    })
  }
}

/** opencode `read`의 경로 인자이다(`core/src/tool/plugin/read.ts`). */
function readTarget(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined
  for (const name of ["path", "filePath", "file_path"]) {
    const value = input[name]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

/** `external_directory`의 자원은 `<디렉터리>/*`이다. */
function directoryOfPattern(resource: string, paths: Paths): string | undefined {
  if (resource.endsWith("/*") || resource.endsWith(`${paths.sep}*`)) return resource.slice(0, -2)
  return undefined
}

function tryCanonical(path: string, paths: Paths): string | undefined {
  try {
    return paths.normalize(realpathSync.native(path))
  } catch {
    return undefined
  }
}

function samePath(left: string, right: string, paths: Paths, windows: boolean): boolean {
  const a = paths.normalize(left)
  const b = paths.normalize(right)
  return windows ? a.toLowerCase() === b.toLowerCase() : a === b
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
