// senpi omo-senpi `components/memory/read-classifier-wiring.ts`(`memoryReadLocation`), `read-versions.ts`(`readPath`)와
// utils `path-containment.ts`(`isDarwinAutomountTriggerPath`)(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 상대 경로는 세션 디렉터리(`ctx.location.directory`)를 기준으로 푼다.
import { fileURLToPath } from "node:url"
import { isAbsolute, posix, relative, resolve, sep } from "node:path"
import { realpathSync } from "./core/fs/resilient"
import { userHomeDir } from "./core/identity/home-directory"

/** macOS autofs 트리거이다. 이 경로를 풀면 automounter가 멈춘 경우 스레드가 멈출 수 있어서 문자열로만 비교한다. */
const DARWIN_AUTOMOUNT_TRIGGERS = ["/home", "/net", "/system/volumes/data/home", "/system/volumes/data/net"]

export function isDarwinAutomountTriggerPath(path: string): boolean {
  if (process.platform !== "darwin") return false
  const lexical = posix.resolve(path).toLowerCase()
  if (!DARWIN_AUTOMOUNT_TRIGGERS.some((trigger) => lexical === trigger || lexical.startsWith(`${trigger}/`))) return false
  const home = posix.resolve(userHomeDir()).toLowerCase()
  return home === "/" || !(lexical === home || lexical.startsWith(`${home}/`))
}

/** 도구 입력의 경로를 절대 경로로 바꾼다. `@` 앞머리, `file://`, `~/`를 senpi와 같게 처리한다. */
export function readPath(raw: string, cwd: string, resolvePath: (...parts: string[]) => string = resolve): string | undefined {
  const path = raw.replace(/^@/, "")
  if (path.startsWith("file://")) {
    try {
      return fileURLToPath(path)
    } catch {
      return undefined
    }
  }
  return path.startsWith("~/") ? resolvePath(userHomeDir(), path.slice(2)) : resolvePath(cwd, path)
}

/**
 * `path`가 memory repo 안의 파일이면 repo 기준 라벨과 실제 경로를 준다. `.git` 메타데이터와, 심볼릭 링크로 repo 밖을
 * 가리키는 파일은 memory가 아니다.
 */
export function memoryReadLocation(repo: string, path: string): { label: string; canonicalPath: string } | undefined {
  const root = resolve(repo)
  const lexical = repoRelative(root, path)
  if (isGitMetadata(lexical)) return
  const realRoot = realPath(root)
  const realFile = realPath(path)
  const canonical = realRoot === undefined || realFile === undefined ? undefined : repoRelative(realRoot, realFile)
  if (isGitMetadata(canonical) || (realRoot !== undefined && realFile !== undefined && canonical === undefined)) return
  const label = lexical ?? canonical
  return label === undefined ? undefined : { label, canonicalPath: realFile ?? path }
}

function repoRelative(repo: string, path: string): string | undefined {
  const label = relative(repo, path)
  if (label === "" || label === ".." || label.startsWith(`..${sep}`) || isAbsolute(label)) return undefined
  return label.split(sep).join("/")
}

function isGitMetadata(label: string | undefined): boolean {
  return label === ".git" || label?.startsWith(".git/") === true
}

function realPath(path: string): string | undefined {
  if (isDarwinAutomountTriggerPath(path)) return undefined
  try {
    return realpathSync.native(path)
  } catch (error) {
    // 읽기는 대상이 생기기 전에도 올 수 있다. 그때는 문자열 기준 포함 관계만 본다.
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return undefined
    throw error
  }
}
