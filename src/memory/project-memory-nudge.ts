// senpi omo-senpi `components/memory/project-memory-nudge.ts`(oh-my-openagent 3be31222a0) 중 recall corpus 부분을 옮겼다.
// 바꾼 점(오너 결정 Q6):
// - 옮긴 것: 손댄 프로젝트의 corpus 목록(`recallCorpora`), 한정 경로의 읽을 파일(`sourceFor`), 두 corpus를 합친 안정 배열
//   (`withProjectDocuments`), 프로젝트 수 상한. omo `createProjectMemoryScope`의 같은 이름 함수와 같은 로직이다.
// - 옮기지 않은 것: 손댄 파일에서 프로젝트를 찾는 resolver(`createProjectIdentityResolver`), 읽기 허가(`project-memory-grants`),
//   tool_result nudge, compaction과 shutdown 정리. 이것은 묶음 6(resolver와 grant)의 범위이다.
// - 그래서 손댄 프로젝트 목록은 omo처럼 scope가 tool 결과에서 만들지 않고 `touched` 포트로 받는다. 묶음 6 전에는 연결 코드가 이
//   포트를 만들지 않으므로 실제 프로젝트 입력은 꺼져 있다. `memory.project_scope`도 그때까지 효력이 없다.
// - omo는 세션의 recall 스위치를 세션마다 한 번 읽는다. 여기서는 `touched` 포트를 만드는 쪽(묶음 6)이 그 스위치를 본다.
import { join } from "node:path"

import { GitMemoryRepo } from "./core/git/repo"
import { parseProjectMemoryPath } from "./core/recall/project-corpus"
import type { RecallCorpusCache, RecallDocument } from "./core/recall/provider"
import type { ProjectRecallCorpus } from "./project-recall-seats"

export const PROJECT_MEMORY_RECALL_MAX_PROJECTS = 3

/** 세션이 손댄 프로젝트 하나이다. omo `ProjectIdentity`와 scope의 `touchedPaths` 중 recall이 읽는 값만 둔다. */
export interface TouchedProject {
  readonly identityId: string
  /** 그 프로젝트 memory의 git 저장소 디렉터리이다(omo `identity.paths.repo`). */
  readonly repo: string
  /** 손댄 파일을 프로젝트 루트에서 본 경로이다. 그 파일에 대한 노트가 맞을 수 있게 한다. */
  readonly touchedPath?: string
}

export interface ProjectRecallCorporaOptions {
  readonly corpusCache: RecallCorpusCache
  /** 최근에 손댄 것이 먼저인 프로젝트 목록이다(omo `touchedMostRecentFirst`). */
  readonly touched: (sessionId: string) => readonly TouchedProject[]
}

export interface ProjectRecallCorpora {
  recallCorpora(sessionId: string): Promise<readonly ProjectRecallCorpus[]>
  sourceFor(sessionId: string, path: string): string | undefined
  forget(sessionId: string): void
}

export function createProjectRecallCorpora(options: ProjectRecallCorporaOptions): ProjectRecallCorpora {
  const corporaBySession = new Map<string, { readonly key: string; readonly list: readonly ProjectRecallCorpus[] }>()

  async function corpusOf(project: TouchedProject) {
    return await options.corpusCache.load(new GitMemoryRepo({ dir: project.repo, agentId: project.identityId }))
  }

  // Rank the original cached arrays: persistence seeds and observes terms on these exact documents.
  async function recallCorpora(sessionId: string): Promise<readonly ProjectRecallCorpus[]> {
    const projects = options.touched(sessionId).slice(0, PROJECT_MEMORY_RECALL_MAX_PROJECTS)
    if (projects.length === 0) return []
    const list = await Promise.all(
      projects.map(async (project) => {
        const corpus = await corpusOf(project)
        return {
          identityId: project.identityId,
          revision: corpus.revision,
          documents: corpus.documents,
          ...(project.touchedPath === undefined ? {} : { touchedPath: project.touchedPath }),
        }
      }),
    )
    const key = projects
      .map((project, index) => `${project.identityId}@${list[index]?.revision}:${list[index]?.touchedPath ?? ""}`)
      .join("\0")
    const cached = corporaBySession.get(sessionId)
    if (cached?.key === key) return cached.list
    const created = { key, list: list.map(({ revision: _revision, ...corpus }) => corpus) }
    corporaBySession.set(sessionId, created)
    return created.list
  }

  function sourceFor(sessionId: string, path: string): string | undefined {
    const parsed = parseProjectMemoryPath(path)
    if (parsed === undefined) return undefined
    const project = options.touched(sessionId).find((entry) => entry.identityId === parsed.identityId)
    return project === undefined ? undefined : join(project.repo, parsed.path)
  }

  return {
    recallCorpora,
    sourceFor,
    forget: (sessionId) => void corporaBySession.delete(sessionId),
  }
}

const mergedCorpora = new WeakMap<
  readonly RecallDocument[],
  WeakMap<readonly RecallDocument[], readonly RecallDocument[]>
>()

/** The session's own notes plus its touched projects', as one stable array per pair of inputs (the recall memos are keyed on it). */
export function withProjectDocuments(
  own: readonly RecallDocument[],
  projects: readonly RecallDocument[],
): readonly RecallDocument[] {
  if (projects.length === 0) return own
  let byProjects = mergedCorpora.get(own)
  if (byProjects === undefined) {
    byProjects = new WeakMap()
    mergedCorpora.set(own, byProjects)
  }
  const cached = byProjects.get(projects)
  if (cached !== undefined) return cached
  const merged = [...own, ...projects]
  byProjects.set(projects, merged)
  return merged
}
