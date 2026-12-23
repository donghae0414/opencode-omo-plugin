// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent packages/omo-senpi/src/components/skill-pointers/index.ts, pointer-text.ts (커밋 e702578).
// 수정: 대상은 mass-ulw, ulw-plan, ulw-loop 셋뿐이다(ulw-research, omo-relay, 동반 스킬은 뺐다). 키워드 패턴, 바인딩 형식, 문구는
// 원문 그대로이다. 다른 점은 eval 셀이 Code Mode `execute` 프로그램이고(mass-ulw 스킬 이식과 같은 대응), ulw-loop 문장의
// SDK 호출이 `ulw_loop` 도구 호출이고 상태 경로가 `.opencode-omo/ulw-loop`인 것이다.
// 가리기 규칙과 식별자 경계는 `src/ultrawork/classify.ts`의 것을 쓴다(omo도 ultrawork와 같은 파일을 쓴다). 주석을 한국어로 옮겼다.
import { NOT_AFTER_IDENTIFIER, NOT_BEFORE_PATH, NOT_INTO_IDENTIFIER, stripQuotedRegions } from "../ultrawork/classify.ts"
import { normalizeUlwLoopSessionId } from "../ulw-loop/engine/paths.ts"

export type SkillPointerName = "mass-ulw" | "ulw-plan" | "ulw-loop"

type SkillPointerTarget = {
  readonly skillName: SkillPointerName
  readonly pattern: RegExp
  readonly instruction: string
  readonly extra?: (sessionScope: string | null) => string
  // 바인딩 대상은 사용자가 정말 원했는지 모델에게 묻지 않고 모드에 들어간다. 바인딩은 정해진 요청 형식(`bindingForms`)에서만
  // 일어난다. 다른 모든 언급(스킬에 관한 서술이나 질문, 전달된 보고, 일반 단어 별칭 `meth`)은 조건부 포인터를 받는다.
  readonly bindingPattern?: RegExp
}

// 따옴표 구간을 가린 뒤 패턴은 따로 맞춘다. 그래서 겹치는 언급은 모두 포인터를 받는다("mass ulw-loop"는 mass-ulw와
// ulw-loop 포인터를 받고, 같은 텍스트로 ultrawork도 무장한다). 각 패턴은 `skillNamePattern`으로 감싼다. 그래서 더 긴
// 식별자나 경로 안의 이름은 맞지 않는다. `[\s-]*`는 띄어 쓴 형태, 하이픈 형태, 붙여 쓴 형태를 모두 받는다.
//
// "ulw" 글자가 없는 mass 별칭(`mulw`, `meth`)과 뒤집은 형태(`ulw mass`)는 각 스킬 패턴이 맞출 `ulw <skill>`을 남기지 않는다.
const MASS_ALIAS = String.raw`(?:mass[\s-]*ulw|ulw[\s-]*mass|mulw|meth)`
// 바인딩 형식은 이것뿐이다. 바인딩을 놓치면 사용자가 프롬프트를 다시 쓰면 된다. 잘못 바인딩하면 이름만 읽은 세션이 workflow를
// 실행하게 된다(전달된 레인 보고가 그랬다, omo #10822).
//   (a) 스킬의 슬래시 명령이 프롬프트를 연다: "/mass-ulw ...", "/mulw ...";
//   (b) 프롬프트의 첫 단어가 정해진 동사이고 키워드가 바로 뒤에 오며, 프롬프트가 거기서 끝나거나 연결어로 이어진다:
//       "run mass ulw on the flaky suite". 한국어 형식은 키워드가 먼저 오고 동사가 바로 뒤에서 문장을 끝낸다:
//       "mass ulw 돌려줘", "mass ulw로 써줘".
// 그 밖의 모든 것(키워드로 시작하는 문장, 서술, 질문)은 조건부 포인터를 받는다. 요청 앞에는 이미지·붙여 넣기 자리표시자만
// 올 수 있다. 가린 인용이나 전달은 오지 않는다.
const BIND_LEAD = String.raw`^\s*(?:\[(?:Image|Pasted text)\b[^\]\n]*\]\s*)*`
const BIND_VERB = String.raw`(?:run|start|use|do|execute)`
// 키워드 뒤 어디에든 `?`가 있으면 질문이다. 그래서 바인딩하지 않는다("use mass ulw. Is that the right choice?"). URL 안의 `?`는
// 이 검사 전에 가린다. 가린 구간(붙여 넣은 URL)은 바로 뒤에 와도 된다. 한국어·일본어 IME의 전각 물음표(U+FF1F)도 센다.
const NO_QUESTION = String.raw`(?![\s\S]*[?\uFF1F])`
// 키워드 뒤의 `.`은 문장을 끝내야 한다: "run mass ulw.ts again"은 스킬이 아니라 파일 이름이다.
const BIND_FOLLOW = String.raw`(?=\s*(?:$|[,!:;\n\0]|\.(?:\s|$)|(?:to|on|for|with|and|now|here)\b))${NO_QUESTION}`
// 한국어 형식은 요청 어미 하나가 문장을 끝내야 한다. 질문("돌려도 돼?"), 과거나 서술 어미("돌렸어", "했는데", "하니")는 요청이 아니다.
const KOREAN_VERB = String.raw`\s*(?:(?:으로|로|를|을)\s*)?(?:돌려줘|실행해줘|써줘|해줘|돌려|실행해)(?=\s*(?:[.!\n]|$))${NO_QUESTION}`
const bindingForms = (command: string, keyword: string): RegExp =>
  new RegExp(
    [
      // omo의 skill-commands는 맨 "/mass-ulw"를 "/skill:mass-ulw"로 바꾼다. 그래서 두 형태를 모두 센다.
      String.raw`${BIND_LEAD}\/(?:skill:)?${command}(?=\s|$)${NO_QUESTION}`,
      String.raw`${BIND_LEAD}${BIND_VERB}\s+${keyword}${BIND_FOLLOW}`,
      String.raw`${BIND_LEAD}${keyword}${KOREAN_VERB}`,
    ].join("|"),
    "i",
  )
const MASS_KEYWORD = String.raw`(?:mass[\s-]*ulw|ulw[\s-]*mass|mulw)`
// 스킬 이름은 독립된 단어일 때만 요청이다. 더 긴 식별자의 조각(`mass-ulw-refactor`, `senpi-ulw-loop`)이나 경로·파일 이름의 일부
// (`.omo/ulw-plan/`)는 아니다.
const skillNamePattern = (body: string): RegExp =>
  new RegExp(String.raw`${NOT_AFTER_IDENTIFIER}\b${body}\b${NOT_INTO_IDENTIFIER}${NOT_BEFORE_PATH}`, "i")

// omo는 ulw-loop를 eval SDK로 싣는다. 이 플러그인은 같은 작업을 `ulw_loop` 도구로 싣는다(오너 결정 L1). 도구는 부른 세션에 묶이므로
// 경로는 정보일 뿐이다. 모델에게 이 세션의 상태가 어디 있는지 알린다.
function ulwLoopToolSentence(sessionScope: string | null): string {
  const base = " Drive every ulw-loop operation through the `ulw_loop` tool: ulw_loop({ operation, args }); never spawn a CLI."
  if (sessionScope === null) return base
  return `${base} This session's state lives under .opencode-omo/ulw-loop/${sessionScope}/.`
}

const TARGETS: readonly SkillPointerTarget[] = [
  {
    skillName: "mass-ulw",
    pattern: skillNamePattern(MASS_ALIAS),
    instruction:
      "dispatch each phase's dependency-ordered lanes as one run of the workflow tool composed in a Code Mode `execute` program, start a new run per phase rather than one graph for the whole job, and when a ulw-loop or ulw-execute contract is active let it own the goal",
    // 끝의 합성 형태 "... mass ulw research"도 mass-ulw를 부른다.
    bindingPattern: bindingForms(String.raw`(?:mass-ulw|mulw)`, String.raw`${MASS_KEYWORD}(?:[\s-]*research)?`),
  },
  {
    skillName: "ulw-plan",
    pattern: skillNamePattern(String.raw`ulw[\s-]*plan`),
    instruction: "run the explore-first planning workflow and produce one decision-complete work plan",
  },
  {
    skillName: "ulw-loop",
    pattern: skillNamePattern(String.raw`ulw[\s-]*loop`),
    instruction: "run the goal-driven ultrawork loop with evidence-bound execution",
    extra: ulwLoopToolSentence,
  },
]

/** 가린 뒤의 텍스트에서 이름이 나온 스킬이다. 표 순서이다. */
export function matchedSkillPointerNames(text: string): SkillPointerName[] {
  const visible = stripQuotedRegions(text)
  return TARGETS.filter((target) => target.pattern.test(visible) || target.bindingPattern?.test(visible) === true).map(
    (target) => target.skillName,
  )
}

/**
 * 프롬프트가 받을 포인터 블록이다. `loaded`는 이 프롬프트가 이미 본문을 싣는 스킬이다(omo의 `/skill:` 명령과 펼친 스킬 블록).
 * 그런 스킬은 조건부 포인터를 받지 않는다. 바인딩 대상은 예외이다. mode 블록은 스킬 본문에 없기 때문이다.
 * `hiddenPath`는 스킬 목록에서 이름으로 부를 수 없는 번들 스킬(숨긴 스킬, 같은 이름의 다른 스킬이 가린 스킬)의 SKILL.md 경로이다
 * (omo `bundledSkillReference`). 부를 수 있으면 `undefined`이다.
 */
export function skillPointerBlocks(
  text: string,
  input: {
    readonly sessionID: string
    readonly loaded: (name: SkillPointerName) => boolean
    readonly hiddenPath: (name: SkillPointerName) => string | undefined
  },
): string[] {
  const visible = stripQuotedRegions(text)
  const binds = (target: SkillPointerTarget) => target.bindingPattern?.test(visible) === true
  const sessionScope = normalizeUlwLoopSessionId(input.sessionID)
  return TARGETS.filter((target) => target.pattern.test(visible) || binds(target))
    .filter((target) => binds(target) || !input.loaded(target.skillName))
    .map((target) =>
      binds(target)
        ? skillMode(target, sessionScope, input.hiddenPath(target.skillName))
        : skillPointer(target, sessionScope, input.hiddenPath(target.skillName)))
}

// omo는 스킬을 read 도구로 읽는다. opencode는 이름으로 스킬을 skill 도구로만 불러온다(오너 결정 d72). skill 도구가 부를 수 없는
// 스킬(숨김, 가려짐)은 omo 원문처럼 파일 경로를 read 도구로 읽는다.
const loadSkill = (name: SkillPointerName) => `load the built-in \`${name}\` skill with the skill tool`

// 키워드는 언급을 증명할 뿐이고 workflow 실행 요청을 증명하지 않는다.
function skillPointer(target: SkillPointerTarget, sessionScope: string | null, hiddenPath: string | undefined): string {
  const extra = target.extra?.(sessionScope) ?? ""
  const load = hiddenPath === undefined ? loadSkill(target.skillName) : `read ${hiddenPath} with the read tool`
  return `<omo-${target.skillName}-pointer>This message mentions ${target.skillName}. If the user of this session is asking to run ${target.skillName}, ${load} and follow it: ${target.instruction}. If ${target.skillName} is only being discussed, quoted, or relayed from another session, ignore this pointer.${extra}</omo-${target.skillName}-pointer>`
}

// 바인딩 형식(`bindingForms`)이 가리기, 전달, 부정, 식별자, 자식 세션 거르기를 지난 텍스트에서만 온다. 그래서 블록은 모드를
// 정해진 것으로 말하고, 처음 읽을 것과 실행 형태를 말한다.
function skillMode(target: SkillPointerTarget, sessionScope: string | null, hiddenPath: string | undefined): string {
  const extra = target.extra?.(sessionScope) ?? ""
  const tag = `omo-${target.skillName}-mode`
  const mass = target.skillName === "mass-ulw"
  // skill 도구는 본문만 싣는다. 그래서 references/planning.md는 두 번째 단계에서 read 도구로 읽는다.
  const reads = hiddenPath === undefined
    ? mass ? `${loadSkill(target.skillName)}, then read its references/planning.md in full with the read tool` : loadSkill(target.skillName)
    : `read ${mass ? `${hiddenPath} and its references/planning.md` : hiddenPath} in full with the read tool`
  const dispatch = mass
    ? " The work runs as workflow runs started from a Code Mode `execute` program, their nodes executing in dependency-ordered waves; doing the job inline, or through one-off task spawns in place of workflow runs, does not satisfy this request. Where the ultrawork directive's general delegation guidance differs, this mode decides how lanes are dispatched."
    : ""
  return `<${tag}>The user of this session invoked ${target.skillName} in their own words, so this turn runs in ${target.skillName} mode. This is binding: the block is produced only for the skill's slash command or a prompt that opens with a request to run it. Before any other tool call this turn, ${reads}, then follow the skill: ${target.instruction}.${dispatch}${extra}</${tag}>`
}
