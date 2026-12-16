// omo 원본 omo-senpi `components/memory/palace/generator.ts:1-132`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: 플러그인의 identity 경로, git 저장소, 투영 함수를 쓴다.
import { chmod, mkdir, writeFile } from "../core/fs/resilient"
import { join } from "node:path"

import { GitMemoryRepo } from "../core/git"
import { renderExternalProjection } from "../core/compile/external-projection"

import type { MemoryIdentityContext } from "../context"
import {
  collectCore,
  collectExternal,
  collectHistory,
  collectReflection,
  type PalaceCoreEntry,
  type PalaceExternalEntry,
  type PalaceHistory,
  type PalaceReflection,
} from "./collectors"
import { collectPeople, type PalacePeople, type PalacePeopleOptions } from "./people"
import { PALACE_DATA_PLACEHOLDER, PALACE_PEOPLE_PANEL, PALACE_PEOPLE_TAB, PALACE_TEMPLATE } from "./template"

const VIEWER_DIR_MODE = 0o700
const VIEWER_FILE_MODE = 0o600
const DEFAULT_OUTCOME_LIMIT = 10
/** `memory.people` 기본값이다. 명령은 설정에서 읽은 값을 넘긴다. */
const DEFAULT_PEOPLE_OPTIONS: PalacePeopleOptions = {
  enabled: true,
  limits: { maxEntries: 40, maxEntryChars: 200 },
}

export interface PalaceMetadata {
  readonly identity: string
  readonly headSha: string | null
  readonly recompiledAt: string
}

export interface PalaceData {
  readonly metadata: PalaceMetadata
  readonly core: { readonly entries: readonly PalaceCoreEntry[] }
  readonly external: { readonly entries: readonly PalaceExternalEntry[]; readonly tree: string }
  readonly history: PalaceHistory
  readonly reflection: PalaceReflection
  /** `memory.people.enabled`가 false이면 데이터와 패널이 없다. */
  readonly people?: PalacePeople
}

export interface GeneratePalaceOptions {
  readonly now?: () => Date
  readonly outcomeLimit?: number
  readonly people?: PalacePeopleOptions
}

export interface GeneratePalaceResult {
  readonly path: string
  readonly data: PalaceData
}

export async function generatePalaceHtml(
  context: MemoryIdentityContext,
  options: GeneratePalaceOptions = {},
): Promise<GeneratePalaceResult> {
  const generatedAt = (options.now ?? (() => new Date()))()
  const data = await collectPalaceData(context, {
    generatedAt,
    outcomeLimit: options.outcomeLimit ?? DEFAULT_OUTCOME_LIMIT,
    ...(options.people === undefined ? {} : { people: options.people }),
  })
  const html = renderPalaceHtml(data)

  const viewersDir = context.identityPaths.viewers
  await mkdir(viewersDir, { recursive: true, mode: VIEWER_DIR_MODE })
  await chmod(viewersDir, VIEWER_DIR_MODE)

  const path = join(viewersDir, `palace-${fileTimestamp(generatedAt)}.html`)
  await writeFile(path, html, { encoding: "utf8", mode: VIEWER_FILE_MODE })
  await chmod(path, VIEWER_FILE_MODE)
  return { path, data }
}

export async function collectPalaceData(
  context: MemoryIdentityContext,
  options: {
    readonly generatedAt: Date
    readonly outcomeLimit: number
    readonly people?: PalacePeopleOptions
  },
): Promise<PalaceData> {
  const repo = new GitMemoryRepo({ dir: context.identityPaths.repo, agentId: context.identity })
  const head = await repo.head().catch(() => null)
  const peopleOptions = options.people ?? DEFAULT_PEOPLE_OPTIONS
  const [core, external, history, reflection, people] = await Promise.all([
    collectCore(repo, head),
    collectExternal(repo, head),
    collectHistory(repo),
    collectReflection(context.identityPaths, { limit: options.outcomeLimit }),
    collectPeople(repo, head, peopleOptions),
  ])
  return {
    metadata: {
      identity: context.identity,
      headSha: head,
      recompiledAt: options.generatedAt.toISOString(),
    },
    core: { entries: core },
    external: { entries: external, tree: renderExternalProjection(external.map((entry) => entry.path)) },
    history,
    reflection,
    ...(people === undefined ? {} : { people }),
  }
}

export function renderPalaceHtml(data: PalaceData): string {
  return PALACE_TEMPLATE.replace(PALACE_DATA_PLACEHOLDER, () => encodePalaceData(data))
    .replace(PALACE_PEOPLE_TAB, () => (data.people === undefined ? "" : PALACE_PEOPLE_TAB))
    .replace(PALACE_PEOPLE_PANEL, () => (data.people === undefined ? "" : PALACE_PEOPLE_PANEL))
}

/** 인라인 JSON에서 스크립트를 닫는 문자와 줄 구분자를 이스케이프한다. */
export function encodePalaceData(data: PalaceData): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

function fileTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-")
}
