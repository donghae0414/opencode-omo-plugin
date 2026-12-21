// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent 커밋 428ec99350의 packages/omo-senpi/src/components/task/skill-invocation-tracker.ts의
// 세션 상태와 관찰 규칙을 옮겼다.
// 수정: senpi `tool_result` 이벤트 대신 opencode 도구 `execute.after` 훅의 결과를 받는다. senpi `apply_patch`의 `input`은
// opencode `patch`의 `patchText`이다. 스킬 로드는 SKILL.md 읽기 외에 opencode `skill` 도구(`id`)도 센다.
// senpi `/skill:<이름>`과 펼친 `<skill name="...">` 블록은 opencode 프롬프트의 스킬 첨부(`prompt.skills`)이다.
// senpi는 상태를 메모리에 두고 기록 재생과 reload handoff로 되살린다. 이 플러그인은 `ctx.storage`에 둔다.
//
// 세 관찰 경로는 신뢰 수준이 달라서 따로 둔다.
// - invoked: 스킬 로드와 사용자 스킬 첨부이다. 금지 조건(ulw-execute)에만 쓴다. 필요 조건에는 쓰지 않는다.
// - user-requested: 사용자 입력에서 스킬을 요청한 것이다. 주입된 <ultrawork-mode>, <system-reminder> 블록은 먼저 지운다.
//   그래서 ulw-plan을 언급만 하는 지시문은 게이트를 열지 않는다. 스킬 이름(`ulw-plan`, `ulw plan`)과 "코딩 전에 계획을 세워 달라"는
//   사용자 자신의 말 두 가지를 센다.
// - plan artifact: 성공한 read, write, edit 호출의 경로가 `.opencode-omo/plans/*.md`(어느 루트이든)이거나, patch 본문이 그 경로를
//   건드린 것이다. 경로별로 횟수와 순번을 센다. 역슬래시는 슬래시로 바꾸고, 루트가 다른 경로는 따로 센다.

import type { Plugin } from "@opencode/plugin"
import type { PlanArtifactReference, SkillInvocationState } from "./guard.ts"

type Storage = Pick<Plugin.Context["storage"], "get" | "set" | "remove" | "scan">

/** `plan-gate:<sessionID>` 키의 값이다. `sequence`는 세션의 마지막 계획 파일 접촉 순번이다. */
type SessionRecord = {
  invoked: string[]
  requested: string[]
  planTouches: PlanArtifactReference[]
  sequence: number
}

const KEY_PREFIX = "plan-gate:"

/** 사용자 프롬프트에서 tracker가 보는 부분이다. `skills`는 사용자가 첨부한 스킬의 id이다. */
export type UserPrompt = {
  readonly text: string
  readonly skills: readonly string[]
}

export type ToolCall = {
  readonly tool: string
  readonly input: unknown
}

const SKILL_TOOL = "skill"
const PLAN_ARTIFACT_PATH_TOOLS: ReadonlySet<string> = new Set(["read", "write", "edit"])
const PATCH_TOOL = "patch"
const SKILL_MD_PATH_PATTERN = /[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i
const PLAN_ARTIFACT_PATH_PATTERN = /(^|[\\/])\.opencode-omo[\\/]plans[\\/][^\\/]+\.md$/i
const PLAN_ARTIFACT_PATCH_PATTERN = /\.opencode-omo[\\/]plans[\\/][^\s"'`]+\.md/gi
const INJECTED_BLOCK_PATTERNS: readonly RegExp[] = [
  /<ultrawork-mode>[\s\S]*?<\/ultrawork-mode>/gi,
  /<system-reminder>[\s\S]*?<\/system-reminder>/gi,
]
const USER_REQUEST_PATTERNS: Readonly<Record<string, RegExp>> = {
  "ulw-plan": /\bulw[-_ ]?plan\b/i,
}
// ulw-plan SKILL.md가 약속하는 "자기 말로 한 계획 요청"이다. 패턴마다 계획 명사와 요청·순서 표현이 둘 다 있어야 한다.
// 그래서 "로그인 버그 고쳐 줘" 같은 보통 작업 지시는 게이트를 열지 않는다.
const OWN_WORDS_PLAN_REQUEST_PATTERNS: readonly RegExp[] = [
  /\b(?:make|write|create|draw|draft|build)\s+(?:me\s+)?(?:a|an|the)?\s*(?:work|implementation|action)?\s*plan\b/i,
  /\bplan\b[^.!?\n]{0,40}\bbefore\s+(?:you\s+)?(?:cod(?:e|ing)|implement|start|work)/i,
  /\bbefore\s+(?:you\s+)?(?:cod(?:e|ing)|implement|start)\b[^.!?\n]{0,40}\bplan\b/i,
  /\bplan\s+(?:it|this|that|the\s+work)\s+(?:out\s+)?first\b/i,
  // 한자어 어간(작성, 수립)은 동사로 만드는 "해"가 있어야 한다. "계획 작성"만 있으면 명사구이고, 요청이 아니다.
  /계획(?:서)?(?:부터|을|를|\s)*\s*(?:먼저\s*)?(?:세워|세우|짜|작성해|수립해)/,
  /(?:먼저|우선)\s*계획(?:서)?(?:을|를)?\s*(?:세워|세우|짜|작성해|수립해)/,
]

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

function stringField(input: unknown, key: string): string | undefined {
  if (!isRecord(input)) return undefined
  const value = input[key]
  return typeof value === "string" ? value : undefined
}

function stripInjectedBlocks(text: string): string {
  return INJECTED_BLOCK_PATTERNS.reduce((visible, pattern) => visible.replace(pattern, ""), text)
}

const normalizePlanPath = (path: string) => path.replace(/\\/g, "/")

/** 호출 하나가 건드린 계획 파일 경로이다. patch 본문은 같은 경로가 여러 번 나와도 한 번만 센다. */
function planArtifactPathsTouched(call: ToolCall): readonly string[] {
  if (PLAN_ARTIFACT_PATH_TOOLS.has(call.tool)) {
    const path = stringField(call.input, "path")
    return path !== undefined && PLAN_ARTIFACT_PATH_PATTERN.test(path) ? [normalizePlanPath(path)] : []
  }
  if (call.tool !== PATCH_TOOL) return []
  const matches = stringField(call.input, "patchText")?.match(PLAN_ARTIFACT_PATCH_PATTERN)
  return matches ? [...new Set(matches.map(normalizePlanPath))] : []
}

function skillLoaded(call: ToolCall): string | undefined {
  if (call.tool === SKILL_TOOL) return stringField(call.input, "id")
  if (call.tool !== "read") return undefined
  const path = stringField(call.input, "path")
  return path === undefined ? undefined : SKILL_MD_PATH_PATTERN.exec(path)?.[1]
}

export type PlanGateTracker = ReturnType<typeof createPlanGateTracker>

const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [])

function isTouch(value: unknown): value is PlanArtifactReference {
  return isRecord(value) && typeof value["path"] === "string" && typeof value["count"] === "number" &&
    typeof value["lastTouchedAt"] === "number"
}

/** 저장한 값을 읽는다. 값이 없거나 모양이 다르면 빈 기록이다. 그래서 게이트는 닫힌 쪽으로 간다. */
function decodeRecord(value: unknown): SessionRecord {
  if (!isRecord(value)) return { invoked: [], requested: [], planTouches: [], sequence: 0 }
  const planTouches = Array.isArray(value["planTouches"]) ? value["planTouches"].filter(isTouch) : []
  const sequence = typeof value["sequence"] === "number" ? value["sequence"] : 0
  return { invoked: strings(value["invoked"]), requested: strings(value["requested"]), planTouches, sequence }
}

const addTo = (list: string[], items: readonly string[]) => {
  const added = items.filter((item) => !list.includes(item))
  list.push(...added)
  return added.length > 0
}

function requestedSkills(text: string): string[] {
  const visible = stripInjectedBlocks(text)
  const skills = Object.entries(USER_REQUEST_PATTERNS).flatMap(([skill, pattern]) => (pattern.test(visible) ? [skill] : []))
  if (OWN_WORDS_PLAN_REQUEST_PATTERNS.some((pattern) => pattern.test(visible))) skills.push("ulw-plan")
  return skills
}

/**
 * 세션별 plan 게이트 상태이다. 관찰 함수는 이미 걸러진 입력만 받는다. 어떤 입력을 넣을지는 훅 등록 쪽이 정한다.
 * 상태는 `ctx.storage`의 `plan-gate:<sessionID>` 키에 둔다(오너 결정). 그래서 서버 재시작, 플러그인 다시 로드, 압축 뒤에도 남는다.
 * 한 세션의 읽기와 읽고-고치고-쓰기는 세션별 대기열에서 차례로 실행한다. 그래서 동시에 들어온 도구 결과도 빠지지 않고,
 * 판정은 먼저 들어온 기록을 모두 본다.
 * 지운 세션은 메모리 집합 `forgotten`에 둔다. 삭제 전에 시작한 도구의 결과가 삭제 뒤에 와도 키를 다시 만들지 않는다.
 */
/**
 * `<prefix><sessionID>` 키를 모두 페이지 단위로 훑고, `isGone`이 true인 세션마다 `remove`를 부른다.
 * `isGone`은 오류를 내지 않아야 한다. 세션을 확인하지 못하면 false를 돌려주고 키를 둔다.
 */
export async function sweepKeys(
  storage: Pick<Storage, "scan">,
  prefix: string,
  isGone: (sessionID: string) => Promise<boolean>,
  remove: (sessionID: string) => Promise<void>,
) {
  for (let after: string | undefined;;) {
    const page = await storage.scan({ prefix, after })
    for (const entry of page.entries) {
      const sessionID = entry.key.slice(prefix.length)
      if (await isGone(sessionID)) await remove(sessionID)
    }
    if (page.next === undefined) break
    after = page.next
  }
}

export function createPlanGateTracker(storage: Storage) {
  const tails = new Map<string, Promise<void>>()
  const forgotten = new Set<string>()
  const key = (sessionID: string) => KEY_PREFIX + sessionID

  const serial = <T>(sessionID: string, fn: () => Promise<T>) => {
    const run = (tails.get(sessionID) ?? Promise.resolve()).then(fn)
    // tail은 다음 작업의 순서만 정한다. 이 작업의 실패는 `run`이 호출한 쪽에 전한다.
    const tail = run.then(() => {}, () => {})
    tails.set(sessionID, tail)
    void tail.then(() => {
      if (tails.get(sessionID) === tail) tails.delete(sessionID)
    })
    return run
  }
  const read = async (sessionID: string) => decodeRecord(await storage.get(key(sessionID)))
  const update = (sessionID: string, change: (record: SessionRecord) => boolean) =>
    serial(sessionID, async () => {
      if (forgotten.has(sessionID)) return
      const record = await read(sessionID)
      if (change(record)) await storage.set(key(sessionID), record)
    })
  const forget = (sessionID: string) => {
    forgotten.add(sessionID)
    return serial(sessionID, () => storage.remove(key(sessionID)))
  }

  return {
    async observeToolCall(sessionID: string, call: ToolCall) {
      const skill = skillLoaded(call)
      const paths = planArtifactPathsTouched(call)
      if (!skill && paths.length === 0) return
      await update(sessionID, (record) => {
        const invoked = skill ? addTo(record.invoked, [skill]) : false
        for (const path of paths) {
          record.sequence += 1
          const touch = record.planTouches.find((item) => item.path === path)
          if (touch) Object.assign(touch, { count: touch.count + 1, lastTouchedAt: record.sequence })
          else record.planTouches.push({ path, count: 1, lastTouchedAt: record.sequence })
        }
        return invoked || paths.length > 0
      })
    },

    async observeUserPrompt(sessionID: string, prompt: UserPrompt) {
      // 사용자가 스킬을 직접 골랐다. 그래서 호출(금지 조건)이면서 요청(필요 조건)이다.
      const requested = [...prompt.skills, ...requestedSkills(prompt.text)]
      if (requested.length === 0) return
      await update(sessionID, (record) => {
        const invoked = addTo(record.invoked, prompt.skills)
        return addTo(record.requested, requested) || invoked
      })
    },

    forget,

    /** 서버가 꺼져 있을 때 지운 세션의 키를 지운다. `isGone`이 true인 세션만 지운다. */
    sweep(isGone: (sessionID: string) => Promise<boolean>) {
      return sweepKeys(storage, KEY_PREFIX, isGone, forget)
    },

    async stateFor(sessionID: string): Promise<SkillInvocationState> {
      const record = await serial(sessionID, () => read(sessionID))
      const references = record.planTouches.toSorted((a, b) => b.count - a.count || b.lastTouchedAt - a.lastTouchedAt)
      return {
        hasInvoked: (skill) => record.invoked.includes(skill),
        hasUserRequested: (skill) => record.requested.includes(skill),
        hasPlanArtifact: () => references.length > 0,
        planArtifactReferences: () => references,
      }
    },
  }
}
