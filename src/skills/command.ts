// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent 커밋 5579848571의 packages/omo-senpi/src/components/skill-commands/.
// 수정: omo는 입력 이벤트에서 `/<번들 스킬> args`를 `/skill:<스킬> args`로 바꾼다. 그래서 입력은 사람이 친 것으로 남는다.
// opencode에는 `/skill:` 입력 문법이 없고, 스킬은 프롬프트의 `skills` 첨부이다. 그래서 명령이 같은 세션에 인자 텍스트와
// 그 스킬 첨부를 담은 프롬프트를 보낸다. opencode 내장 명령(core/src/plugin/command.ts)과 같은 방법이다.
// 이 프롬프트는 사용자 최상위 세션의 프롬프트이므로 plan 게이트는 이것을 사용자의 스킬 요청으로 센다.
// 명령은 스킬 문구가 쓰는 `/ulw-plan`과 `/ulw-execute` 두 개만 등록한다(오너 결정).
// omo에서 `disabled_skills`나 `enabled_skills`가 숨긴 스킬은 `skill:<스킬>` 명령이 없어서 bare 명령이 `unavailable`이다
// (`bare-skill-command.ts`). 그래서 숨긴 스킬의 명령은 등록하지 않는다.
import type { Plugin } from "@opencode/plugin"
import { bundledSkillListed, readBundledSkill } from "./register.ts"
import type { SkillFilter } from "./register.ts"

export const SKILL_COMMANDS = ["ulw-plan", "ulw-execute"] as const

type Session = Pick<Plugin.Context["session"], "prompt">
type SkillAttachment = NonNullable<Parameters<Session["prompt"]>[0]["skills"]>[number]

export function registerSkillCommands(command: Pick<Plugin.Context["command"], "transform">, session: Session, filter: SkillFilter) {
  const skills = SKILL_COMMANDS.filter((id) => bundledSkillListed(filter, id)).map(readBundledSkill)
  return command.transform((editor) => {
    for (const skill of skills) {
      editor.add({
        name: skill.id,
        description: skill.description,
        async execute({ sessionID, prompt, delivery }) {
          const attached = (prompt.skills ?? []).filter((item) => item.id !== skill.id)
          await session.prompt({
            ...prompt,
            sessionID,
            skills: [...attached, { id: skill.id } as SkillAttachment],
            delivery,
          })
        },
      })
    }
  })
}
