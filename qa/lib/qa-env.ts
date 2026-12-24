import { randomBytes } from "node:crypto"
import { appendFile, mkdir, mkdtemp, open, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"

const marker = "OPENCODE_OMO_PLUGIN_QA_RUN"
const model = "openai/gpt-6-luna"
const secrets = new Map<string, string>()
const shapes = [
  ["api-key", /\bsk-[\w-]+/i],
  ["bearer-token", /\bBearer\s+\S+/i],
  ["access-field", /"access"\s*:/i],
  ["refresh-field", /"refresh"\s*:/i],
] as const

class QaError extends Error {}

// opencode는 access token이 이 시간 안에 끝날 때만 갱신한다(opencode `packages/core/src/credential.ts` `expiring`).
const SERVICE_REFRESH_WINDOW_MS = 5 * 60_000
// 시나리오 시도 하나(모델 turn 여러 번과 E39의 만료 대기)가 끝날 때까지 남아야 하는 access token 수명이다.
const MIN_ACCESS_LIFE_MS = 20 * 60_000

export function assertEvidenceSafe(path: string, text: string): void {
  const pattern = shapes.find(([, shape]) => shape.test(text))?.[0] ??
    [...secrets].find(([value]) => text.includes(value))?.[1]
  if (pattern) throw new QaError(`Refused ${basename(path)}: ${pattern}`)
}

export async function writeEvidence(path: string, text: string): Promise<void> {
  assertEvidenceSafe(path, text)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

function rememberCredentials(value: unknown): void {
  if (typeof value !== "object" || value === null) return
  for (const [field, item] of Object.entries(value)) {
    if (typeof item === "string" && item && /^(key|token|access|refresh)$/.test(field)) {
      secrets.set(item, "credential-value")
    } else {
      rememberCredentials(item)
    }
  }
}

function isErrno(error: unknown, ...codes: readonly string[]): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code)
}

function optionalFile(path: string): Promise<string | undefined> {
  return readFile(path, "utf8").catch(error => {
    if (isErrno(error, "ENOENT")) return undefined
    throw error
  })
}

function parseCredentials(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) throw new QaError("Invalid OpenCode credential JSON")
    throw error
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * QA 모델의 공급자가 쓰는 자격 증명의 access token이 남은 시간이다. `auth export`에서는 그 공급자의 활성 항목, 옛 auth.json에서는
 * 공급자 키의 항목이다. OAuth가 아니거나 `expires`가 0(수명 없음)이면 끝이 없다.
 */
function accessLifeMs(credentials: unknown, now: number): number {
  const provider = model.slice(0, model.indexOf("/"))
  const value = Array.isArray(credentials)
    ? credentials.find(entry => isRecord(entry) && entry.integrationID === provider && entry.active === true)?.value
    : isRecord(credentials) ? credentials[provider] : undefined
  if (!isRecord(value) || value.type !== "oauth" || typeof value.expires !== "number" || value.expires === 0) return Number.POSITIVE_INFINITY
  return value.expires - now
}

/**
 * 임시 QA 서버가 OAuth token을 갱신하지 못하게 한다. OpenAI는 갱신할 때마다 refresh token을 바꾸므로, 임시 서버가 갱신하면
 * 사용자 서비스의 refresh token이 폐기된다. refresh를 비우고 `expires`를 0(수명 없음)으로 두면 opencode는 갱신을 시도하지 않는다.
 * access token이 끝나면 임시 서버의 모델 호출은 인증 오류로 실패한다. 갱신은 사용자 서비스만 한다.
 */
function withoutRefresh(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutRefresh)
  if (!isRecord(value)) return value
  if (value.type === "oauth") return { ...value, refresh: "", expires: 0 }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutRefresh(item)]))
}

function basic(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
}

async function userService() {
  const state = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")
  const info = parseCredentials(await optionalFile(join(state, "opencode", "service.json")) ?? "null")
  if (typeof info !== "object" || info === null ||
      !("url" in info) || typeof info.url !== "string" ||
      !("pid" in info) || typeof info.pid !== "number" ||
      !("password" in info) || typeof info.password !== "string") return undefined
  const { url, pid, password } = info
  const endpoint = URL.parse(url)
  if (!endpoint || !["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname)) return undefined
  const health = await fetch(new URL("/api/info", endpoint), {
    headers: { authorization: basic(password) },
    signal: AbortSignal.timeout(2_000),
    redirect: "error",
  }).then(async response => response.ok ? await response.json() : undefined, () => undefined)
  if (health?.pid !== pid) return undefined
  secrets.set(password, "source-server-password")
  return { url, password }
}

async function markedPids(runID: string): Promise<number[]> {
  const uid = process.getuid?.()
  const entry = `${marker}=${runID}`
  const pids = await readdir("/proc")
  return (await Promise.all(pids.filter(pid => /^\d+$/.test(pid)).map(async pid => {
    try {
      if ((await stat(`/proc/${pid}`)).uid !== uid) return undefined
      const env = await readFile(`/proc/${pid}/environ`, "utf8")
      return env.split("\0").includes(entry) ? Number(pid) : undefined
    } catch (error) {
      if (isErrno(error, "ENOENT", "ESRCH", "EACCES", "EPERM")) return undefined
      throw error
    }
  }))).filter(pid => pid !== undefined)
}

function killMarked(pid: number): void {
  try {
    process.kill(pid, "SIGKILL")
  } catch (error) {
    if (!isErrno(error, "ESRCH")) throw error
  }
}

async function within<T>(operation: Promise<T>, ms: number): Promise<T | undefined> {
  const deadline = Promise.withResolvers<undefined>()
  const timer = setTimeout(() => deadline.resolve(undefined), ms)
  try {
    return await Promise.race([operation, deadline.promise])
  } finally {
    clearTimeout(timer)
  }
}

// 서버 stdout의 줄도 서버 로그에 쓴다. 플러그인의 info 로그(`console.info`)는 stdout으로 간다(stderr는 이미 서버 로그이다).
async function serverURL(stdout: ReadableStream<Uint8Array>, publish: (url: string) => void, serverLog: string): Promise<void> {
  const reader = stdout.getReader()
  const decoder = new TextDecoder()
  let pending = ""
  try {
    for (let { value, done } = await reader.read(); !done; ({ value, done } = await reader.read())) {
      pending += decoder.decode(value, { stream: true })
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      if (lines.length > 0) await appendFile(serverLog, `${lines.join("\n")}\n`)
      const found = lines.join("\n").match(/^server listening on (http:\/\/127\.0\.0\.1:\d+)$/m)?.[1]
      if (found) publish(found)
    }
  } finally {
    reader.releaseLock()
  }
}

type PluginEntry = string | { readonly package: string; readonly options?: Readonly<Record<string, unknown>> }
type QaConfig = {
  readonly pluginSpec: PluginEntry
  readonly plugins?: readonly PluginEntry[]
  /** Extra top-level opencode.json keys, such as `agents`. */
  readonly config?: Readonly<Record<string, unknown>>
  /**
   * Environment variables for the OpenCode server that replace the inherited ones, such as `PATH`.
   * 함수이면 실행 루트(`root`, `work`, `home`)를 받아 값을 만든다. 실행 루트 아래의 경로를 값으로 줄 때 쓴다.
   */
  readonly env?: Readonly<Record<string, string | undefined>> | ((paths: { readonly root: string; readonly work: string; readonly home: string }) => Readonly<Record<string, string | undefined>>)
  /**
   * 모델을 부르지 않는 시나리오는 false로 둔다. 그러면 사용자의 로그인 정보를 읽지 않고 임시 서버에 옮기지 않는다.
   * 사용자 서비스가 없고 옛 auth.json의 수명이 끝난 때에도 그 시나리오를 실행할 수 있다.
   */
  readonly login?: boolean
  /**
   * true이면 서버를 관리 서비스 모드(`opencode serve --service`)로 시작한다. 사용자 서비스와 같은 모드이다. 이 모드만 부팅 때 claim이 남은
   * 세션의 turn을 다시 실행한다(opencode `packages/server/src/process.ts`의 `installRestartContinuity`). 등록 파일은 실행 루트의
   * `XDG_STATE_HOME` 아래에 있고 포트는 0이므로 사용자 서비스와 겹치지 않는다.
   */
  readonly service?: boolean
}

/**
 * 모든 시나리오에서 서버의 HOME(Windows는 USERPROFILE)을 실행 루트 아래 `home`으로 바꾼다. memory는 기본으로 켜져 있고 모델이
 * 어느 시나리오에서나 memory 도구를 부를 수 있다. 그래서 실제 홈의 `~/.opencode-omo/memory`에 쓰지 않게 한다. 인증은 XDG 경로로 따로 옮긴다.
 */
export async function createQaEnv({ pluginSpec, plugins = ["-opencode.goal", pluginSpec], config: extra = {}, env: override = {}, login = true, service = false }: QaConfig) {
  const root = await mkdtemp(join(tmpdir(), "opencode-omo-plugin-"))
  const work = join(root, "work")
  const runID = randomBytes(16).toString("hex")
  const password = randomBytes(16).toString("hex")
  secrets.set(password, "run-password")
  secrets.set(basic(password), "run-password")
  const config = join(root, "config", "opencode")
  const data = join(root, "data", "opencode")
  const serverLog = join(root, "server.log")
  const home = join(root, "home")
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: dirname(config),
    XDG_DATA_HOME: dirname(data),
    XDG_STATE_HOME: join(root, "state"),
    XDG_CACHE_HOME: join(root, "cache"),
    OPENCODE_CONFIG_DIR: config,
    OPENCODE_CONFIG: undefined,
    OPENCODE_CONFIG_CONTENT: undefined,
    OPENCODE_DB: join(root, "data", "opencode.db"),
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    OPENCODE_PASSWORD: undefined,
    OPENCODE_SERVER_PASSWORD: password,
    HOME: home,
    USERPROFILE: home,
    ...(typeof override === "function" ? override({ root, work, home }) : override),
    [marker]: runID,
  }
  const children = new Set<Pick<Bun.Subprocess, "kill" | "exited">>()
  let server: Bun.Subprocess<"ignore", "pipe", number> | undefined
  let url = ""
  const track = <P extends Pick<Bun.Subprocess, "kill" | "exited">>(child: P): P => {
    children.add(child)
    void child.exited.then(() => children.delete(child))
    return child
  }
  const start = async () => {
    // stderr도 끝에 덧붙인다. "w"로 열면 stderr가 자기 위치에 써서, 끝에 덧붙인 stdout 줄(플러그인 info 로그)을 덮어쓴다.
    await writeFile(serverLog, "", { mode: 0o600 })
    await using log = await open(serverLog, "a", 0o600)
    server = track(Bun.spawn(["opencode", "serve", ...(service ? ["--service"] : []), "--hostname", "127.0.0.1", "--port", "0", "--print-logs"], {
      cwd: work, env, stdin: "ignore", stdout: "pipe", stderr: log.fd,
    }))
    const ready = Promise.withResolvers<string>()
    void serverURL(server.stdout, ready.resolve, serverLog).then(
      () => ready.reject(new QaError("OpenCode exited without printing its listen URL")),
      error => ready.reject(error),
    )
    const listening = await within(ready.promise, 30_000)
    if (!listening) throw new QaError("OpenCode listen deadline exceeded")
    url = listening
  }
  const terminate = async (child: Pick<Bun.Subprocess, "kill" | "exited">, graceful: boolean) => {
    child.kill(graceful ? "SIGTERM" : "SIGKILL")
    if (graceful && await within(child.exited, 2_000) === undefined) child.kill("SIGKILL")
    await child.exited
  }
  let cleanup: Promise<{ readonly killed: readonly number[]; readonly survivors: 0 }> | undefined
  const stop = () => cleanup ??= (async () => {
    try {
      await Promise.all([...children].map(child => terminate(child, true)))
      const killed = new Set<number>()
      const deadline = Date.now() + 5_000
      for (;;) {
        const survivors = await markedPids(runID)
        if (!survivors.length) return { killed: [...killed], survivors: 0 }
        if (Date.now() >= deadline) throw new QaError(`${survivors.length} marked QA processes survived cleanup`)
        for (const pid of survivors) {
          killed.add(pid)
          killMarked(pid)
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })()
  const initGit = async (directory: string) => {
    await mkdir(directory, { recursive: true })
    const git = track(Bun.spawn(["git", "init", "-q"], {
      cwd: directory, env: { ...env, GIT_MASTER: "1" }, stdin: "ignore", stdout: "ignore", stderr: "ignore",
    }))
    if (await git.exited !== 0) throw new QaError("QA workspace git init failed")
  }
  const request = async (path: string, init: RequestInit = {}): Promise<unknown> => {
    const endpoint = new URL(path, url)
    if (endpoint.origin !== url) throw new QaError("QA requests must target the run's OpenCode server")
    const headers = new Headers(init.headers)
    headers.set("authorization", basic(password))
    if (init.body) headers.set("content-type", "application/json")
    const response = await fetch(endpoint, { ...init, headers, redirect: "error", signal: init.signal ?? AbortSignal.timeout(60_000) })
    if (!response.ok) throw new QaError(`OpenCode ${init.method ?? "GET"} ${path}: HTTP ${response.status}`)
    return response.status === 204 ? undefined : response.json()
  }
  try {
    await Promise.all([mkdir(config, { recursive: true }), mkdir(data, { recursive: true }), mkdir(home), initGit(work)])
    await writeFile(join(config, "opencode.json"), JSON.stringify({
      $schema: "https://opencode.ai/config.json", model, small_model: model, permission: "allow", plugins, ...extra,
    }))
    // 관리 서비스는 `OPENCODE_SERVER_PASSWORD` 대신 서비스 설정 파일의 password를 쓴다(opencode `packages/cli/src/server-process.ts`,
    // `packages/cli/src/services/service-config.ts`). 그래서 실행 비밀번호를 그 파일에 둔다.
    if (service) await writeFile(join(config, "service.json"), JSON.stringify({ password }), { mode: 0o600 })
    // 살아 있는 사용자 서비스의 로그인을 먼저 쓴다. 서비스는 OAuth 토큰을 갱신하므로, 옛 경로의 auth.json은 오래되어 401을 줄 수 있다.
    // 옛 파일은 서비스가 없을 때만 쓴다.
    const source = login ? await userService() : undefined
    const legacy = login && source === undefined ? await optionalFile(join(homedir(), ".local", "share", "opencode", "auth.json")) : undefined
    if (legacy !== undefined) {
      const credentials = parseCredentials(legacy)
      rememberCredentials(credentials)
      // 옛 파일을 갱신할 서비스가 없다. 수명이 모자라면 임시 서버에서 갱신하지 않고 바로 멈춘다.
      const life = accessLifeMs(credentials, Date.now())
      if (life < MIN_ACCESS_LIFE_MS)
        throw new QaError(`legacy auth.json access token has ${Math.max(0, Math.floor(life / 60_000))} min left; start the user service to refresh it`)
      await writeFile(join(data, "auth.json"), JSON.stringify(withoutRefresh(credentials)), { mode: 0o600 })
    }
    await start()
    if (login && legacy === undefined) {
      if (!source) throw new QaError("no opencode credentials available")
      const sourceEnv = { ...env, OPENCODE_SERVER_PASSWORD: source.password }
      const exportCredentials = async () => {
        const out = track(Bun.spawn(["opencode", "auth", "export", "--server", source.url], {
          cwd: work, env: sourceEnv, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 30_000,
        }))
        // 내보낸 값은 메모리에만 둔다. 증거 검사기도 이 값을 알게 한다.
        const [exported, text] = await Promise.all([out.exited, new Response(out.stdout).text()])
        if (exported !== 0) throw new QaError("OpenCode auth export failed")
        const credentials = parseCredentials(text)
        if (Array.isArray(credentials) && credentials.length === 0) throw new QaError("no opencode credentials available")
        rememberCredentials(credentials)
        return credentials
      }
      let credentials = await exportCredentials()
      let life = accessLifeMs(credentials, Date.now())
      if (life < MIN_ACCESS_LIFE_MS) {
        // 사용자 서비스가 스스로 갱신하게 한다. opencode는 갱신 창 안에서 모델 호출이 자격 증명을 읽을 때만 갱신한다.
        // 그래서 창에 들어갈 때까지 기다린 뒤 서비스에 모델 호출 하나를 보낸다. 시간 자체가 조건이다.
        const wait = Math.max(0, life - SERVICE_REFRESH_WINDOW_MS + 30_000)
        console.log(`WORKING: waiting ${Math.ceil(wait / 60_000)} min for the user service to refresh its OAuth token`)
        await Bun.sleep(wait)
        // 사용자 서비스는 임시 작업 디렉터리를 location으로 찾지 못한다(실측: "Location not found: <임시 경로>", exit 1). 그래서
        // 서비스가 아는 이 저장소 디렉터리에서 부른다.
        const run = track(Bun.spawn(["opencode", "run", "--server", source.url, "--model", model, "--archived", "Reply with the single word OK."], {
          cwd: resolve(import.meta.dir, "..", ".."), env: sourceEnv, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 120_000,
        }))
        if (await run.exited !== 0) throw new QaError("the user service did not answer the refresh request")
        credentials = await exportCredentials()
        life = accessLifeMs(credentials, Date.now())
        if (life < MIN_ACCESS_LIFE_MS)
          throw new QaError(`the user service did not refresh its access token (${Math.max(0, Math.floor(life / 60_000))} min left)`)
      }
      const input = track(Bun.spawn(["opencode", "auth", "import", "--server", url], {
        cwd: work, env, stdin: Buffer.from(JSON.stringify(withoutRefresh(credentials))), stdout: "ignore", stderr: "ignore", timeout: 30_000,
      }))
      if (await input.exited !== 0) throw new QaError("OpenCode auth import failed")
    }
  } catch (error) {
    await stop()
    throw error
  }
  return {
    get url() { return url },
    get serverPid() { return server?.pid },
    pluginTarget: typeof pluginSpec === "string" ? pluginSpec : pluginSpec.package,
    password, env, root, work, home, serverLog, request, track, stop,
    async createSession({ directory = work }: { readonly directory?: string } = {}) {
      if (directory !== work) {
        if (dirname(directory) !== join(root, "projects") || resolve(directory) !== directory) {
          throw new QaError("QA project directory must be directly under the run's projects directory")
        }
        await initGit(directory)
      }
      return request("/api/session", { method: "POST", body: JSON.stringify({ location: { directory } }) })
    },
    /** 옛 서버를 끄고 새 서버를 시작한다. 옛 서버 프로세스가 끝난 시각을 돌려준다. */
    async restart({ graceful, afterStop }: { readonly graceful: boolean; readonly afterStop?: () => void }): Promise<{ readonly stoppedAt: number }> {
      if (cleanup || !server) throw new QaError("OpenCode QA environment is stopped")
      await terminate(server, graceful)
      const stoppedAt = Date.now()
      try {
        afterStop?.()
        await start()
      } catch (error) {
        await stop()
        throw error
      }
      return { stoppedAt }
    },
  }
}
