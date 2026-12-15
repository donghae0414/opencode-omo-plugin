// senpi omo-senpi `components/memory/worker/__fixtures__/reflection-child.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 실측 OpenCode 2.5.1과 같은 stdout JSON 오류를 쓰고 코드 1로 끝낸다. 주석은 한국어로 쓴다.
import { execFile } from "node:child_process"
import { appendFile, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: readonly string[]): Promise<void> {
  try {
    await execFileAsync("git", [...args], { cwd })
  } catch (error) {
    const stderr = typeof error === "object" && error !== null && "stderr" in error ? String(error.stderr) : ""
    throw new Error(stderr.trim() || `git ${args.join(" ")} failed`)
  }
}

function modelError(type: string, message: string): void {
  console.log(JSON.stringify({ type: "error", timestamp: 1797264278691, sessionID: "ses_fixture", error: { type, message } }))
  process.exitCode = 1
}

const mode = process.argv[2]
const worktree = process.env.MEMORY_DIR
if (!worktree) throw new Error("MEMORY_DIR is required")
if (!process.env.TRANSCRIPT_PATH) throw new Error("TRANSCRIPT_PATH is required")
if (process.env.SENPI_MEMORY_REFLECTION !== "1") throw new Error("reflection sentinel is required")

if (mode === "commit" || mode === "commit-fail" || mode === "commit-hang" || mode === "commit-late-ok") {
  await mkdir(join(worktree, "system"), { recursive: true })
  await writeFile(
    join(worktree, "system", "reflected.md"),
    "---\ndescription: A fact learned by the reflection stub\n---\nThe reflection stub merged this fact.\n",
  )
  await git(worktree, ["add", "system/reflected.md"])
  await git(worktree, ["commit", "-m", "chore(reflection): add stub memory"])
  if (mode === "commit-fail") {
    console.error("model failed after a partial commit")
    process.exitCode = 1
  } else if (mode === "commit-hang") {
    setInterval(() => undefined, 1_000)
  } else if (mode === "commit-late-ok") {
    // 기한을 넘긴 뒤 종료 신호를 받으면 코드 0으로 끝난다. 코드는 성공이지만 기한을 넘겼다.
    const keepAlive = setInterval(() => undefined, 1_000)
    process.on("SIGTERM", () => {
      clearInterval(keepAlive)
      process.exit(0)
    })
  }
} else if (mode === "noop") {
  process.exitCode = 0
} else if (mode === "admin") {
  await appendFile(join(worktree, ".git"), "# reflection stub touched git administration\n")
} else if (mode === "timeout") {
  process.on("SIGTERM", () => undefined)
  setInterval(() => undefined, 1_000)
} else if (mode === "model-not-found") {
  modelError("provider.no-route", "Model unavailable: extension-only/primary")
} else if (mode === "provider-cooldown") {
  modelError("provider.unavailable", '503: {"message":"All providers are temporarily cooling down"}')
} else if (mode === "auth-missing") {
  modelError("provider.no-route", "Model unavailable: kimi-coding/fallback")
} else {
  throw new Error(`unknown reflection child mode: ${mode}`)
}
