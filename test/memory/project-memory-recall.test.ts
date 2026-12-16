// senpi omo-senpi `components/memory/project-memory-recall.test.ts`(oh-my-openagent 3be31222a0)의 recall corpus 사례를 옮겼다.
// 바꾼 점(오너 결정 Q6):
// - omo는 `createProjectMemoryScope`가 tool_result에서 손댄 프로젝트를 찾는다(resolver, 읽기 허가). 그것은 묶음 6이다. 여기서는
//   손댄 프로젝트 목록을 `createProjectRecallCorpora`의 `touched` 포트로 직접 준다. 저장소는 `resolveMemoryIdentity`와
//   `OMO_MEMORY_HOME` 대신 임시 memory 루트 아래에 직접 만든다(플러그인에는 memory 루트 덮어쓰기가 없음).
// - 옮기지 않은 사례: 손대지 않은 프로젝트, 작업 트리 밖 프로젝트, recall 스위치(모두 resolver와 scope의 판단, 묶음 6), kibitzer memory
//   도구의 읽기와 검색, kibitzer delivery의 출처 기록(kibitzer 노드의 범위). 출처 사례는 `sourceFor`와 렌더 부분만 옮겼다.
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { GitMemoryRepo } from "../../src/memory/core/git/repo"
import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import { RECALL_TERM_STORE_NAME } from "../../src/memory/core/recall/bm25-persist"
import { RecallLedger } from "../../src/memory/core/recall/ledger"
import { PROJECT_MEMORY_PATH_PREFIX } from "../../src/memory/core/recall/project-corpus"
import { RecallCorpusCache, recallTermIndex } from "../../src/memory/core/recall/provider"
import { renderNudgeBlock } from "../../src/memory/core/recall/render"
import { createProjectRecallCorpora, type TouchedProject } from "../../src/memory/project-memory-nudge"
import { loadRecallStoreRuntime } from "../../src/memory/recall-store-runtime-loader"
import { createMemoryRecallWiring, createSharedRecallCorpusCache } from "../../src/memory/recall-wiring"
import { rmSyncEfaultTolerant } from "./teardown.test-support"
import { assistantMessage, fakeSessions, memorySettings, userMessage, type SessionMessage } from "./recall-wiring.test-support"

const roots: string[] = []
const caches: RecallCorpusCache[] = []
const SESSION = "session-project-recall"

afterEach(async () => {
  await Promise.all(caches.splice(0).map((cache) => cache.settled()))
  for (const root of roots.splice(0))
    rmSyncEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

function git(cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`)
}

function commitNotes(repo: string, notes: Record<string, { description: string; body: string }>): void {
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q")
  for (const [path, note] of Object.entries(notes)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), `---\ndescription: ${note.description}\n---\n${note.body}\n`)
  }
  git(repo, "add", "-A")
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "seed")
}

function world(options: { large?: boolean } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "project-memory-recall-")))
  roots.push(root)
  const memoryRoot = join(root, "memory")
  const ownPaths = buildIdentityPaths(memoryRoot, "workspace-1234abcd")
  commitNotes(ownPaths.repo, {
    "notes/own.md": { description: "workspace conventions", body: "Use bun for scripts." },
  })
  const childPaths = buildIdentityPaths(memoryRoot, "billing-1234abcd")
  const childIdentity = { id: "billing-1234abcd", paths: childPaths }
  commitNotes(childPaths.repo, {
    ...(options.large
      ? Object.fromEntries(
          Array.from({ length: 220 }, (_, i) => [
            `notes/filler-${i}.md`,
            { description: `garden plants ${i}`, body: `garden plants sunlight ${i}` },
          ]),
        )
      : {}),
    "reference/invoices.md": {
      description: "How billing invoices are reconciled",
      body: "Reconcile invoices nightly against the ledger.",
    },
  })
  const own = { identity: "workspace-1234abcd", identityPaths: ownPaths, durableRoot: ownPaths.root }
  const logs: Array<{ level: string; message: string; details?: unknown }> = []
  const logger = {
    info: (message: string, details?: unknown) => void logs.push({ level: "info", message, details }),
    warn: (message: string, details?: unknown) => void logs.push({ level: "warn", message, details }),
    error: (message: string, details?: unknown) => void logs.push({ level: "error", message, details }),
  }
  const cache = createSharedRecallCorpusCache(logger)
  caches.push(cache)
  const touched: TouchedProject[] = []
  const scope = createProjectRecallCorpora({ corpusCache: cache, touched: () => touched })
  const sessions = fakeSessions()
  const recall = createMemoryRecallWiring({
    resolveContext: (sessionId) => (sessionId === SESSION ? own : undefined),
    resolveSettings: () => memorySettings(),
    env: {},
    session: sessions.reader,
    corpusCache: cache,
    projectCorpora: scope.recallCorpora,
    projectSource: scope.sourceFor,
  })
  /** omo `touch(path)`이다. 묶음 6의 resolver가 할 일을 테스트가 대신한다. */
  const touch = (touchedPath: string) => {
    touched.splice(0, touched.length, { identityId: childIdentity.id, repo: childPaths.repo, touchedPath })
  }
  const collect = (messages: readonly SessionMessage[] = ASK) => {
    sessions.set(messages, SESSION)
    return recall.collectCandidates(SESSION)
  }
  const childPath = `${PROJECT_MEMORY_PATH_PREFIX}${childIdentity.id}/reference/invoices.md`
  return { scope, recall, touch, collect, own, childIdentity, childPath, cache, logs }
}

const ASK = [userMessage("u1", "how do we reconcile invoices")]

describe("project memory in Kibitzer recall (#10044)", () => {
  test("#given a large touched project #when recall repeats and a cold cache loads #then the persisted project terms are reused", async () => {
    const w = world({ large: true })
    w.touch("a.ts")
    const documents = (await w.scope.recallCorpora(SESSION))[0]?.documents
    if (documents === undefined) throw new Error("missing project corpus")
    expect(documents).toHaveLength(221)
    expect(recallTermIndex.access.current(documents[0]!)).toBeUndefined()

    const first = await w.collect()
    await w.cache.settled()
    const terms = documents.map((document) => recallTermIndex.access.current(document))
    expect(terms.every((term) => term !== undefined)).toBe(true)
    const store = join(w.childIdentity.paths.repo, ".git", RECALL_TERM_STORE_NAME)
    const written = statSync(store)
    expect(written.isFile()).toBe(true)
    expect(existsSync(join(w.own.identityPaths.repo, ".git", RECALL_TERM_STORE_NAME))).toBe(false)

    const second = await w.collect()
    await w.cache.settled()
    expect(second?.candidates).toEqual(first?.candidates)
    expect(second?.candidates.map((candidate) => candidate.path)).toContain(w.childPath)
    expect(statSync(store).ino).toBe(written.ino)
    documents.forEach((document, index) => expect(recallTermIndex.access.current(document)).toBe(terms[index]))

    const cold = new RecallCorpusCache({ termStore: loadRecallStoreRuntime })
    caches.push(cold)
    const restored = await cold.load(
      new GitMemoryRepo({ dir: w.childIdentity.paths.repo, agentId: w.childIdentity.id }),
    )
    expect(restored.documents).not.toBe(documents)
    expect(restored.documents.every((document) => recallTermIndex.access.current(document) !== undefined)).toBe(true)
  }, 30_000)

  test("#given a project store that cannot be saved #when its corpus is recalled #then the save failure is logged and the candidate still returns", async () => {
    const w = world({ large: true })
    w.touch("a.ts")
    const store = join(w.childIdentity.paths.repo, ".git", RECALL_TERM_STORE_NAME)
    mkdirSync(store)
    w.logs.length = 0

    const collected = await w.collect()
    await w.cache.settled()

    expect(collected?.candidates.map((candidate) => candidate.path)).toContain(w.childPath)
    expect(w.logs).toContainEqual(
      expect.objectContaining({
        level: "warn",
        details: expect.objectContaining({ error: expect.stringContaining(RECALL_TERM_STORE_NAME) }),
      }),
    )
    expect(statSync(store).isDirectory()).toBe(true)
  }, 30_000)

  test("#given a project note already surfaced #when recalled again #then its qualified ledger key excludes the original document", async () => {
    const w = world()
    w.touch("a.ts")
    await new RecallLedger(w.own.identityPaths.recallLedger).markSurfaced(SESSION, [
      { path: w.childPath, hash: "test" },
    ])

    const collected = await w.collect()

    expect(collected?.candidates.map((candidate) => candidate.path) ?? []).not.toContain(w.childPath)
  }, 30_000)

  test("#given no project was touched #when candidates are collected #then the child's note is not a candidate", async () => {
    // given
    const w = world()

    // when
    const collected = await w.collect()

    // then
    expect(collected?.candidates.map((candidate) => candidate.path) ?? []).not.toContain(w.childPath)
  }, 30_000)

  test("#given the session touched a file in the child project #when candidates are collected #then the child's matching note is a candidate under its project path", async () => {
    // given
    const w = world()
    w.touch(join("src", "invoice.ts"))

    // when
    const collected = await w.collect()

    // then
    expect(collected?.candidates.map((candidate) => candidate.path)).toContain(w.childPath)
  }, 30_000)

  test("#given the transcript already names a child note's file path #when candidates are collected #then that note is not offered again", async () => {
    // given - the model reads a project note at the file path the nudge shows, never at its `@project/` key.
    const w = world()
    w.touch(join("src", "invoice.ts"))
    const source = join(w.childIdentity.paths.repo, "reference", "invoices.md")

    // when
    const collected = await w.collect([
      assistantMessage("a1", `Reading ${source} first.`),
      userMessage("u1", "how do we reconcile invoices"),
    ])

    // then
    expect(collected?.candidates.map((candidate) => candidate.path) ?? []).not.toContain(w.childPath)
  }, 30_000)

  test("#given a nudge on a project note #when it is rendered #then the source is the note's readable file path", async () => {
    // given
    const w = world()
    w.touch("a.ts")

    // when
    const source = w.scope.sourceFor(SESSION, w.childPath)
    const block = renderNudgeBlock({ path: w.childPath, hint: "Invoices are reconciled nightly.", ...(source === undefined ? {} : { source }) })

    // then
    expect(source).toBe(join(w.childIdentity.paths.repo, "reference", "invoices.md"))
    expect(block).toContain(`source="[[${source}]]"`)
    expect(w.scope.sourceFor(SESSION, "notes/own.md")).toBeUndefined()
  }, 30_000)
})
