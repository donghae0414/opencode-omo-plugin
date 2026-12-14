// omo 원본 omo-senpi `components/memory/guard.ts`(oh-my-openagent ceec5ecc4b)를 opencode tool 훅으로 옮겼다. 다른 identity의
// memory 영역을 파일 도구로 읽거나 쓰는 호출을 막는다. 판정 규칙, 도구 이름 규칙, 문구는 원문 그대로이다.
//
// 바꾼 점:
// - senpi `tool_call`의 `{ block, reason }` 대신 `execute.before`에서 `reason`을 메시지로 하는 도구 오류를 던진다. opencode는 그
//   호출만 실패시킨다(`core/src/plugin/hooks.ts`: execute.before만 실패할 수 있음). Code Mode 안의 호출도 이 훅을 지난다.
// - senpi `tool_result`·`tool_execution_end` 대신 `execute.after` 하나이다. opencode는 실행이 끝난 뒤 결과(실패 포함)와 함께
//   한 번 부른다. 그래서 둘 중 무엇이 먼저 오는지에 대한 처리(omo #12466)는 필요 없다. 완료된 결과는 오류로 바꿀 수 없으므로
//   ancestor 재확인의 거부는 결과 내용을 거부 문구로 바꾼다(omo는 `isError` 결과).
// - senpi 파일시스템 정책(`policy-guard.ts`)은 opencode에 없다. 그래서 걷기 가지치기(`hostPrunesWalks`)는 없고 조상 걷기는 omo가
//   가지치기 없는 호스트에서 하는 대로 확인한다. 정책의 바인딩 없는 세션 처리(두 memory 영역 모두 거부)는 여기에서 한다.
// - opencode `patch` 도구의 patch 문자열은 `patchText`이다(omo `apply_patch`는 `input`). bash 안내는 opencode `shell` 도구에 붙인다.
// - project-memory-grants(`isGrantedProjectMemoryRead`)는 bundle 6으로 미뤘다(오너 결정 B2-Q2).
// - omo는 senpi가 `~`를 푼 정규 경로로 정책에서 한 번 더 막는다. opencode에는 그 정책이 없다. 그래서 guard가 opencode 파일 도구와
//   같은 규칙(`resolveToolPath`)으로 `~`와 Windows 드라이브 표기를 푼다.
// - 바인딩 전에 도구 종류를 본다. 파일 도구가 아니면 바인딩하지 않는다. 파일 도구의 바인딩이 실패하면 바인딩 없는 세션처럼 두 memory
//   영역을 막는다(omo `getContext`는 바인딩된 문맥을 동기로 읽으므로 이 실패가 없다).
// - Code Mode 호출은 스크립트가 `output`을 받는다(opencode `core/src/codemode/tool.ts`의 `resultValue`). 그래서 영수증 알림을
//   `output`에도 넣는다.
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import { lstatSync, readdirSync, realpathSync } from "./core/fs/resilient"
import { AGENTS_DIRNAME } from "./core/identity/layout"
import { isWithin as isWithinPath, scanForeignRoots, type AreaEntry, type ForeignRootScan } from "./guard-foreign-roots.ts"
import { isDarwinAutomountTriggerPath } from "./read-path.ts"
import { UNVERIFIED_RECEIPT_NOTICE, unverifiedReceiptNotice } from "./receipt-read-guard.ts"
import type { MemorySession, MemorySessions } from "./sessions.ts"
import { TRANSIENT_DIRNAME } from "./transient-identity.ts"

const FILE_TOOL_NAMES = ["read", "write", "edit", "ls", "find", "grep", "glob"] as const
const ENUMERATION_TOOL_NAMES = new Set(["ls", "find", "grep", "glob"])
const PATH_ARGUMENT_NAMES = ["path", "filePath", "file_path", "target"] as const
const NODE_PATH = { isAbsolute, relative, resolve }
/** 세션마다의 상한이다. 넘으면 조상 호출을 확인 없이 두지 않고 막는다. */
const MAX_PENDING_ANCESTOR_CHECKS = 256
const BASH_ADVISORY =
  "omo-senpi memory guard advisory: bash command references another memory identity; shell text is not blocked because this soft guard is not a security boundary"

type BeforeEvent = {
  readonly tool: string
  readonly info?: unknown
  readonly sessionID: string
  readonly id: string
  readonly input: unknown
}
type Content = string | ReadonlyArray<{ readonly type: string; readonly text?: string }>
type AfterEvent = Omit<BeforeEvent, "input"> & { readonly codemode: boolean } &
  ({ readonly status: "completed"; result: { content?: Content; output?: unknown; metadata?: unknown } } | { readonly status: "error"; error: ToolError })

/** 조상 열거를 허용할 때 쓴 값이다. 결과가 오면 다시 목록을 본다. */
type AncestorCheck = {
  /** 물리적 memory 영역마다 정규 경로 하나이다. */
  readonly areas: readonly string[]
  /** 목록 항목과 비교할 자기 루트이다. 정규 영역 아래로 옮긴 문자열 자기 루트도 포함한다. */
  readonly ownRoots: readonly string[]
}
type PendingAncestorCheck = AncestorCheck & { readonly toolName: string; readonly rawPath: string }
type TargetVerdict = { readonly kind: "inside" } | ({ readonly kind: "ancestor" } & AncestorCheck)
type GuardRoots = {
  /** 바인딩된 실행이 자기 루트 밖에서 건드리면 안 되는 모든 memory 영역이다(문자열 경로). */
  readonly deniedRoots: readonly string[]
  readonly ownRoot: string
}

export function createMemoryGuard(input: {
  readonly sessions: Pick<MemorySessions, "get">
  /**
   * 플러그인 인스턴스의 디렉터리(`ctx.location.directory`)이다. 상대 경로는 여기에서 푼다. opencode는 세션 cwd에서 푼다. 둘은
   * `machines` 실험 플래그가 꺼져 있을 때만 같다(플래그가 켜지면 `cd` 도구가 세션 cwd를 바꾼다).
   */
  readonly directory: string
  readonly memoryRoot: string
  readonly log: (message: string) => void
  /** 테스트만 넘긴다. 기본값은 opencode `Global.Path.home`과 같은 home이다. */
  readonly home?: string
  /** 테스트만 넘긴다. win32 경로 표기(`~\`, 쉘 드라이브 표기, 장치 표기)를 바꿀지 정한다. 기본값은 `process.platform`이다. */
  readonly platform?: NodeJS.Platform
}) {
  const home = input.home ?? toolHome()
  const platform = input.platform ?? process.platform
  const warnedShellSessions = new Set<string>()
  // 세션마다, `execute.before`에서 허용했고 결과가 아직 오지 않은 조상 열거이다.
  const pendingAncestorChecks = new Map<string, Map<string, PendingAncestorCheck>>()
  // 바인딩이 없는 세션(바인딩이 충돌함)은 두 memory 영역을 모두 막는다. 빼 줄 자기 루트가 없다(omo `policy-guard.ts`).
  const unboundAreas = stableRoots([join(input.memoryRoot, AGENTS_DIRNAME), join(input.memoryRoot, TRANSIENT_DIRNAME)])

  return {
    async before(event: BeforeEvent): Promise<void> {
      if (!isRecord(event.input)) return
      if (matchesToolName(event.tool, "bash") || matchesToolName(event.tool, "shell")) {
        const session = await input.sessions.get(event.sessionID)
        if (session !== undefined) adviseShellOnce(event, event.input, resolveGuardRoots(session))
        return
      }
      const operation = classifyFileOperation(event.tool, event.info)
      if (operation === undefined) return
      const session = await boundSession(event.sessionID)
      if (session === undefined) return denyUnbound(event, event.input, operation)
      const roots = resolveGuardRoots(session)

      const recursive = ENUMERATION_TOOL_NAMES.has(operation)
      let ancestor: PendingAncestorCheck | undefined
      for (const rawPath of extractTargetPaths(event.input, operation === "patch")) {
        const target = targetPath(event.tool, operation, rawPath)
        const verdict = classifyTarget(target, input.directory, roots, recursive)
        if (verdict === undefined) continue
        if (verdict.kind === "inside") {
          throw new ToolError({
            message: `cross-identity memory access denied: ${event.tool} to ${rawPath} belongs to another memory identity`,
          })
        }
        const scan = listForeignRoots(verdict)
        if (scan.kind !== "clear") throw new ToolError({ message: ancestorDenyReason(event.tool, rawPath, scan) })
        ancestor = { areas: verdict.areas, ownRoots: verdict.ownRoots, toolName: event.tool, rawPath }
      }
      if (ancestor === undefined) return
      // 결과는 `execute.after`에서 다시 확인한다. 결과와 짝지을 수 없는 호출은 허용하지 않는다.
      const pending = pendingAncestorChecks.get(event.sessionID) ?? new Map<string, PendingAncestorCheck>()
      if (pending.size >= MAX_PENDING_ANCESTOR_CHECKS && !pending.has(event.id)) {
        throw new ToolError({
          message: ancestorDenyReason(ancestor.toolName, ancestor.rawPath, { kind: "unlisted", area: ancestor.areas[0] ?? ancestor.rawPath }),
        })
      }
      pending.set(event.id, ancestor)
      pendingAncestorChecks.set(event.sessionID, pending)
    },

    // omo처럼 결과 훅 하나에서 조상 재확인(열거 도구)과 영수증 알림(read 도구)을 한다. 두 가지는 같은 호출에 같이 오지 않는다.
    after(event: AfterEvent): void {
      const denied = recheckAncestorResult(event)
      if (denied !== undefined) {
        if (event.status === "error") event.error = new ToolError({ message: denied })
        else event.result = { content: [{ type: "text", text: denied }] }
        return
      }
      if (event.status !== "completed" || event.result.content === undefined) return
      const content = typeof event.result.content === "string" ? [{ type: "text", text: event.result.content }] : event.result.content
      const noticed = unverifiedReceiptNotice(event.tool, content)
      if (noticed === undefined) return
      event.result.content = noticed
      if (event.codemode) event.result.output = outputWithNotice(event.result.output)
    },

    forget(sessionID: string): void {
      pendingAncestorChecks.delete(sessionID)
      warnedShellSessions.delete(sessionID)
    },
  }

  // 호스트는 열거 루트만 확인한다. 그래서 걷는 동안 생긴 identity가 읽힐 수 있다. 결과가 생긴 뒤 영역 목록을 다시 보고, 다른 identity가
  // 나타났으면 결과 전체를 거부 문구로 바꾼다.
  function recheckAncestorResult(event: Pick<AfterEvent, "sessionID" | "id">): string | undefined {
    const pending = pendingAncestorChecks.get(event.sessionID)
    const check = pending?.get(event.id)
    if (pending === undefined || check === undefined) return undefined
    pending.delete(event.id)
    if (pending.size === 0) pendingAncestorChecks.delete(event.sessionID)
    const scan = listForeignRoots(check)
    return scan.kind === "clear" ? undefined : ancestorDenyReason(check.toolName, check.rawPath, scan)
  }

  // 바인딩 오류는 서버 로그에 남기고, 바인딩 없는 세션으로 다룬다. 확인하지 못한 파일 도구 호출은 막는 쪽으로 실패한다.
  async function boundSession(sessionID: string): Promise<MemorySession | undefined> {
    try {
      return await input.sessions.get(sessionID)
    } catch (error) {
      input.log(`omo-senpi memory guard: session ${sessionID} could not be bound, memory areas are denied: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  // opencode 파일 도구는 `resolveToolPath`로 푼 대상을 연다. 이름으로만 분류한 다른 도구는 문자열을 그대로 열 수 있다.
  // omo #11354와 같은 가정이다: 정규화한 이름이 operation과 같거나 apply_patch일 때만 cwd에서 푼 대상을 연다고 본다.
  // win32 장치 네임스페이스 표기는 먼저 보통 표기로 바꾼다. 도구는 같은 파일을 열지만 사전식 비교는 다른 경로로 본다.
  function targetPath(toolName: string, operation: string, rawPath: string): string {
    const path = win32DevicePath(rawPath, platform)
    const name = normalizeToolName(toolName)
    if (name === operation || name === "apply_patch") return resolveToolPath(input.directory, path, home, platform)
    return isAbsolute(path) ? path : `${input.directory}/${path}`
  }

  // omo `policy-guard.ts`의 바인딩 없는 세션 판정이다. 정책 요청의 operation(read, enumerate, write)과 정규 경로로 알린다.
  function denyUnbound(event: BeforeEvent, toolInput: Record<string, unknown>, operation: string): void {
    for (const rawPath of extractTargetPaths(toolInput, operation === "patch")) {
      if (rawPath.includes("\0")) continue
      const target = targetPath(event.tool, operation, rawPath)
      const canonical = canonicalizeFromNearestExisting(target) ?? resolve(target)
      if (!unboundAreas.some((area) => isWithin(area, canonical))) continue
      const kind = ENUMERATION_TOOL_NAMES.has(operation) ? "enumerate" : operation === "read" ? "read" : "write"
      throw new ToolError({ message: `cross-identity memory access denied: ${kind} ${canonical}` })
    }
  }

  function adviseShellOnce(event: BeforeEvent, toolInput: Record<string, unknown>, roots: GuardRoots): void {
    const command = toolInput.command
    if (typeof command !== "string") return
    // 다른 identity 경로에는 영역 루트가 문자 그대로 들어 있다. 그래서 영역만 맞춰 보면 된다(아무것도 나열하지 않음).
    if (!roots.deniedRoots.some((root) => command.includes(root))) return
    if (warnedShellSessions.has(event.sessionID)) return
    warnedShellSessions.add(event.sessionID)
    input.log(`${BASH_ADVISORY} (session ${event.sessionID})`)
  }
}

/**
 * opencode `FileAccess.resolvePath`(core/src/file-access.ts:120-129)와 같은 규칙이다. 맨 앞의 `~`, `~/`(win32에서는 `~\`도)를
 * home으로 바꾸고, win32에서는 `FSUtil.windowsPath`처럼 `/c/…`, `/cygdrive/c/…`, `/mnt/c/…`를 `C:/…`로 바꾼 뒤 푼다.
 */
export function resolveToolPath(directory: string, rawPath: string, home: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = windowsPath(rawPath, platform)
  return resolve(
    directory,
    normalized === "~"
      ? home
      : normalized.startsWith("~/") || (platform === "win32" && normalized.startsWith("~\\"))
        ? join(home, normalized.slice(2))
        : normalized,
  )
}

/** opencode `FSUtil.windowsPath`(util/src/fs-util.ts:250-257)와 같다. */
export function windowsPath(path: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return path
  return path
    .replace(/^\/([a-zA-Z]):(?:[\\/]|$)/, (_, drive: string) => `${drive.toUpperCase()}:/`)
    .replace(/^\/([a-zA-Z])(?:\/|$)/, (_, drive: string) => `${drive.toUpperCase()}:/`)
    .replace(/^\/cygdrive\/([a-zA-Z])(?:\/|$)/, (_, drive: string) => `${drive.toUpperCase()}:/`)
    .replace(/^\/mnt\/([a-zA-Z])(?:\/|$)/, (_, drive: string) => `${drive.toUpperCase()}:/`)
}

/**
 * win32에서 `\\?\C:\…`와 `\\.\C:\…`는 `C:\…`로, `\\?\UNC\server\share\…`와 `\\.\UNC\server\share\…`는
 * `\\server\share\…`로 바꾼다. Windows는 이 표기들로 같은 파일을 연다. 그런데 `path.win32`는 이 표기를 다른 루트로 보므로,
 * 바꾸지 않으면 memory 영역 밖으로 판정된다. opencode `resolvePath`는 이 표기를 그대로 둔다. 구분자는 `\`와 `/`를 모두 받는다.
 * 관리 공유(`\\localhost\C$\…`)와 볼륨 GUID(`\\?\Volume{…}\…`)는 사전식으로 판정할 수 없어서 바꾸지 않는다(harness-status).
 */
export function win32DevicePath(path: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return path
  const unc = /^[\\/]{2}[?.][\\/]UNC[\\/]/i.exec(path)
  if (unc !== null) return `\\\\${path.slice(unc[0].length)}`
  return /^[\\/]{2}[?.][\\/][a-zA-Z]:(?:[\\/]|$)/.test(path) ? path.slice(4) : path
}

/** opencode `Global.Path.home`(util/src/global.ts:16-17)과 같다. 플러그인은 서버 프로세스 안에서 실행되므로 같은 값이다. */
function toolHome(): string {
  return process.env["OPENCODE_TEST_HOME"] ?? homedir()
}

/**
 * Code Mode 스크립트가 받는 `output`에 알림을 더한다. read의 텍스트 `output`은 `{ type: "text", offset, content, next? }`
 * (opencode `core/src/tool/read-filesystem.ts`의 `TextContent`)이다. 모양을 그대로 두고 `content` 문자열 끝에 알림을 붙인다.
 * 그래서 `.content`를 돌려주는 스크립트도, 결과 전체를 돌려주는 스크립트도 알림을 받는다. `output`이 없으면 Code Mode는 `content`의
 * 텍스트를 주므로 이미 알림이 있다.
 */
function outputWithNotice(output: unknown): unknown {
  const notice = `\n\n${UNVERIFIED_RECEIPT_NOTICE}`
  if (typeof output === "string") return output + notice
  if (isRecord(output) && output["type"] === "text" && typeof output["content"] === "string") return { ...output, content: output["content"] + notice }
  return output
}

function listForeignRoots(check: AncestorCheck): ForeignRootScan {
  return scanForeignRoots(check.areas, check.ownRoots, readAreaEntries, NODE_PATH)
}

function readAreaEntries(dir: string): readonly AreaEntry[] {
  return readdirSync(dir, { withFileTypes: true }).map((entry) => ({ name: entry.name, isFile: entry.isFile() }))
}

/** memory 영역만 알리고, 그 안에서 찾은 identity는 알리지 않는다. */
function ancestorDenyReason(toolName: string, rawPath: string, scan: Exclude<ForeignRootScan, { readonly kind: "clear" }>): string {
  return scan.kind === "foreign"
    ? `cross-identity memory access denied: ${toolName} to ${rawPath} would enumerate another memory identity found under ${scan.area}`
    : `cross-identity memory access denied: ${toolName} to ${rawPath} could not be checked for another memory identity under ${scan.area}`
}

function classifyFileOperation(toolName: string, info: unknown): string | undefined {
  for (const name of FILE_TOOL_NAMES) {
    if (matchesToolName(toolName, name)) return name
  }
  if (matchesToolName(toolName, "apply_patch")) return "patch"
  return isRegisteredPatchTool(toolName, info) ? "patch" : undefined
}

// omo는 등록된 도구 목록에서 이름을 찾는다. opencode 훅 입력의 `info`가 그 호출의 등록된 도구이다.
function isRegisteredPatchTool(toolName: string, info: unknown): boolean {
  if (info === undefined) return false
  return /(?:^|[^a-z0-9])(?:apply_)?patch(?:$|[^a-z0-9])/.test(normalizeToolName(toolName))
}

function matchesToolName(toolName: string, expected: string): boolean {
  const normalized = normalizeToolName(toolName)
  const suffix = normalizeToolName(expected)
  return (
    normalized === suffix ||
    normalized.endsWith(`_${suffix}`) ||
    normalized.endsWith(`:${suffix}`) ||
    normalized.endsWith(`/${suffix}`)
  )
}

function normalizeToolName(toolName: string): string {
  return toolName.trim().toLowerCase().replaceAll("-", "_")
}

function extractTargetPaths(input: Record<string, unknown>, patchTool: boolean): string[] {
  const paths: string[] = []
  for (const name of PATH_ARGUMENT_NAMES) {
    const value = input[name]
    if (typeof value === "string" && value.length > 0) paths.push(value)
  }
  const multiple = input.paths
  if (Array.isArray(multiple)) {
    for (const value of multiple) {
      if (typeof value === "string" && value.length > 0) paths.push(value)
    }
  }
  if (patchTool) {
    for (const name of ["input", "patchText"]) {
      const patch = input[name]
      if (typeof patch === "string") paths.push(...extractPatchDirectivePaths(patch))
    }
  }
  return paths
}

const PATCH_FILE_HEADERS = ["*** Add File: ", "*** Update File: ", "*** Delete File: "] as const
const PATCH_MOVE_HEADER = "*** Move to: "

// opencode patch 파서(util/src/patch.ts `parse`)와 같은 줄 모델로 헤더를 읽는다. `\n`으로만 줄을 나누고 줄 끝의 `\r` 하나만
// 지운다. Add·Update·Delete 헤더는 줄을 `trim()`한 뒤 찾고, `*** Move to:`는 `trimEnd()`한 뒤 찾는다. 경로는 접두사 뒤를
// `trim()`한 값이다. 정규식의 `m` 플래그는 `\r`, U+2028, U+2029에서도 줄을 끝내므로 경로의 앞부분만 읽게 된다. 파서가 헤더로
// 보지 않는 줄(예: Update 뒤가 아닌 Move)에서 경로를 더 읽는 것은 막는 쪽이므로 해가 없다. omo 원본은 줄 맨 앞의 헤더만
// 정규식으로 본다. senpi 정책이 실제 쓰기 경로로 한 번 더 막기 때문이다. opencode에는 그 정책이 없다.
function extractPatchDirectivePaths(patch: string): string[] {
  const paths: string[] = []
  for (const raw of patch.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw
    const header = line.trim()
    const prefix = PATCH_FILE_HEADERS.find((candidate) => header.startsWith(candidate))
    if (prefix !== undefined) paths.push(header.slice(prefix.length).trim())
    const move = line.trimEnd()
    if (move.startsWith(PATCH_MOVE_HEADER)) paths.push(move.slice(PATCH_MOVE_HEADER.length).trim())
  }
  return paths.filter((path) => path.length > 0)
}

/**
 * 구조 규칙이다(omo #7765): "memory 영역 안이고 자기 루트 밖"이면 막는다. 그래서 목록을 읽지 않고, 실행한 run 수에 따라 비용이
 * 늘지 않는다. transient 실행의 자기 루트는 `transient-runs/` 아래이고 durable memory는 `agents/` 아래이므로 두 영역을 모두 막는다.
 */
function resolveGuardRoots(session: Pick<MemorySession, "paths" | "durableRoot">): GuardRoots {
  const ownRoot = resolve(session.paths.root)
  const durableAgentsRoot = dirname(resolve(session.durableRoot))
  const memoryRoot = dirname(durableAgentsRoot)
  return {
    ownRoot,
    deniedRoots: uniquePaths([dirname(ownRoot), durableAgentsRoot, join(memoryRoot, TRANSIENT_DIRNAME)]),
  }
}

/**
 * `inside`: 대상이 자기 루트 밖의 memory 영역 안이다. `ancestor`: 재귀 도구가 위에서 memory 영역으로 걸어 들어간다. 이때는 그
 * 영역에 다른 identity 루트가 있을 때만 막는다(omo #12301).
 */
function classifyTarget(rawPath: string, cwd: string, roots: GuardRoots, recursive: boolean): TargetVerdict | undefined {
  if (rawPath.includes("\0")) return undefined
  const lexical = resolve(cwd, rawPath)
  const candidates = uniquePaths([lexical, canonicalizeFromNearestExisting(rawPath)])
  const deniedRoots = uniquePaths(roots.deniedRoots.flatMap((root) => [root, canonicalizeFromNearestExisting(root)]))
  const ownRoots = uniquePaths([roots.ownRoot, canonicalizeFromNearestExisting(roots.ownRoot)])

  let ancestor = false
  for (const candidate of candidates) {
    if (ownRoots.some((root) => isWithin(root, candidate))) continue
    // `agents/.DS_Store` 같은 파일을 바로 읽는 것도 막는다. 조상 확인은 이런 파일을 건너뛰지만, 구조 규칙은 넓게 막아도 해가 없다.
    if (deniedRoots.some((root) => isWithin(root, candidate))) return { kind: "inside" }
    if (recursive && deniedRoots.some((root) => isWithin(candidate, root))) ancestor = true
  }
  return ancestor ? { kind: "ancestor", ...ancestorScanInputs(roots, ownRoots) } : undefined
}

/**
 * 어떤 경로 표기로 디렉터리에 닿았는지에 따라 판정이 달라지면 안 된다. 물리적 영역마다 정규 경로로 한 번 목록을 보고, 자기 루트와
 * 정규 영역 아래로 옮긴 문자열 자기 루트를 함께 비교한다(심볼릭 링크 home 아래의 대소문자 다른 자기 디렉터리).
 */
function ancestorScanInputs(roots: GuardRoots, ownRoots: readonly string[]): AncestorCheck {
  const areas = roots.deniedRoots.map((root) => ({ lexical: root, canonical: canonicalizeFromNearestExisting(root) ?? root }))
  const rerooted = areas
    .filter((area) => isWithin(area.lexical, roots.ownRoot))
    .map((area) => resolve(area.canonical, relative(area.lexical, roots.ownRoot)))
  return {
    areas: uniquePaths(areas.map((area) => area.canonical)),
    ownRoots: uniquePaths([...ownRoots, ...rerooted]),
  }
}

function canonicalizeFromNearestExisting(target: string): string | undefined {
  // macOS automount trigger는 문자열 그대로 둔다. 그 아래의 lstat/realpath는 호스트 루프를 멈출 수 있다(omo #11545).
  if (isDarwinAutomountTriggerPath(target)) return undefined
  let candidate = target
  const missingSegments: string[] = []
  while (true) {
    try {
      lstatSync(candidate)
      return resolve(realpathSync.native(candidate), ...missingSegments.reverse())
    } catch (error) {
      if (!isMissingPathError(error)) return undefined
      const parent = dirname(candidate)
      if (parent === candidate) return undefined
      missingSegments.push(basename(candidate))
      candidate = parent
    }
  }
}

function stableRoots(paths: readonly string[]): string[] {
  return uniquePaths(paths.flatMap((path) => [path, canonicalizeFromNearestExisting(path)]))
}

function uniquePaths(paths: readonly (string | undefined)[]): string[] {
  return [...new Set(paths.filter((path): path is string => path !== undefined).map((path) => resolve(path)))]
}

function isWithin(root: string, target: string): boolean {
  return isWithinPath(root, target, NODE_PATH)
}

// ENOTDIR도 없는 경로로 보는 것은 여기서만이다. 이 걷기는 막는 쪽으로 실패하는 거부 판정에 쓰이므로, 디렉터리 자리에 파일이 있는
// 조상을 지나 위로 가도 안전하다. 자기 repo 읽기 허용(`permission.ts`)은 ENOENT만 받는다. 거기서 느슨하면 읽기를 허용하게 된다.
function isMissingPathError(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false
  return error.code === "ENOENT" || error.code === "ENOTDIR"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
