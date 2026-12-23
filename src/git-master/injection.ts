// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent(커밋 5579848571)의 git 스킬 설정 주입이다.
// - `skills-loader-core/src/features/opencode-skill-loader/git-master-template-injection.ts`: 지시문(`buildGitAttributionDirective`),
//   환경 접두어 블록(`insertGitEnvPrefixBlock`), co-author trailer.
// - `omo-senpi/src/components/git-master/directive.ts`, `skill-content.ts`: 기본 꼬리말, 스킬 문구에 더할 것(`resolveGitMasterSkillAdditions`).
// - `omo-senpi/src/components/task/task-skill-loader.ts`: `load_skills`의 git 스킬에 같은 것을 더하는 로더(`withGitMasterSettings`).
// 수정(X5): 환경 접두어 블록은 셸 줄의 형식 하나만 쓴다. 이 하네스에는 js 셀의 `Bun.$` 도우미가 없다. senpi처럼 셸 형식은 언제나 unix
// (`VAR=value git`)이다.
import type { GitMasterSettings } from "../options.ts"
import { resolveSkillAlias } from "../skills/register.ts"
import { buildSkillPrepend } from "../workflow/engine/tools/task/skills"
import type { SkillLoader } from "../workflow/engine/tools/task/types"

const FRONTMATTER_PATTERN = /^---\r?\n[\s\S]*?\r?\n---\r?\n/

export const GIT_SKILL_NAME = "git"
export const GIT_ENV_PREFIX_OPEN_TAG = "<git_env_prefix>"
export const COMMIT_ATTRIBUTION_OPEN_TAG = "<commit_attribution>"

/** omo `directive.ts`의 `DEFAULT_COMMIT_FOOTER`이다. `commit_footer: true`이면 이 문장을 쓴다. */
export const DEFAULT_COMMIT_FOOTER = "Ultraworked with [omo](https://github.com/code-yeongyu/oh-my-openagent)"

/** `include_co_authored_by`가 켜져 있으면 git 스킬이 쓰는 모든 커밋에 붙는 co-author이다. */
export const SISYPHUS_CO_AUTHOR_TRAILER = "Co-authored-by: sisyphus-dev-ai <sisyphus-dev-ai@users.noreply.github.com>"

/**
 * `addIfDifferent`이면 git이 trailer를 한 번만 둔다. 메시지에 trailer가 이미 있으면(amend, 다시 쓴 커밋) 두 번째를 붙이지 않는다.
 * squash는 `--trailer` 없이 메시지를 합치므로 두 개가 남는다. 그래서 지시문은 squash 뒤에 한 번 다시 쓰라고 한다.
 */
const DEDUP_TRAILER_GIT_OPTION = "-c trailer.ifexists=addIfDifferent"

/** omo `isGitSkillName`(`git-skill-metadata.ts`)이다. 옛 이름 `git-master`도 git 스킬이다. */
export function isGitSkillName(name: string): boolean {
  return resolveSkillAlias(name.toLowerCase()) === GIT_SKILL_NAME
}

/** `"VAR=value VAR2=value2"`를 키와 값으로 나눈다. 값은 이미 검사한 셸 안전 형식이다(`src/options.ts`). */
export function parseBashEnvPrefix(prefix: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const pair of prefix.trim().split(/\s+/)) {
    const eqIndex = pair.indexOf("=")
    if (eqIndex === -1) continue
    result[pair.slice(0, eqIndex)] = pair.slice(eqIndex + 1)
  }
  return result
}

function buildAttributedCommitExample(commandPrefix: string, footerText: string | undefined, includeCoAuthor: boolean): string {
  return [
    commandPrefix === "" ? "git" : `${commandPrefix} git`,
    ...(includeCoAuthor ? [DEDUP_TRAILER_GIT_OPTION] : []),
    'commit -m "{Commit Message}"',
    ...(footerText === undefined ? [] : [`-m "${footerText}"`]),
    ...(includeCoAuthor ? [`--trailer "${SISYPHUS_CO_AUTHOR_TRAILER}"`] : []),
  ].join(" ")
}

/**
 * 커밋 attribution 지시문이다. `include_co_authored_by`는 `Co-authored-by` trailer이고 `commit_footer`는 본문 꼬리말이다(`true`이면
 * `defaultFooter`). author와 committer는 사용자의 git identity 그대로이다. 둘 다 꺼져 있으면 `undefined`이다.
 */
export function buildGitAttributionDirective(
  settings: Pick<GitMasterSettings, "commit_footer" | "include_co_authored_by">,
  commandPrefix: string,
  defaultFooter: string,
): string | undefined {
  const footerText =
    settings.commit_footer === false ? undefined : typeof settings.commit_footer === "string" ? settings.commit_footer : defaultFooter
  const includeCoAuthor = settings.include_co_authored_by
  if (footerText === undefined && !includeCoAuthor) return undefined
  const example = `\`${buildAttributedCommitExample(commandPrefix, footerText, includeCoAuthor)}\``
  const footerClause = footerText === undefined ? "" : ` and ends its body with ${footerText}`
  const sentence = includeCoAuthor
    ? `Every commit you create carries \`${SISYPHUS_CO_AUTHOR_TRAILER}\` exactly once${footerClause}: ${example}. After a squash, amend once with a fresh \`-m\` so one copy remains.`
    : `Every commit you create ends its body with ${footerText} and carries no Co-authored-by trailer: ${example}.`
  return [COMMIT_ATTRIBUTION_OPEN_TAG, sentence, "</commit_attribution>"].join("\n")
}

// 수정(X5): omo 블록은 `Bun.$` 도우미의 `.env(...)` 형식과 `tool.bash` 줄 형식을 둘 다 적는다. 이 하네스는 `shell` 줄 형식만 적는다.
function buildGitEnvPrefixBlock(gitEnvPrefix: string): string {
  return [
    GIT_ENV_PREFIX_OPEN_TAG,
    `Run git with \`${gitEnvPrefix}\` in its environment for the user's git hooks: \`${gitEnvPrefix} git\` on a \`shell\` line.`,
    "</git_env_prefix>",
  ].join("\n")
}

/** omo처럼 블록은 frontmatter 뒤, 본문 앞에 온다. 블록이 이미 있으면 바꾸지 않는다. */
export function insertGitEnvPrefixBlock(text: string, gitEnvPrefix: string): string {
  if (text.includes(GIT_ENV_PREFIX_OPEN_TAG)) return text
  const frontmatter = FRONTMATTER_PATTERN.exec(text)?.[0] ?? ""
  return `${frontmatter}${buildGitEnvPrefixBlock(gitEnvPrefix)}\n\n${text.slice(frontmatter.length).replace(/^\n+/, "")}`
}

export type GitMasterSkillAdditions = {
  readonly rewriteSkillText: (text: string) => string
  readonly directive: string | undefined
}

/** omo `resolveGitMasterSkillAdditions`이다. 접두어가 비고 지시문도 없으면 더할 것이 없다. */
export function resolveGitMasterSkillAdditions(settings: GitMasterSettings): GitMasterSkillAdditions | undefined {
  const gitEnvPrefix = settings.git_env_prefix
  const directive = buildGitAttributionDirective(settings, gitEnvPrefix, DEFAULT_COMMIT_FOOTER)
  if (gitEnvPrefix === "" && directive === undefined) return undefined
  return {
    rewriteSkillText: gitEnvPrefix === "" ? (text) => text : (text) => insertGitEnvPrefixBlock(text, gitEnvPrefix),
    directive,
  }
}

export function carriesAttributionDirective(texts: readonly string[]): boolean {
  return texts.some((text) => text.includes(COMMIT_ATTRIBUTION_OPEN_TAG))
}

/** omo `withGitMasterSettings`이다. `load_skills`가 실은 git 스킬 본문에 접두어 블록을 넣고 지시문을 붙인 뒤 prepend를 다시 만든다. */
export function withGitMasterSettings(loader: SkillLoader, settings: GitMasterSettings): SkillLoader {
  return (names, cwd) => {
    const resolution = loader(names, cwd)
    const resolvedSkills = resolution.skills ?? []
    if (!resolvedSkills.some((skill) => isGitSkillName(skill.name))) return resolution
    const additions = resolveGitMasterSkillAdditions(settings)
    if (additions === undefined) return resolution
    const skills = resolvedSkills.map((skill) => {
      if (!isGitSkillName(skill.name)) return skill
      const content = additions.rewriteSkillText(skill.content)
      const appendDirective = additions.directive !== undefined && !carriesAttributionDirective([skill.content])
      return { ...skill, content: appendDirective ? `${content}\n\n${additions.directive}` : content }
    })
    return { ...resolution, skills, prepend: buildSkillPrepend(skills, "") }
  }
}
