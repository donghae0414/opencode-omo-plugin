// omo packages/senpi-task/src/tools/task/{skills,checked-project-skills}.ts와 skills-loader-core의
// skill-provenance.ts, checked-skill-read.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
// allow: SIZE_OK — 검색 순서, 출처, 링크 검사, 검사한 파일 읽기가 스킬 스냅샷의 한 파일 경계이다.
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, join, resolve, sep } from "node:path"
import { userHomeDir } from "../../../../memory/core/identity/home-directory"
import type { LoadedSkill, SkillLoader, SkillResolution } from "./types"

type SkillProvenance = {
  readonly kind: "project-auto" | "user" | "host"
  readonly projectRoot: string
  readonly userRoots: readonly string[]
  readonly userFiles: readonly string[]
}

function detectWorktreePath(directory: string): string | undefined {
  let current = resolve(directory)
  for (;;) {
    if (existsSync(join(current, ".git"))) return current
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

function readCatalogSkill(
  name: string,
  catalog: NonNullable<FsSkillLoaderOptions["catalog"]>,
  scope: SkillDiscovery,
): LoadedSkill | undefined {
  if (!/^[a-z0-9-]+$/.test(name)) return undefined
  const item = catalog.find((skill) => skill.id === name || skill.name === name)
  if (item === undefined) return undefined
  const provenance = skillProvenance(item.path, { ...scope.provenance, kind: "host" })
  try {
    return readSkillFile(name, item.path, provenance)
  } catch (error) {
    if (!(error instanceof Error)) throw error
    scope.rejected.push({ name, reason: error.message })
    return undefined
  }
}

export type FsSkillLoaderOptions = {
  readonly homeDir?: string
  readonly agentDir?: string
  readonly extraDirs?: readonly string[]
  readonly catalog?: readonly { readonly id: string; readonly name: string; readonly path: string }[]
  /**
   * omo#15455: false under the engine's `contextFiles.agentDirOnly`: no `~/.agents/skills`, and the ancestor
   * `.agents/skills` walk stops below the home directory. Default true.
   */
  readonly includeHomeSkills?: boolean
}

// v1 load_skills contract: wrap each resolved SKILL.md in a named block and place it before the
// prompt. Empty input leaves the prompt untouched.
export function buildSkillPrepend(skills: readonly LoadedSkill[], prompt: string): string {
  if (skills.length === 0) return prompt
  const block = skills
    .map((skill) => {
      if (skill.location === undefined) return `<skill name="${skill.name}">\n${skill.content}\n</skill>`
      return [
        `<skill name="${skill.name}" location="${skill.location}">`,
        `References are relative to ${dirname(skill.location)}.`,
        "",
        skill.content,
        "</skill>",
      ].join("\n")
    })
    .join("\n\n")
  return `${block}\n\n${prompt}`
}

function ancestorAgentSkillDirs(cwd: string, stopBefore: string | undefined): readonly string[] {
  const dirs: string[] = []
  let current = resolve(cwd)
  while (true) {
    if (current === stopBefore) return dirs
    dirs.push(join(current, ".agents", "skills"))
    if (existsSync(join(current, ".git"))) return dirs
    const parent = dirname(current)
    if (parent === current) return dirs
    current = parent
  }
}

function uniqueDirs(dirs: readonly string[]): readonly string[] {
  return [...new Set(dirs.map((dir) => resolve(dir)))]
}

function searchDirs(
  cwd: string,
  home: string,
  agentDir: string,
  extraDirs: readonly string[],
  includeHomeSkills: boolean,
): readonly string[] {
  return uniqueDirs([
    join(cwd, ".senpi", "skills"),
    ...ancestorAgentSkillDirs(cwd, includeHomeSkills ? undefined : resolve(home)),
    join(cwd, ".pi", "skills"),
    join(agentDir, "skills"),
    ...(includeHomeSkills ? [join(home, ".agents", "skills")] : []),
    ...extraDirs,
  ])
}

function skillBody(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n")
  if (!normalized.startsWith("---\n")) return raw
  const closing = normalized.indexOf("\n---", 4)
  if (closing < 0) return raw
  return normalized
    .slice(closing + 4)
    .replace(/^\n/, "")
    .trim()
}

function readSkillFile(name: string, path: string, provenance: SkillProvenance): LoadedSkill {
  return {
    name,
    content: skillBody(readSkillFileChecked(path, provenance)),
    location: path,
  }
}

function blockedSkillName(path: string): string {
  return basename(path) === "SKILL.md" ? basename(dirname(path)) : basename(path, ".md")
}

function directSkill(name: string, dir: string, provenance: SkillProvenance): LoadedSkill | undefined {
  if (provenance.kind === "project-auto" && existsSync(join(dir, "SKILL.md"))) return undefined
  const candidates = [join(dir, name, "SKILL.md"), join(dir, `${name}.md`)]
  const path = candidates.find(existsSync)
  return path === undefined ? undefined : readSkillFile(name, path, provenance)
}

function discoveredSkill(
  name: string,
  dir: string,
  provenance: SkillProvenance,
  projectCache: Map<string, CheckedProjectSkills>,
): LoadedSkill | undefined {
  if (!existsSync(dir)) return undefined
  let discovery = projectCache.get(dir)
  if (!discovery) {
    discovery = readCheckedSkills(dir, provenance)
    projectCache.set(dir, discovery)
  }
  const skill = discovery.skills.get(name)
  // Only a blocked link that belongs to the requested skill explains its absence; another skill's link
  // would name the wrong file, so an unrelated miss stays "missing" (#10693 review L1).
  const blocked = skill
    ? undefined
    : discovery.blocked.find((error) => blockedSkillName(error.path) === name)
  if (blocked) throw blocked
  const failed = skill ? undefined : discovery.errors.find((entry) => blockedSkillName(entry.path) === name)
  if (failed) throw failed.error
  return skill
}

type SkillDiscovery = {
  readonly provenance: Omit<SkillProvenance, "kind">
  readonly rejected: { readonly name: string; readonly reason: string }[]
  readonly checked: Map<string, CheckedProjectSkills>
}

function readSkill(name: string, dirs: readonly string[], scope: SkillDiscovery): LoadedSkill | undefined {
  if (!/^[a-z0-9-]+$/.test(name)) return undefined
  for (const dir of dirs) {
    const provenance = skillProvenance(dir, {
      ...scope.provenance,
      kind: scope.provenance.userRoots.includes(dir) ? "user" : "project-auto",
    })
    try {
      if (existsSync(dir)) checkSkillPath(dir, provenance, true)
      const skill =
        directSkill(name, dir, provenance) ?? discoveredSkill(name, dir, provenance, scope.checked)
      if (skill !== undefined) return skill
    } catch (error) {
      if (!(error instanceof Error)) throw error
      scope.rejected.push({ name, reason: error.message })
    }
  }
  return undefined
}

// Filesystem-backed loader. Searches project `.senpi/skills`, `~/.senpi/agent/skills`, then any extra
// dirs (the omo-senpi plugin skills path is injected by the component). Missing names never fail.
export function createFsSkillLoader(options: FsSkillLoaderOptions = {}): SkillLoader {
  const home = options.homeDir ?? userHomeDir()
  const agentDir = options.agentDir ?? join(home, ".senpi", "agent")
  const extraDirs = options.extraDirs ?? []
  const includeHomeSkills = options.includeHomeSkills ?? true
  return (names, cwd): SkillResolution => {
    const dirs = searchDirs(cwd, home, agentDir, extraDirs, includeHomeSkills)
    const skills: LoadedSkill[] = []
    const missing: string[] = []
    const rejected: { name: string; reason: string }[] = []
    const userDirs = uniqueDirs([
      join(agentDir, "skills"),
      ...(includeHomeSkills ? [join(home, ".agents", "skills")] : []),
      ...extraDirs,
    ])
    const projectRoot = detectWorktreePath(cwd) ?? resolve(cwd)
    const catalog = options.catalog ?? []
    // opencode가 프로젝트 밖에서 등록한 파일만 신뢰한다. 프로젝트 링크 자체를 허용 목록에 넣지 않는다.
    const userFiles = catalog.map((item) => item.path).filter((path) => !spelledInsideProject(resolve(path), projectRoot))
    const scope: SkillDiscovery = { provenance: { projectRoot, userRoots: userDirs, userFiles }, rejected, checked: new Map() }
    const read = (name: string): LoadedSkill | undefined => readSkill(name, dirs, scope) ?? readCatalogSkill(name, catalog, scope)
    for (const name of names) {
      const canonicalName = name === "git-master" ? "git" : name
      const skill = read(name) ?? (canonicalName === name ? undefined : read(canonicalName))
      if (skill === undefined && !rejected.some((entry) => entry.name === name)) missing.push(name)
      else if (skill !== undefined) skills.push(skill)
    }
    return {
      prepend: buildSkillPrepend(skills, ""),
      resolved: skills.map((skill) => skill.name),
      missing,
      skills,
      rejected: rejected.filter((entry) => !skills.some((skill) => skill.name === entry.name)),
    }
  }
}

function pathIsInside(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
}

function spelledInsideProject(path: string, root: string): boolean {
  if (pathIsInside(path, root)) return true
  // Compare ancestors, not the resolved skill path: /tmp and case aliases can
  // spell the project root differently without making its escaping links trusted.
  try {
    const canonicalRoot = realpathSync.native(root)
    let prefix = dirname(path)
    while (true) {
      try {
        if (realpathSync.native(prefix) === canonicalRoot) return true
      } catch (error) {
        if (!(error instanceof Error)) throw error
      }
      const parent = dirname(prefix)
      if (parent === prefix) return false
      prefix = parent
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return false
  }
}

function skillProvenance(path: string, supplied: SkillProvenance): SkillProvenance {
  const kind = supplied.kind === "host" && spelledInsideProject(resolve(path), resolve(supplied.projectRoot))
    ? "project-auto" : supplied.kind
  return { ...supplied, kind }
}

function userAllowedPaths(provenance: SkillProvenance): { roots: string[]; files: string[] } {
  const roots: string[] = []
  const files: string[] = []
  function walk(path: string, ancestry: ReadonlySet<string>, sourceRoot = false): void {
    try {
      const canonical = realpathSync.native(path)
      if (!statSync(canonical).isDirectory()) {
        files.push(canonical)
        return
      }
      roots.push(canonical)
      if (ancestry.has(canonical)) return
      if (!sourceRoot && (existsSync(join(path, "SKILL.md")) || existsSync(join(path, `${basename(path)}.md`)))) return
      const next = new Set([...ancestry, canonical])
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue
        if (entry.isDirectory() || entry.isSymbolicLink()) walk(join(path, entry.name), next)
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error
    }
  }
  for (const root of provenance.userRoots) walk(root, new Set(), true)
  for (const file of provenance.userFiles) {
    try {
      files.push(realpathSync.native(file))
    } catch (error) {
      if (!(error instanceof Error)) throw error
    }
  }
  return { roots: [...new Set(roots)], files: [...new Set(files)] }
}

function shortPath(path: string): string {
  return pathIsInside(path, userHomeDir()) ? `~${path.slice(userHomeDir().length)}` : path
}

class SkillLinkBlockedError extends Error {
  readonly path: string
  constructor(path: string, target: string) {
    super(
      `Blocked skill link outside the project: ${shortPath(path)} -> ${shortPath(target)}. Add the target folder to your user skills settings to allow it.`,
    )
    this.name = "SkillLinkBlockedError"
    this.path = path
  }
}

function checkSkillPath(path: string, provenance: SkillProvenance, directory = false): string {
  const canonical = realpathSync.native(path)
  if (provenance.kind !== "project-auto") return canonical
  const project = realpathSync.native(provenance.projectRoot)
  if (pathIsInside(canonical, project)) return canonical
  const allowed = userAllowedPaths(provenance)
  if (
    allowed.roots.some((root) => pathIsInside(canonical, root)) ||
    allowed.files.includes(canonical) ||
    (directory && allowed.files.some((file) => pathIsInside(file, canonical)))
  )
    return canonical
  throw new SkillLinkBlockedError(path, canonical)
}

/**
 * Containment assumes the filesystem is stable during loading. Descriptor identity
 * detects some concurrent replacements, not ancestor-directory swaps.
 */
function readSkillFileChecked(path: string, provenance: SkillProvenance): string {
  if (provenance.kind !== "project-auto") return readFileSync(path, "utf8")
  const canonical = checkSkillPath(path, provenance)
  let descriptor: number | undefined
  try {
    // Pin the authorized file without following links before opening it. Windows has no O_NOFOLLOW and a
    // post-open stat follows a swapped-in link to the descriptor's own target, so only this catches a swap (#10693).
    const expected = lstatSync(canonical)
    if (!expected.isFile()) {
      const code = expected.isDirectory() ? "EISDIR" : "EINVAL"
      throw Object.assign(new Error(`${code}: expected a skill file, '${path}'`), { code, path })
    }
    descriptor = openSync(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const opened = fstatSync(descriptor)
    if (
      !opened.isFile() ||
      opened.dev !== expected.dev ||
      opened.ino !== expected.ino ||
      lstatSync(canonical).isSymbolicLink()
    ) {
      checkSkillPath(path, provenance)
      throw Object.assign(new Error(`ESTALE: skill file changed during read, '${path}'`), { code: "ESTALE", path })
    }
    return readFileSync(descriptor, "utf8")
  } catch (error) {
    if (error instanceof SkillLinkBlockedError) throw error
    // An O_NOFOLLOW failure may be a real escape after replacement; ordinary I/O
    // errors keep their original errno instead of becoming a security warning.
    try {
      checkSkillPath(path, provenance)
    } catch (current) {
      if (current instanceof SkillLinkBlockedError) throw current
    }
    throw error
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

type CheckedProjectSkills = {
  readonly skills: ReadonlyMap<string, LoadedSkill>
  readonly blocked: readonly SkillLinkBlockedError[]
  readonly errors: readonly { path: string; error: Error }[]
}

function readCheckedSkills(dir: string, provenance: SkillProvenance): CheckedProjectSkills {
  const skills = new Map<string, LoadedSkill>()
  const blocked: SkillLinkBlockedError[] = []
  const errors: { path: string; error: Error }[] = []
  function walk(path: string, ancestry: ReadonlySet<string>, root = false, markdown = false): void {
    try {
      const canonical = checkSkillPath(path, provenance, true)
      if (statSync(canonical).isDirectory()) {
        if (ancestry.has(canonical)) return
        const next = new Set([...ancestry, canonical])
        const entries = readdirSync(path, { withFileTypes: true })
        if (entries.some((entry) => entry.name === "SKILL.md" && !entry.isDirectory())) {
          walk(join(path, "SKILL.md"), next)
          return
        }
        for (const entry of entries) {
          if (entry.name.startsWith(".") || entry.name === "node_modules") continue
          if (entry.isDirectory() || entry.isSymbolicLink() || (root && entry.name.endsWith(".md"))) {
            walk(join(path, entry.name), next, false, root)
          }
        }
      } else if (basename(path) === "SKILL.md" || (markdown && path.endsWith(".md"))) {
        const raw = readSkillFileChecked(path, provenance)
        const heading = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)?.[1]
        const name = /^name:\s*["']?([a-z0-9-]+)["']?\s*$/m.exec(heading ?? "")?.[1] ?? blockedSkillName(path)
        if (!skills.has(name)) skills.set(name, { name, content: skillBody(raw), location: path })
      }
    } catch (error) {
      if (error instanceof SkillLinkBlockedError) blocked.push(error)
      else {
        if (!(error instanceof Error)) throw error
        errors.push({ path, error })
      }
    }
  }
  if (existsSync(dir)) walk(dir, new Set(), true)
  return { skills, blocked, errors }
}
