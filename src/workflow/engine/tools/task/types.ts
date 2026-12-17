// omo packages/senpi-task/src/tools/task/types.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.

export type LoadedSkill = {
  readonly name: string
  readonly content: string
  readonly location?: string
}

// v1 load_skills contract: resolve named skills to SKILL.md content and expose a ready-to-prepend
// block plus which names resolved vs went missing (missing names never fail the spawn).
export type SkillResolution = {
  readonly rejected?: readonly { readonly name: string; readonly reason: string }[]
  readonly prepend: string
  readonly resolved: readonly string[]
  readonly missing: readonly string[]
  readonly skills?: readonly LoadedSkill[]
}

export type SkillLoader = (names: readonly string[], cwd: string) => SkillResolution
