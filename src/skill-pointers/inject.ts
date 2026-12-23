import type { Plugin } from "@opencode/plugin"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"
import { isUserTopLevelSession } from "../internal-session.ts"
import { bundledSkillPath } from "../skills/register.ts"
import { matchedSkillPointerNames, skillPointerBlocks } from "./pointers.ts"
import type { SkillPointerName } from "./pointers.ts"

/** 사용자 메시지 메타데이터의 키이다. 값은 그 메시지 바로 앞에 넣을 포인터 블록의 배열이다. */
export const SKILL_POINTERS_MARK = "omo.skillPointers"

type MarkerContext = {
  readonly session: Pick<Plugin.Context["session"], "get">
  readonly skill: Pick<Plugin.Context["skill"], "list">
  readonly location: { readonly directory: string }
}

// opencode의 skill 도구 결과와 사용자가 첨부한 스킬은 `<skill_content name="...">` 블록이다(omo의 펼친 `<skill name="...">` 블록).
const expandedSkillBlock = (name: SkillPointerName) => new RegExp(`<skill_content\\s+name="${name}"`, "i")

/**
 * prompt 훅이다. 최상위 세션의 사용자 프롬프트가 스킬 이름을 말하면, 그 메시지가 받을 포인터 블록을 메타데이터에 남긴다.
 * ultrawork 표시와 같이 자식 세션과 플러그인의 내부 작업 세션에는 남기지 않는다(omo는 위임 세션에 넣지 않는다).
 * 블록은 프롬프트 때 정한다. omo도 입력 이벤트 때 숨긴 스킬과 가려진 스킬을 보고 문구를 정한다(`bundledSkillReference`).
 */
export function createSkillPointerMarker(ctx: MarkerContext) {
  return async (event: SessionPrompt) => {
    const text = event.prompt.text
    if (matchedSkillPointerNames(text).length === 0) return
    if (!isUserTopLevelSession(await ctx.session.get({ sessionID: event.sessionID }))) return
    const listed = (await ctx.skill.list({ location: { directory: ctx.location.directory } })).data
    const attached = new Set((event.prompt.skills ?? []).map((skill) => String(skill.id)))
    const blocks = skillPointerBlocks(text, {
      sessionID: event.sessionID,
      loaded: (name) => attached.has(name) || expandedSkillBlock(name).test(text),
      // omo `bundledSkillReference`: 숨긴 스킬이나 같은 이름의 다른 스킬이 가린 스킬은 이름 대신 번들 파일 경로로 가리킨다.
      reference: (name) => {
        const path = bundledSkillPath(name)
        return listed.some((skill) => skill.id === name && skill.path === path) ? `the built-in \`${name}\` skill` : path
      },
    })
    if (blocks.length === 0) return
    event.metadata = { ...event.metadata, [SKILL_POINTERS_MARK]: blocks }
  }
}

/**
 * context 훅이다. 요청의 활성 기록에서 표시된 사용자 메시지마다 그 바로 앞에 포인터 블록을 숨은 사용자 메시지로 넣는다.
 * omo는 입력 때 숨은 custom 메시지(`display: false`)를 보내고 그 메시지는 사용자 메시지 앞에 기록에 남는다. 이 훅은 같은 위치에
 * 요청마다 넣는다. 압축이 표시된 메시지를 요약으로 바꾸면 그 포인터도 함께 없어진다. ultrawork 주입 뒤에 등록한다. 그래서 같은
 * 메시지가 두 가지를 받으면 omo의 컴포넌트 순서처럼 지시문, 포인터, 사용자 메시지 순서가 된다.
 */
export function injectSkillPointers(event: SessionContext) {
  for (let index = 0; index < event.messages.length; index++) {
    const blocks = event.messages[index]!.metadata?.[SKILL_POINTERS_MARK]
    if (!Array.isArray(blocks)) continue
    const texts = blocks.filter((block): block is string => typeof block === "string")
    event.messages.splice(index, 0, ...texts.map((text) => ({ role: "user" as const, content: [{ type: "text" as const, text }] })))
    index += texts.length
  }
}
