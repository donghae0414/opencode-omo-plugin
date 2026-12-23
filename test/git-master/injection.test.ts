// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GIT_MASTER_DEFAULTS, readSettings } from "../../src/options.ts"
import type { GitMasterSettings } from "../../src/options.ts"
import { readBundledSkill } from "../../src/skills/register.ts"
import { resolveGitMasterSkillAdditions, SISYPHUS_CO_AUTHOR_TRAILER, withGitMasterSettings } from "../../src/git-master/injection.ts"
import type { SkillLoader } from "../../src/workflow/engine/tools/task/types.ts"

// omo `omo-senpi/src/components/git-master/directive.test.ts`처럼 지시문의 커밋 예시를 실제 git 저장소에서 실행한다.

const repos: string[] = []
afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true })
})

const settings = (overrides: Partial<GitMasterSettings>): GitMasterSettings => ({ ...GIT_MASTER_DEFAULTS, ...overrides })

function git(repo: string, args: readonly string[]) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" })
}

function scratchRepo() {
  const repo = mkdtempSync(join(tmpdir(), "git-master-directive-"))
  repos.push(repo)
  git(repo, ["init", "-q"])
  git(repo, ["config", "user.name", "Directive Test"])
  git(repo, ["config", "user.email", "directive-test@example.invalid"])
  git(repo, ["config", "commit.gpgsign", "false"])
  writeFileSync(join(repo, "file.txt"), "content\n")
  git(repo, ["add", "file.txt"])
  return repo
}

function exampleCommand(directive: string | undefined) {
  const line = directive === undefined ? undefined : /`([^`]*\bgit\b[^`]* commit [^`]*)`/.exec(directive)?.[1]
  if (line === undefined) throw new Error("the directive has no commit example")
  return line
}

const run = (repo: string, command: string) => execFileSync("bash", ["-c", command], { cwd: repo })

test("the default git_master adds the GIT_MASTER=1 block and no attribution directive", () => {
  const additions = resolveGitMasterSkillAdditions(GIT_MASTER_DEFAULTS)
  expect(additions?.directive).toBeUndefined()
  const body = readBundledSkill("git").content
  const text = additions?.rewriteSkillText(body) ?? ""
  expect(text.startsWith("<git_env_prefix>\nRun git with `GIT_MASTER=1` in its environment for the user's git hooks: `GIT_MASTER=1 git` on a `shell` line.\n</git_env_prefix>\n\n")).toBe(true)
  expect(text.endsWith(body.replace(/^\n+/, ""))).toBe(true)
  expect(additions?.rewriteSkillText(text)).toBe(text)
})

test("an empty prefix with include_co_authored_by false adds nothing", () => {
  expect(resolveGitMasterSkillAdditions(settings({ git_env_prefix: "" }))).toBeUndefined()
})

test("with include_co_authored_by the example commit has the prefix and exactly one trailer, also after an amend", () => {
  const directive = resolveGitMasterSkillAdditions(settings({ include_co_authored_by: true }))?.directive
  const command = exampleCommand(directive)
  const repo = scratchRepo()
  run(repo, command.replace("{Commit Message}", "feat: first"))
  expect(command.startsWith("GIT_MASTER=1 git ")).toBe(true)
  expect(git(repo, ["log", "-1", "--format=%B"]).trim()).toBe(`feat: first\n\n${SISYPHUS_CO_AUTHOR_TRAILER}`)
  run(repo, command.replace(" commit ", " commit --amend ").replace("{Commit Message}", "feat: first"))
  expect(git(repo, ["log", "-1", "--format=%B"]).split(SISYPHUS_CO_AUTHOR_TRAILER).length - 1).toBe(1)
})

test("a footer with an empty prefix commits the footer and no co-author", () => {
  const additions = resolveGitMasterSkillAdditions(settings({ git_env_prefix: "", commit_footer: "Shipped with omo" }))
  const repo = scratchRepo()
  const command = exampleCommand(additions?.directive)
  run(repo, command.replace("{Commit Message}", "feat: footer only"))
  expect(command.startsWith("git commit ")).toBe(true)
  expect(git(repo, ["log", "-1", "--format=%B"]).trim()).toBe("feat: footer only\n\nShipped with omo")
  expect(additions?.rewriteSkillText("body")).toBe("body")
})

test("load_skills puts the block and the directive only into the git skill and rebuilds the prepend", () => {
  const loader: SkillLoader = (names) => {
    const skills = names.map((name) => ({ name: name === "git-master" ? "git" : name, content: `${name} body` }))
    return { prepend: "old", resolved: skills.map((skill) => skill.name), missing: [], skills }
  }
  const resolution = withGitMasterSettings(loader, settings({ include_co_authored_by: true }))(["git-master", "refactor"], "/repo")
  const [gitSkill, other] = resolution.skills ?? []
  expect(gitSkill?.content.startsWith("<git_env_prefix>")).toBe(true)
  expect(gitSkill?.content.endsWith("</commit_attribution>")).toBe(true)
  expect(other?.content).toBe("refactor body")
  expect(resolution.prepend).toContain(`<skill name="git">\n${gitSkill?.content}\n</skill>`)
  expect(withGitMasterSettings(loader, GIT_MASTER_DEFAULTS)(["refactor"], "/repo").prepend).toBe("old")
})

test("load_skills does not append a second directive to a git skill body that already has one", () => {
  const directive = resolveGitMasterSkillAdditions(settings({ include_co_authored_by: true }))?.directive ?? ""
  const loader: SkillLoader = () => ({ prepend: "", resolved: ["git"], missing: [], skills: [{ name: "git", content: `body\n\n${directive}` }] })
  const [gitSkill] = withGitMasterSettings(loader, settings({ include_co_authored_by: true }))(["git"], "/repo").skills ?? []
  expect(gitSkill?.content.split("<commit_attribution>").length).toBe(2)
  expect(gitSkill?.content.endsWith(directive)).toBe(true)
})

test("git_master defaults to the GIT_MASTER=1 prefix and no co-author, and a malformed prefix keeps the default", () => {
  const problems: string[] = []
  expect(readSettings({}, (problem) => problems.push(problem)).gitMaster).toEqual({
    commit_footer: false, include_co_authored_by: false, git_env_prefix: "GIT_MASTER=1",
  })
  const accepted = ["", "GIT_MASTER=1", "GIT_MASTER=1 OMO_AGENT=x", "A=", "_X=a-b_c"]
  const rejected = ["GIT_MASTER=1;", "GIT_MASTER=1; rm -rf /", "GIT_MASTER='1'", "GIT_MASTER=1  OMO=2", " GIT_MASTER=1", "1X=1", "GIT_MASTER",
    "GIT_MASTER=$(id)", "GIT_MASTER=a.b"]
  for (const prefix of accepted) expect(readSettings({ git_master: { git_env_prefix: prefix } }, () => {}).gitMaster.git_env_prefix).toBe(prefix)
  for (const prefix of rejected) expect(readSettings({ git_master: { git_env_prefix: prefix } }, (problem) => problems.push(problem)).gitMaster.git_env_prefix).toBe("GIT_MASTER=1")
  expect(problems).toHaveLength(rejected.length)
  expect(problems[0]).toBe('option "git_master.git_env_prefix" must be empty or shell-safe env assignments like "GIT_MASTER=1"')
})
