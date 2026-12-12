// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent 커밋 428ec99350의 packages/omo-senpi/src/components/task/skill-invocation-tracker.ts의
// 세션 상태와 관찰 규칙을 옮겼다.
// 수정: senpi `tool_result` 이벤트 대신 opencode 도구 `execute.after` 훅의 결과를 받는다. senpi `apply_patch`의 `input`은
// opencode `patch`의 `patchText`이다. 스킬 로드는 SKILL.md 읽기 외에 opencode `skill` 도구(`id`)도 센다.
// senpi `/skill:<이름>`과 펼친 `<skill name="...">` 블록은 opencode 프롬프트의 스킬 첨부(`prompt.skills`)이다.
//
// 세 관찰 경로는 신뢰 수준이 달라서 따로 둔다.
// - invoked: 스킬 로드와 사용자 스킬 첨부이다. 금지 조건(ulw-execute)에만 쓴다. 필요 조건에는 쓰지 않는다.
// - user-requested: 사용자 입력에서 스킬을 요청한 것이다. 주입된 <ultrawork-mode>, <system-reminder> 블록은 먼저 지운다.
//   그래서 ulw-plan을 언급만 하는 지시문은 게이트를 열지 않는다. 스킬 이름(`ulw-plan`, `ulw plan`)과 "코딩 전에 계획을 세워 달라"는
//   사용자 자신의 말 두 가지를 센다.
// - plan artifact: 성공한 read, write, edit 호출의 경로가 `.omo/plans/*.md`(어느 루트이든)이거나, patch 본문이 그 경로를
//   건드린 것이다. 경로별로 횟수와 순번을 센다. 역슬래시는 슬래시로 바꾸고, 루트가 다른 경로는 따로 센다.

import type { PlanArtifactReference, SkillInvocationState } from "./guard.ts"

type PlanTouch = { count: number; lastTouchedAt: number }

type SessionRecord = {
  readonly invoked: Set<string>
  readonly requested: Set<string>
  readonly planTouches: Map<string, PlanTouch>
}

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
const PLAN_ARTIFACT_PATH_PATTERN = /(^|[\\/])\.omo[\\/]plans[\\/][^\\/]+\.md$/i
const PLAN_ARTIFACT_PATCH_PATTERN = /\.omo[\\/]plans[\\/][^\s"'`]+\.md/gi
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

/** 세션별 plan 게이트 상태이다. 관찰 함수는 이미 걸러진 입력만 받는다. 어떤 입력을 넣을지는 훅 등록 쪽이 정한다. */
export function createPlanGateTracker() {
  const sessions = new Map<string, SessionRecord>()
  let planTouchSequence = 0

  const record = (sessionID: string) => {
    let existing = sessions.get(sessionID)
    if (!existing) {
      existing = { invoked: new Set(), requested: new Set(), planTouches: new Map() }
      sessions.set(sessionID, existing)
    }
    return existing
  }

  return {
    observeToolCall(sessionID: string, call: ToolCall) {
      const skill = skillLoaded(call)
      if (skill) record(sessionID).invoked.add(skill)
      for (const path of planArtifactPathsTouched(call)) {
        planTouchSequence += 1
        const touches = record(sessionID).planTouches
        touches.set(path, { count: (touches.get(path)?.count ?? 0) + 1, lastTouchedAt: planTouchSequence })
      }
    },

    observeUserPrompt(sessionID: string, prompt: UserPrompt) {
      // 사용자가 스킬을 직접 골랐다. 그래서 호출(금지 조건)이면서 요청(필요 조건)이다.
      for (const skill of prompt.skills) {
        record(sessionID).invoked.add(skill)
        record(sessionID).requested.add(skill)
      }
      const visible = stripInjectedBlocks(prompt.text)
      for (const [skill, pattern] of Object.entries(USER_REQUEST_PATTERNS)) {
        if (pattern.test(visible)) record(sessionID).requested.add(skill)
      }
      if (OWN_WORDS_PLAN_REQUEST_PATTERNS.some((pattern) => pattern.test(visible))) record(sessionID).requested.add("ulw-plan")
    },

    forget(sessionID: string) {
      sessions.delete(sessionID)
    },

    stateFor(sessionID: string): SkillInvocationState {
      return {
        hasInvoked: (skill) => sessions.get(sessionID)?.invoked.has(skill) ?? false,
        hasUserRequested: (skill) => sessions.get(sessionID)?.requested.has(skill) ?? false,
        hasPlanArtifact: () => (sessions.get(sessionID)?.planTouches.size ?? 0) > 0,
        planArtifactReferences: (): readonly PlanArtifactReference[] =>
          [...(sessions.get(sessionID)?.planTouches ?? [])]
            .map(([path, touch]) => ({ path, count: touch.count, lastTouchedAt: touch.lastTouchedAt }))
            .sort((a, b) => b.count - a.count || b.lastTouchedAt - a.lastTouchedAt),
      }
    },
  }
}
