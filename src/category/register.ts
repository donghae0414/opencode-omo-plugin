import type { Plugin } from "@opencode/plugin"
import type { SessionPrompt } from "@opencode/plugin/promise/session"
import type { CategorySettings } from "../options.ts"
import { CATEGORIES, LEGACY_CATEGORY_ALIASES } from "./definitions.ts"
import type { CategoryDefinition } from "./definitions.ts"

/** opencode `subagent` 도구가 새 자식 세션의 첫 프롬프트 맨 앞에 붙이는 줄이다(core/src/tool/plugin/subagent.ts). */
export const SPAWN_LINE = "You are a subagent spawned by another session."

/**
 * 서브에이전트 목록에 보이는 설명이다. senpi `task` 도구의 category 목록처럼 callerGuidance를 다음 줄에 한 단계 들여 쓴다.
 * opencode는 목록의 각 줄을 `- <id>: <설명>`으로 쓴다.
 */
export function categoryDescription(category: CategoryDefinition): string {
  if (category.callerGuidance === undefined) return category.description
  return `${category.description}\n  ${category.callerGuidance.replaceAll("\n", "\n  ")}`
}

/** senpi `promptAppendForCategory`와 같다. 일반 문구 뒤에 설정의 `prompt_append`를 빈 줄 하나로 붙인다. */
export function categoryPromptAppend(category: CategoryDefinition, settings: CategorySettings | undefined): string {
  return settings?.promptAppend ? `${category.promptAppend}\n\n${settings.promptAppend}` : category.promptAppend
}

type CategoryContext = {
  readonly agent: Pick<Plugin.Context["agent"], "transform">
  readonly session: Pick<Plugin.Context["session"], "get" | "hook">
}

/**
 * senpi의 category마다 opencode 서브에이전트를 하나 등록한다. 메인 에이전트는 opencode `subagent` 도구의
 * 서브에이전트 목록에서 category를 본다. 옛 이름(`deep-low`, `deep-high`)은 목록에 보이지 않는 같은 에이전트이다.
 *
 * 모델은 설정의 `categories.<이름>.model`이다. 설정이 없으면 모델을 두지 않는다. 그러면 opencode는 부모 세션의 모델을
 * 쓴다(호출의 `model` > 에이전트 모델 > 부모 세션 모델). 사용자의 `agents.<이름>` 설정은 opencode가 따로 적용한다.
 *
 * senpi는 category 문구를 자식의 프롬프트 뒤에 붙인다. 그래서 `prompt` 훅이 새 자식 세션의 첫 프롬프트에만 문구를 붙인다.
 * 같은 세션에 다시 보내는 프롬프트(`sessionID`로 부른 `subagent`)에는 붙이지 않는다. senpi `task_send`와 같다.
 */
export async function registerCategoryAgents(ctx: CategoryContext, settings: Readonly<Record<string, CategorySettings>>) {
  const appends = new Map<string, string>()
  const aliases = Object.entries(LEGACY_CATEGORY_ALIASES)
  await ctx.agent.transform((editor) => {
    for (const category of CATEGORIES) {
      const config = settings[category.name]
      const ids = [category.name, ...aliases.filter(([, target]) => target === category.name).map(([alias]) => alias)]
      for (const id of ids) {
        editor.update(id, (item) => {
          item.description = categoryDescription(category)
          item.mode = "subagent"
          item.hidden = id !== category.name
          // opencode 설정 로더(core/src/config/plugin/agent.ts)처럼 문자열을 그대로 Model.Ref에 넣는다.
          if (config?.model) item.model = { ...config.model } as typeof item.model
        })
        appends.set(id, categoryPromptAppend(category, config))
      }
    }
  })
  await ctx.session.hook("prompt", async (event: SessionPrompt) => {
    if (!event.prompt.text.startsWith(SPAWN_LINE)) return
    const session = await ctx.session.get({ sessionID: event.sessionID })
    const append = session.parentID === undefined || session.agent === undefined ? undefined : appends.get(session.agent)
    if (append !== undefined) event.prompt.text = `${event.prompt.text}\n\n${append}`
  })
}
