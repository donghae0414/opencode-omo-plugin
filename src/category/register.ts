import type { Plugin } from "@opencode/plugin"
import type { SessionPrompt } from "@opencode/plugin/promise/session"
import { safeHook } from "../hooks.ts"
import type { Warn } from "../hooks.ts"
import type { CategorySettings } from "../options.ts"
import { CATEGORIES, LEGACY_CATEGORY_ALIASES } from "./definitions.ts"
import type { CategoryDefinition } from "./definitions.ts"

/**
 * opencode `subagent` 도구가 새 자식 세션의 첫 프롬프트 맨 앞에 붙이는 줄이다(core/src/tool/plugin/subagent.ts).
 * 첫 프롬프트 판정은 이 opencode 문장에 의존한다. opencode가 문장을 바꾸면 category 문구가 조용히 붙지 않는다.
 * 단위 테스트는 같은 상수를 쓰므로 이 변화를 잡지 못한다. 실제 서버의 E2E E33만 잡는다.
 */
export const SPAWN_LINE = "You are a subagent spawned by another session."

/**
 * 서브에이전트 목록에 보이는 설명이다. senpi `task` 도구의 category 목록처럼 callerGuidance를 다음 줄에 한 단계 들여 쓴다.
 * opencode는 목록의 각 줄을 `- <id>: <설명>`으로 쓴다.
 */
export function categoryDescription(category: CategoryDefinition, settings?: CategorySettings): string {
  const description = settings?.description ?? category.description
  if (category.callerGuidance === undefined) return description
  return `${description}\n  ${category.callerGuidance.replaceAll("\n", "\n  ")}`
}

/** senpi `promptAppendForCategory`와 같다. 일반 문구 뒤에 설정의 `prompt_append`를 빈 줄 하나로 붙인다. */
export function categoryPromptAppend(category: CategoryDefinition, settings: CategorySettings | undefined): string {
  return settings?.promptAppend ? `${category.promptAppend}\n\n${settings.promptAppend}` : category.promptAppend
}

type CategoryContext = {
  readonly agent: Pick<Plugin.Context["agent"], "transform">
  readonly session: Pick<Plugin.Context["session"], "get" | "hook">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
}

/**
 * senpi의 category마다 opencode 서브에이전트를 하나 등록한다. 메인 에이전트는 opencode `subagent` 도구의
 * 서브에이전트 목록에서 category를 본다. 옛 이름(`deep-low`, `deep-high`)은 목록에 보이지 않는 같은 에이전트이다.
 *
 * 모델은 설정의 `categories.<이름>.model`이다. 설정이 없으면 모델을 두지 않는다. 그러면 opencode는 부모 세션의 모델을
 * 쓴다(호출의 `model` > 에이전트 모델 > 부모 세션 모델). `disable`은 에이전트를 등록하지 않고, `description`은 senpi의
 * 설명을 바꾼다. `tools`는 도구마다 허용·거부 규칙이다. opencode는 사용자의 전역 `permission`을 이 규칙 뒤에 붙인다. 그래서
 * 거부는 `permission.evaluate` 훅으로도 지킨다(src/agents/curated.ts와 같은 방법). opencode 설정의 `agents.<이름>`은 이 플러그인 뒤에
 * 적용되므로 플러그인 설정보다 우선한다.
 *
 * senpi는 category 문구를 자식의 프롬프트 뒤에 붙인다. 그래서 `prompt` 훅이 새 자식 세션의 첫 프롬프트에만 문구를 붙인다.
 * 같은 세션에 다시 보내는 프롬프트(`sessionID`로 부른 `subagent`)에는 붙이지 않는다. senpi `task_send`와 같다.
 */
export async function registerCategoryAgents(ctx: CategoryContext, settings: Readonly<Record<string, CategorySettings>>, warn: Warn) {
  const appends = new Map<string, string>()
  const aliases = Object.entries(LEGACY_CATEGORY_ALIASES)
  const denied = new Map<string, ReadonlySet<string>>()
  await ctx.agent.transform((editor) => {
    for (const category of CATEGORIES) {
      const config = settings[category.name]
      const ids = [category.name, ...aliases.filter(([, target]) => target === category.name).map(([alias]) => alias)]
      const rules = Object.entries(config?.tools ?? {})
      for (const id of ids) {
        if (config?.disable) {
          editor.remove(id)
          continue
        }
        editor.update(id, (item) => {
          item.description = categoryDescription(category, config)
          item.mode = "subagent"
          item.hidden = id !== category.name
          // opencode 설정 로더(core/src/config/plugin/agent.ts)처럼 문자열을 그대로 Model.Ref에 넣는다.
          if (config?.model) item.model = { ...config.model } as typeof item.model
          item.permissions.push(...rules.map(([action, on]) => ({ action, resource: "*", effect: on ? "allow" as const : "deny" as const })))
        })
        appends.set(id, categoryPromptAppend(category, config))
        denied.set(id, new Set(rules.filter(([, on]) => !on).map(([action]) => action)))
      }
    }
  })
  await ctx.permission.hook("evaluate", (event) => {
    if (event.effect === "deny" || event.agent === undefined || !denied.get(event.agent)?.has(event.action)) return
    event.effect = "deny"
    event.message = `The ${event.agent} agent cannot use ${event.action}.`
  })
  await ctx.session.hook("prompt", safeHook(warn, async (event: SessionPrompt) => {
    if (!event.prompt.text.startsWith(SPAWN_LINE)) return
    const session = await ctx.session.get({ sessionID: event.sessionID })
    const append = session.parentID === undefined || session.agent === undefined ? undefined : appends.get(session.agent)
    if (append !== undefined) event.prompt.text = `${event.prompt.text}\n\n${append}`
  }))
}
