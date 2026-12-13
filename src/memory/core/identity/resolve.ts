// Memory identity resolution: named agent profiles plus a deterministic
// project-derived "auto" identity.
//
// opencode-omo-plugin: the legacy ASCII slug directory rule (chooseDirectory) is left out, because the
// ~/.opencode-omo/memory root never held a legacy directory, and the memory root is an argument instead of the
// OMO_MEMORY_HOME environment variable.
//
// Every resolved id is "<safe-slug>-<sha256-8>" of the identity source
// (trimmed explicit value, or the normalized project root path for auto),
// so hostile inputs can never escape the layout root and two inputs that
// sanitize to the same slug still map to distinct directories.
//
// `resolveAutoIdentity` is the one entry point for the auto identity: with
// the opt-in `"git"` mode (`memory.auto_identity`), a linked git worktree's
// cwd is first mapped onto the main working tree (see ./git-layout), so every
// worktree of one clone resolves the main checkout's identity. Callers that
// honor that setting use it directly; `resolveMemoryIdentity` keeps the
// path-derived auto identity for an auto agent value.

import { createHash } from "node:crypto"
import { basename, resolve as resolvePath } from "node:path"
import { resolveLinkedWorktreeSource, type GitLayoutProbe } from "./git-layout"
import { buildIdentityPaths, defaultMemoryRoot, type MemoryIdentityPaths } from "./layout"

export const AUTO_AGENT_VALUE = "auto"
export const AUTO_IDENTITY_MODES = ["path", "git"] as const
export type AutoIdentityMode = (typeof AUTO_IDENTITY_MODES)[number]
export const FALLBACK_SLUG = "agent"
export const MAX_SLUG_LENGTH = 40
export const SHORT_HASH_LENGTH = 8

export interface MemoryIdentity {
  id: string
  safeSlug: string
  paths: MemoryIdentityPaths
}

export interface DirectoryProbe {
  /** Reads the git layout in `"git"` mode; the synchronous filesystem probe when absent. */
  readonly gitLayout?: GitLayoutProbe
}

const defaultDirectoryProbe: DirectoryProbe = {}

interface SlugIdentity {
  readonly id: string
  readonly safeSlug: string
}

export function shortHash(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex").slice(0, SHORT_HASH_LENGTH)
}

function foldLatin(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
}

export function sanitizeToSlug(input: string): string {
  const dashed = foldLatin(input)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .normalize("NFC")
  const collapsed = dashed.replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "")
  const capped = Array.from(collapsed).slice(0, MAX_SLUG_LENGTH).join("").replace(/-+$/g, "")
  return capped === "" ? FALLBACK_SLUG : capped
}

export function isAutoAgentValue(configAgentValue: string | null | undefined): boolean {
  if (configAgentValue === null || configAgentValue === undefined) return true
  const trimmed = configAgentValue.trim()
  return trimmed === "" || trimmed === AUTO_AGENT_VALUE
}

function derive(hashSource: string, slugSource: string): SlugIdentity {
  const safeSlug = sanitizeToSlug(slugSource)
  return { id: `${safeSlug}-${shortHash(hashSource)}`, safeSlug }
}

function deriveAutoId(cwd: string, mode: AutoIdentityMode, gitLayout: GitLayoutProbe | undefined): SlugIdentity {
  if (mode === "git") {
    const linked = resolveLinkedWorktreeSource(cwd, gitLayout)
    if (linked !== undefined) return derive(linked.hashSource, linked.slugSource)
  }
  const normalizedRoot = resolvePath(cwd)
  return derive(normalizedRoot, basename(normalizedRoot))
}

function deriveExplicitId(trimmedValue: string): SlugIdentity {
  return derive(trimmedValue, trimmedValue)
}

function assertCwd(cwd: string, caller: string): void {
  if (typeof cwd !== "string" || cwd.trim() === "") {
    throw new TypeError(`${caller}: cwd must be a non-empty path string`)
  }
}

function toIdentity(derived: SlugIdentity, memoryRoot: string): MemoryIdentity {
  return { id: derived.id, safeSlug: derived.safeSlug, paths: buildIdentityPaths(memoryRoot, derived.id) }
}

export function resolveAutoIdentity(
  cwd: string,
  memoryRoot: string = defaultMemoryRoot(),
  mode: AutoIdentityMode = "path",
  probe: DirectoryProbe = defaultDirectoryProbe,
): MemoryIdentity {
  assertCwd(cwd, "resolveAutoIdentity")
  return toIdentity(deriveAutoId(cwd, mode, probe.gitLayout), memoryRoot)
}

export function resolveMemoryIdentity(
  configAgentValue: string | null | undefined,
  cwd: string,
  memoryRoot: string = defaultMemoryRoot(),
  probe: DirectoryProbe = defaultDirectoryProbe,
): MemoryIdentity {
  assertCwd(cwd, "resolveMemoryIdentity")
  const trimmed = typeof configAgentValue === "string" ? configAgentValue.trim() : ""
  if (trimmed === "" || trimmed === AUTO_AGENT_VALUE) return resolveAutoIdentity(cwd, memoryRoot, "path", probe)
  return toIdentity(deriveExplicitId(trimmed), memoryRoot)
}
