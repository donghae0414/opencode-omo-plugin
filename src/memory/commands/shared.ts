// senpi omo-senpi `components/memory/commands/types.ts`, `args.ts`, `repo.ts`, `memfs-shared.ts`(oh-my-openagent ceec5ecc4b)를 옮겼다.
// memory 명령이 같이 쓰는 인자 파서, 결과 표시, repo 도우미이다.
// 바꾼 점:
// - senpi `respond`는 `ctx.ui.notify`로 알리고 같은 텍스트를 돌려준다. opencode 명령은 값을 돌려주지 않으므로 `/agreements`(#19)처럼
//   info·warning은 TUI 알림으로 보이고, error는 명령 오류로 던진다. 둘 다 senpi처럼 비밀처럼 보이는 값을 가린다.
// - 확인·선택 UI가 없으므로 senpi의 noninteractive 경로만 있다(오너 결정 B1-Q3).
// - `components/memory/commands/types.ts`(oh-my-openagent 4cda6c98f2)의 `/doctor` 복구 포트를 추가했다.
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { existsSync } from "../core/fs/resilient"
import { createNodeGitExec, GitMemoryRepo, type GitExecResult } from "../core/git"
import type { MemoryIdentityPaths } from "../core/identity/layout"
import { installHooks } from "../core/memfs/hooks"
import { redactSecretLikeMaterial } from "../core/sync/redact"
import { memoryHookChecker } from "../engine.ts"
import type { Notice } from "../../goal/notice.ts"
import type { MemorySettings } from "../../options.ts"
import type { DreamFireOutcome, ManualDreamRequest } from "../dream-trigger"
import type { ManualReflectionReceipt, ManualReflectionRequest } from "../reflection-wiring"
import type { MemorySessions } from "../sessions.ts"
import type { TranscriptProvider } from "../core/search/engine"
import type { PeopleAskRunner } from "./people-ask"
import type { PalaceExec } from "../palace/report"


export interface MemoryCommandIdentity {
  readonly identity: string
  readonly paths: MemoryIdentityPaths
}

export interface MemoryCommandDeps {
  readonly sessions: Pick<MemorySessions, "get">
  readonly settings: Pick<MemorySettings, "compileWarnTokens" | "projection" | "reflection" | "agents" | "soul" | "nudge" | "facts" | "dream" | "people"> &
    Partial<Pick<MemorySettings, "runtime">>
  readonly notify: (sessionID: string, notice: Notice) => Promise<void>
  /** `/remember`, `/memory-init`이 사용자 turn을 보낸다. */
  readonly session: Pick<Plugin.Context["session"], "prompt">
  /** `/recompile`: 컴파일 캐시를 비우고 모든 세션이 다음 turn에 HEAD로 다시 고정하게 한다. */
  readonly bustPromptCache: () => void
  /** `/reflect`: 이 세션 identity에 manual reflection을 예약한다(omo `reflectionSink`). */
  readonly requestReflection?: (sessionID: string, request: ManualReflectionRequest) => Promise<ManualReflectionReceipt>
  /** `/dream`: 이 세션 identity에 manual dream을 예약한다(omo `dreamSink`). 모든 자동 gate를 건너뛴다. */
  readonly requestDream?: (sessionID: string, request: ManualDreamRequest) => Promise<DreamFireOutcome>
  /** 플러그인 디렉터리이다. `/dream --from`의 상대 경로 기준이다(senpi 세션 cwd). */
  readonly directory?: string
  /** `/facts retry`: 이 세션 identity의 facts 추출을 한 번 시작한다. */
  readonly launchFacts?: (sessionID: string) => Promise<void>
  readonly now?: () => number
  /** `/doctor` locks 검사의 pid 확인이다. 테스트만 바꾼다. */
  readonly isProcessAlive?: (pid: number) => boolean
  /** `/doctor --fix`: 바인딩된 세션의 reflection 잠금을 검사하고 복구한다. */
  readonly reflectionLockFix?: (sessionID: string, options: { readonly dryRun: boolean }) => Promise<readonly string[]>
  /** 지난 대화를 읽는 provider이다. `/people --ask`와 `/search`가 같이 쓴다(omo `deps.sessionsDir`). */
  readonly transcripts?: {
    readonly load: () => Promise<TranscriptProvider>
    /** 대화 목록을 읽지 못한 오류를 서버 로그에 남긴다. */
    readonly warn: (error: unknown) => void
  }
  /** `/people --ask`: 근거에서 답하는 runner이다(omo `deps.peopleAsk`). */
  readonly people?: { readonly ask: PeopleAskRunner }
  /** `/palace`가 생성한 뷰어 경로를 서버 로그에 남긴다. */
  readonly log?: (message: string) => void
  /** `/palace`가 서버에서 브라우저를 여는 데 쓰는 환경과 실행기이다. */
  readonly palace?: {
    readonly env?: Readonly<NodeJS.ProcessEnv>
    readonly platform?: NodeJS.Platform
    readonly exec?: PalaceExec
  }
}

/** 사용자 turn을 보낸 명령의 메타데이터 표시이다. Omo-Turn과 nudge의 user turn 수에 세지 않는다(senpi는 extension 입력을 세지 않음). */
export const MEMORY_COMMAND_SOURCE = "memory-command"

export class CommandOutput {
  constructor(
    private readonly deps: Pick<MemoryCommandDeps, "notify">,
    private readonly sessionID: string,
    private readonly title: string,
  ) {}

  /** `kind`는 결과의 종류를 클라이언트에 알리는 표시이다(`Notice.kind`). 텍스트는 바꾸지 않는다. */
  respond(text: string, level: Notice["variant"] = "info", kind?: Notice["kind"]): Promise<void> {
    return this.deps.notify(this.sessionID, {
      variant: level, title: this.title, message: redactSecretLikeMaterial(text), ...(kind === undefined ? {} : { kind }),
    })
  }

  /** senpi가 error 수준으로 알리는 결과이다. */
  fail(text: string): never {
    throw new Error(redactSecretLikeMaterial(text))
  }
}

export const NOT_BOUND = "memory is not bound to this session; start a session with memory enabled and retry"

export interface ParsedCommandArgs {
  readonly positionals: string[]
  readonly flags: ReadonlyMap<string, string | true>
}

/** `--flag value`, `--flag=value`, 선언된 boolean 플래그를 읽는다. */
export function parseCommandArgs(args: string, options: { readonly booleans?: readonly string[] } = {}): ParsedCommandArgs {
  const booleans = new Set(options.booleans ?? [])
  const positionals: string[] = []
  const flags = new Map<string, string | true>()
  const tokens = args.trim().split(/\s+/).filter(Boolean)
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ""
    if (!token.startsWith("--")) {
      positionals.push(token)
      continue
    }
    const body = token.slice(2)
    const equals = body.indexOf("=")
    if (equals >= 0) {
      flags.set(body.slice(0, equals), body.slice(equals + 1))
      continue
    }
    const next = tokens[index + 1]
    if (!booleans.has(body) && next !== undefined && !next.startsWith("--")) {
      flags.set(body, next)
      index += 1
      continue
    }
    flags.set(body, true)
  }
  return { positionals, flags }
}

export function openRepo(identity: MemoryCommandIdentity): GitMemoryRepo {
  return new GitMemoryRepo({
    dir: identity.paths.repo,
    agentId: identity.identity,
    installHooks: (dir: string) => {
      installHooks(dir, { checker: memoryHookChecker() })
    },
  })
}

const RAW_GIT_TIMEOUT_MS = 30_000

/** GitMemoryRepo에 없는 읽기 전용 git 명령(diff, count-objects, fsck)이다. */
export function runGit(dir: string, argv: readonly string[], timeoutMs = RAW_GIT_TIMEOUT_MS): Promise<GitExecResult> {
  return createNodeGitExec().run(argv, { cwd: dir, timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })
}

export function shortSha(sha: string): string {
  return sha.slice(0, 8)
}

export function hasGitRepo(identity: MemoryCommandIdentity): boolean {
  return existsSync(join(identity.paths.repo, ".git"))
}

export function noRepoText(identity: MemoryCommandIdentity): string {
  return `no memory repository for ${identity.identity} at ${identity.paths.repo}; run /memfs init first`
}

/** repo가 있으면 열고, 없으면 senpi와 같은 안내 문구를 명령 오류로 던진다. */
export function requireExistingRepo(out: CommandOutput, identity: MemoryCommandIdentity): GitMemoryRepo {
  if (!hasGitRepo(identity)) out.fail(noRepoText(identity))
  return openRepo(identity)
}

/** 세션에 바인딩된 identity이다. 없으면 senpi와 같은 문구를 명령 오류로 던진다. */
export async function requireIdentity(
  deps: Pick<MemoryCommandDeps, "sessions">,
  out: CommandOutput,
  sessionID: string,
): Promise<MemoryCommandIdentity> {
  const session = await deps.sessions.get(sessionID)
  if (session === undefined) return out.fail(NOT_BOUND)
  return { identity: session.identity, paths: session.paths }
}
