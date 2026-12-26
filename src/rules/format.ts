// senpi builtin/rules/rules/formatter.ts, truncator.ts(fd94da8ccd)에서 옮겼다. 블록 형식, 자르기, 전체 상한은 원본과 같다.
import {
  PROJECT_RULES_END_MARKER,
  PROJECT_RULES_HEADING,
  PROJECT_RULES_REGION_END_MARKER,
  PROJECT_RULES_REGION_START_MARKER,
  PROJECT_RULES_START_MARKER,
  TRUNCATION_NOTICE,
} from "./constants.ts"
import type { LoadedRule, RulesSettings } from "./types.ts"

type Limits = Pick<RulesSettings, "maxRuleChars" | "maxResultChars">
type TruncatedRule = { readonly path: string; readonly body: string }

/** 시스템 프롬프트 뒤에 붙는 정적 블록이다. senpi처럼 `\n\n`으로 시작한다. 한 규칙도 상한 안에 들지 않으면 빈 문자열이다. */
export function formatStaticBlock(rules: readonly LoadedRule[], limits: Limits): string {
  return withinBudget(rules, limits, (truncated) => {
    const body = neutralizeMarkers(`${PROJECT_RULES_HEADING}\n${truncated.map(formatRule).join("\n\n")}`)
    const envelope = `${PROJECT_RULES_START_MARKER}\n${body}\n${PROJECT_RULES_END_MARKER}`
    return `\n\n${PROJECT_RULES_REGION_START_MARKER}\n${envelope}\n${PROJECT_RULES_REGION_END_MARKER}`
  })
}

/** 도구 결과 뒤에 붙는 동적 블록이다. `target`은 cwd 기준의 대상 경로이다. */
export function formatDynamicBlock(rules: readonly LoadedRule[], target: string, limits: Limits): string {
  return withinBudget(rules, limits, (truncated) =>
    `\n\nAdditional project instructions matched for ${target}:\n\n${truncated.map(formatRule).join("\n\n")}`)
}

function formatRule(rule: TruncatedRule): string {
  return `Instructions from: ${rule.path}\n${rule.body}`
}

/** 머리말과 구분자까지 `maxResultChars` 안에 들도록 본문 예산을 줄이면서 다시 만든다. */
function withinBudget(rules: readonly LoadedRule[], limits: Limits, render: (rules: readonly TruncatedRule[]) => string): string {
  let budget = limits.maxResultChars
  while (budget > 0 && rules.length > 0) {
    const truncated = truncateRules(rules, limits.maxRuleChars, budget)
    if (truncated.length === 0) return ""
    const block = render(truncated)
    const overflow = block.length - limits.maxResultChars
    if (overflow <= 0) return block
    budget = Math.max(0, budget - overflow)
  }
  return ""
}

function truncateRules(rules: readonly LoadedRule[], maxRuleChars: number, budget: number): TruncatedRule[] {
  const truncated: TruncatedRule[] = []
  let remaining = budget
  for (const rule of rules) {
    const body = truncateBody(rule.body, maxRuleChars, rule.relativePath)
    if (remaining >= body.length) {
      truncated.push({ path: rule.path, body })
      remaining -= body.length
      continue
    }
    const notice = truncationNotice(rule.relativePath)
    if (remaining <= notice.length) break
    const cut = `${body.slice(0, safeSliceEnd(body, remaining - notice.length))}${notice}`
    truncated.push({ path: rule.path, body: cut })
    remaining -= cut.length
  }
  return truncated
}

function truncateBody(body: string, maxChars: number, relativePath: string): string {
  if (body.length <= maxChars) return body
  const notice = truncationNotice(relativePath)
  if (maxChars < notice.length) return notice
  return `${body.slice(0, safeSliceEnd(body, maxChars - notice.length))}${notice}`
}

// senpi#8542: 문자열 치환 값은 `$&` 등을 펼치므로 함수로 넣는다.
function truncationNotice(relativePath: string): string {
  return TRUNCATION_NOTICE.replace("{path}", () => relativePath)
}

/** 자르는 자리가 surrogate pair 가운데이면 한 글자 앞에서 자른다. */
function safeSliceEnd(body: string, end: number): number {
  if (end <= 0) return 0
  const last = body.charCodeAt(end - 1)
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end
}

/** 규칙 안의 표시 문자열이 블록 구조를 깨지 않게 `&lt;…&gt;` 형식으로 바꾼다. */
function neutralizeMarkers(text: string): string {
  return text
    .replaceAll(PROJECT_RULES_REGION_START_MARKER, "&lt;!--senpi:project-rules:1:start--&gt;")
    .replaceAll(PROJECT_RULES_REGION_END_MARKER, "&lt;!--senpi:project-rules:1:end--&gt;")
    .replaceAll(PROJECT_RULES_START_MARKER, "&lt;project_rules&gt;")
    .replaceAll(PROJECT_RULES_END_MARKER, "&lt;/project_rules&gt;")
}
