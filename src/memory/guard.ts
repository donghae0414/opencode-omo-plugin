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
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import { lstatSync, readdirSync, realpathSync } from "./core/fs/resilient"
import { AGENTS_DIRNAME } from "./core/identity/layout"
import { isWithin as isWithinPath, scanForeignRoots, type AreaEntry, type ForeignRootScan } from "./guard-foreign-roots.ts"
import { isDarwinAutomountTriggerPath } from "./read-path.ts"
import { unverifiedReceiptNotice } from "./receipt-read-guard.ts"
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
type AfterEvent = Omit<BeforeEvent, "input"> &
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
  /** 세션 디렉터리이다. 상대 경로는 opencode 파일 도구처럼 여기에서 푼다. */
  readonly directory: string
  readonly memoryRoot: string
  readonly log: (message: string) => void
}) {
  const warnedShellSessions = new Set<string>()
  // 세션마다, `execute.before`에서 허용했고 결과가 아직 오지 않은 조상 열거이다.
  const pendingAncestorChecks = new Map<string, Map<string, PendingAncestorCheck>>()
  // 바인딩이 없는 세션(바인딩이 충돌함)은 두 memory 영역을 모두 막는다. 빼 줄 자기 루트가 없다(omo `policy-guard.ts`).
  const unboundAreas = stableRoots([join(input.memoryRoot, AGENTS_DIRNAME), join(input.memoryRoot, TRANSIENT_DIRNAME)])

  return {
    async before(event: BeforeEvent): Promise<void> {
      if (!isRecord(event.input)) return
      const session = await input.sessions.get(event.sessionID)
      if (session === undefined) return denyUnbound(event, event.input)
      const roots = resolveGuardRoots(session)
      if (matchesToolName(event.tool, "bash") || matchesToolName(event.tool, "shell")) {
        adviseShellOnce(event, event.input, roots)
        return
      }
      const operation = classifyFileOperation(event.tool, event.info)
      if (operation === undefined) return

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
      if (noticed !== undefined) event.result.content = noticed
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

  // opencode 파일 도구는 세션 디렉터리에서 `path.resolve`한 대상을 연다. 이름으로만 분류한 다른 도구는 문자열을 그대로 열 수 있다.
  // omo #11354와 같은 가정이다: 정규화한 이름이 operation과 같거나 apply_patch일 때만 cwd에서 푼 대상을 연다고 본다.
  function targetPath(toolName: string, operation: string, rawPath: string): string {
    const name = normalizeToolName(toolName)
    if (name === operation || name === "apply_patch") return resolve(input.directory, rawPath)
    return isAbsolute(rawPath) ? rawPath : `${input.directory}/${rawPath}`
  }

  // omo `policy-guard.ts`의 바인딩 없는 세션 판정이다. 정책 요청의 operation(read, enumerate, write)과 정규 경로로 알린다.
  function denyUnbound(event: BeforeEvent, toolInput: Record<string, unknown>): void {
    const operation = classifyFileOperation(event.tool, event.info)
    if (operation === undefined) return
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

function extractPatchDirectivePaths(patch: string): string[] {
  const paths: string[] = []
  const directive = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$/gm
  const move = /^\*\*\* Move to:\s*(.+?)\s*$/gm
  for (const expression of [directive, move]) {
    let match = expression.exec(patch)
    while (match !== null) {
      const path = match[1]
      if (path !== undefined && path.length > 0) paths.push(path)
      match = expression.exec(patch)
    }
  }
  return paths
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
