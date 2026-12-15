import { chmod, mkdir, readFile, writeFile } from "../core/fs/resilient"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

import { loadDreamPersona, loadReflectionPersona } from "../core/reflection/assets/assets"
import { auditMemoryRepo } from "../core/audit/audit"
import { redactSecretLikeMaterial } from "../core/sync/redact"
import { type ReservedRun } from "../core/reflection/machine"

import { estimateSystemTokens } from "../commands/tokens"
import type { PrepareReflectionSpawnInput, ReflectionSpawnArgs, ReflectionSpawnPaths } from "./spawn-types"
import { resolveMemoryChildLaunch } from "./opencode-command"
import { MEMORY_REFLECTION_AGENT, MEMORY_REFLECTION_PERSONA_ENV, withoutPlugins } from "../reflection-child"

export async function prepareReflectionSpawn(input: PrepareReflectionSpawnInput): Promise<ReflectionSpawnArgs> {
  const sessionDir = join(input.reflectionSessionsDir, safeRunId(input.run.runId))
  await mkdir(sessionDir, { recursive: true, mode: 0o700 })
  const transcript = join(sessionDir, "transcript-payload.json")
  const persona = join(sessionDir, "reflection-persona.md")
  const prompt = join(sessionDir, "reflection-task.md")
  const isDream = input.run.request.trigger === "dream"
  if (isDream && (input.systemTokenBudget === undefined || input.systemTokenTarget === undefined)) {
    throw new TypeError("dream spawn requires a system token budget and target")
  }
  // Reflections get the token inputs too (#15054): they are the writer that grows system/.
  const tokenBudget =
    input.systemTokenBudget === undefined || input.systemTokenTarget === undefined
      ? undefined
      : {
          budget: input.systemTokenBudget,
          target: input.systemTokenTarget,
          path: join(sessionDir, "system-tokens.json"),
        }
  const dreamPaths = isDream
    ? {
        skillsUsage: join(sessionDir, "skills-usage.json"),
        memoryUsage: join(sessionDir, "memory-usage.json"),
        dreamState: join(sessionDir, "dream-state.json"),
        dreamPolicy: join(sessionDir, "dream-policy.json"),
        audit: join(sessionDir, "audit.json"),
      }
    : undefined
  const payloadPaths = [
    transcript,
    persona,
    prompt,
    ...(tokenBudget === undefined ? [] : [tokenBudget.path]),
    ...(dreamPaths === undefined ? [] : Object.values(dreamPaths)),
  ]
  // Payload files are chmod 0400 after writing, so a reused run directory (retry with the same
  // runId) must relax the mode before rewriting or the open() fails with EACCES.
  const chmodFile = input.chmodFile ?? chmod
  await Promise.all(
    payloadPaths.map(async (path) => {
      try {
        await chmodFile(path, 0o600)
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error
      }
    }),
  )
  const taskPrompt = buildTaskPrompt(input.run, input.worktree.dir, transcript)
  await Promise.all([
    writeFile(
      transcript,
      `${JSON.stringify({ schemaVersion: 1, runId: input.run.runId, request: input.run.request }, null, 2)}\n`,
      "utf8",
    ),
    writeFile(persona, isDream ? loadDreamPersona().markdown : loadReflectionPersona().markdown, "utf8"),
    writeFile(prompt, taskPrompt, "utf8"),
    ...(tokenBudget === undefined ? [] : [writeSystemTokenEstimate(input.worktree.dir, tokenBudget.path)]),
    ...(dreamPaths === undefined
      ? []
      : [
          copyJsonOrEmpty(input.skillsUsageSource, dreamPaths.skillsUsage),
          copyJsonOrEmpty(input.memoryUsageSource, dreamPaths.memoryUsage),
          copyJsonOrEmpty(input.dreamStateSource, dreamPaths.dreamState),
          writeFile(
            dreamPaths.dreamPolicy,
            `${JSON.stringify({ version: 1, people: input.peoplePolicy }, null, 2)}\n`,
            "utf8",
          ),
          (async () => {
            const systemTokens = await estimateSystemTokens(input.worktree.dir)
            const audit = await auditMemoryRepo(input.worktree.dir, {
              systemTokens,
              budgetTokens: input.systemTokenBudget,
            })
            await writeFile(
              dreamPaths.audit,
              `${JSON.stringify(
                audit,
                (_key, value) => (typeof value === "string" ? redactSecretLikeMaterial(value) : value),
                2,
              )}\n`,
              "utf8",
            )
          })(),
        ]),
  ])
  await Promise.all(payloadPaths.map((path) => chmod(path, 0o400)))

  const dreamTarget =
    isDream && input.run.request.targetDoc !== undefined
      ? resolveDreamTarget(input.worktree.dir, input.run.request.targetDoc)
      : undefined
  const paths: ReflectionSpawnPaths = {
    sessionDir,
    worktree: input.worktree.dir,
    gitCommonDir: dirname(input.worktree.commonConfigPath),
    transcript,
    persona,
    prompt,
    ...(tokenBudget === undefined ? {} : { systemTokens: tokenBudget.path }),
    ...dreamPaths,
    ...(dreamTarget === undefined ? {} : { dreamTarget }),
  }
  const launch = resolveMemoryChildLaunch(input)
  // opencode-omo-plugin: senpi `--no-extensions`는 자식에서 다른 플러그인을 끄는 `-<id>` 설정이다(`../reflection-child.ts`).
  // 이 플러그인은 끄지 않는다. sentinel 모드로 persona 에이전트를 등록하고 memory를 시작하지 않는다.
  const env: NodeJS.ProcessEnv = {
    ...(input.loadExtensions === true ? input.env : withoutPlugins(input.env, input.otherPlugins ?? [])),
    MEMORY_DIR: input.worktree.dir,
    TRANSCRIPT_PATH: transcript,
    ...(tokenBudget === undefined
      ? {}
      : {
          SYSTEM_TOKENS_PATH: tokenBudget.path,
          SYSTEM_TOKEN_BUDGET: String(tokenBudget.budget),
          SYSTEM_TOKEN_TARGET: String(tokenBudget.target),
        }),
    ...(dreamPaths === undefined
      ? {}
      : {
          SKILLS_USAGE_PATH: dreamPaths.skillsUsage,
          MEMORY_USAGE_PATH: dreamPaths.memoryUsage,
          DREAM_STATE_PATH: dreamPaths.dreamState,
          DREAM_POLICY_PATH: dreamPaths.dreamPolicy,
          AUDIT_PATH: dreamPaths.audit,
          ...(dreamTarget === undefined ? {} : { DREAM_TARGET_PATH: dreamTarget }),
        }),
    SENPI_MEMORY_REFLECTION: "1",
    [MEMORY_REFLECTION_PERSONA_ENV]: persona,
  }
  // Verified against senpi packages/coding-agent/src/cli/args.ts and cli/file-processor.ts:
  // -p selects print mode; --system-prompt reads a file path; --tools is a comma allowlist;
  // --no-extensions/--no-skills/--no-prompt-templates/--no-context-files disable discovery, except
  // that a model only an extension-registered provider serves keeps extensions (#9175; the
  // SENPI_MEMORY_REFLECTION sentinel still disables memory inside the child);
  // --session-dir isolates JSONL storage; --model/--thinking select the category result; @file
  // loads the mechanics prompt as the initial non-interactive message. --no-model-fallback pins that
  // model (a named --model alone may still fall back, senpi#8416): the runner walks the category's
  // candidates itself across attempts and records each attempt's model (#13243).
  // opencode-omo-plugin: senpi 인자를 `opencode run`으로 바꾼다(오너 결정 B3-Q1).
  // - `--standalone`: 자식이 자기 서버를 실행한다(부모 서버가 끝나도 산다). `--archived`: 자식 세션을 세션 목록에서 뻔다
  //   (senpi `--session-dir`처럼 사용자 세션과 섞이지 않게 한다). `--auto`: senpi `-p`처럼 권한을 묻지 않는다.
  // - `--system-prompt`, `--tools`, `--no-skills`, `--no-prompt-templates`, `--no-context-files`: 숨은 에이전트
  //   `memory-reflection`(system = persona, 도구 = read·grep·glob·list·edit·write·patch·shell)이다. 자식 안의 이 플러그인이
  //   persona 파일로 등록하고, 그 에이전트의 요청에서 다른 system 부분과 도구를 뺀다(`../reflection-child.ts`).
  // - `--model`/`--thinking`: `-m <provider>/<model>[#<variant>]`. opencode에는 자동 모델 fallback이 없다(`--no-model-fallback`).
  // - `@<prompt>`: 같은 파일 내용을 첫 메시지로 보낸다.
  const args = [
    "run",
    "--standalone",
    "--archived",
    "--format",
    "json",
    "--auto",
    "--agent",
    MEMORY_REFLECTION_AGENT,
    "-m",
    modelSelector(input.model, input.thinking),
    taskPrompt,
  ]
  return {
    runId: input.run.runId,
    attempt: input.attempt ?? 1,
    hardDeadlineAt: input.hardDeadlineAt ?? Date.now() + 15 * 60_000,
    memoryRoot: input.memoryRoot,
    maxConcurrentRuns: input.maxConcurrentRuns,
    category: input.category,
    conversationIds: input.run.request.conversationIds,
    model: input.model,
    ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
    ...(input.nextAttempt === undefined ? {} : { nextAttempt: input.nextAttempt }),
    kind: input.run.request.trigger === "dream" ? "dream" : "reflection",
    trigger: input.run.request.trigger,
    ...(input.run.request.trigger === "dream" ? { origin: input.run.request.origin } : {}),
    mergePolicy: input.mergePolicy,
    ...(input.run.request.targetDoc === undefined ? {} : { targetDoc: input.run.request.targetDoc }),
    ...(tokenBudget === undefined
      ? {}
      : { systemTokenBudget: tokenBudget.budget, systemTokenTarget: tokenBudget.target }),
    worktree: input.worktree,
    command: launch.command,
    args: [...launch.prefixArgs, ...args],
    cwd: input.worktree.dir,
    env,
    detached: true,
    paths,
  }
}

function modelSelector(model: string, thinking: string | undefined): string {
  return thinking === undefined ? model : `${model}#${thinking}`
}

// Fork mode reuses the parent session's request prefix so the provider cache can hit. That cache
// is keyed on the exact system prompt, tool list, and cwd, so this variant must NOT pass
// --system-prompt/--tools/--no-*/--no-context-files and must run in the PARENT cwd. The reflection
// persona and task prompt ride as the initial message (@file) instead of the system prompt.
export async function prepareReflectionForkSpawn(input: PrepareReflectionSpawnInput): Promise<ReflectionSpawnArgs> {
  const base = await prepareReflectionSpawn(input)
  const parentSessionId = input.parentSessionId
  if (parentSessionId === undefined) {
    throw new Error("fork-mode reflection requires the parent session id")
  }
  // Fork mode replaces the sandboxed argv wholesale, so it must re-apply the launch prefix the
  // base spawn resolved: without it the child is the bare interpreter and dies on senpi flags.
  // opencode-omo-plugin: senpi `--fork <부모 세션 파일>`은 `-s <부모 세션 id> --fork`이다. 부모와 같은 에이전트, 도구,
  // 플러그인으로 실행한다(provider cache가 맞도록). 첫 메시지는 omo처럼 task 파일 내용이다.
  const args = [
    ...resolveMemoryChildLaunch(input).prefixArgs,
    "run",
    "--standalone",
    "--archived",
    "-s",
    parentSessionId,
    "--fork",
    "--format",
    "json",
    "--auto",
    "-m",
    modelSelector(input.model, input.thinking),
    await readFile(base.paths.prompt, "utf8"),
  ]
  return {
    ...base,
    fork: { parentSessionId },
    args,
    env: {
      ...input.env,
      ...Object.fromEntries(
        Object.entries(base.env).filter(([name]) => name !== "OPENCODE_CONFIG_CONTENT" && name !== MEMORY_REFLECTION_PERSONA_ENV),
      ),
    },
    cwd: input.parentCwd ?? base.cwd,
  }
}

function resolveDreamTarget(worktree: string, targetDoc: string): string {
  if (isAbsolute(targetDoc) || /^[a-zA-Z]:[\\/]/.test(targetDoc) || !targetDoc.endsWith(".md")) {
    throw new TypeError("dream target must be a memory-repo-relative .md document")
  }
  const target = resolve(worktree, targetDoc)
  const confined = relative(resolve(worktree), target)
  if (
    !confined ||
    confined === ".." ||
    confined.startsWith(`..${sep}`) ||
    isAbsolute(confined) ||
    confined.split(sep).includes(".git")
  ) {
    throw new TypeError("dream target escapes the memory worktree")
  }
  return target
}

function buildTaskPrompt(run: ReservedRun, worktree: string, transcript: string): string {
  const focus = run.request.focus ? `\nFocus: ${run.request.focus}` : ""
  const target =
    run.request.targetDoc === undefined
      ? []
      : [`Document maintenance target: ${run.request.targetDoc}`, "Modify no memory document except this target."]
  return [
    "# Reflection mechanics",
    `MEMORY_DIR=${worktree}`,
    `TRANSCRIPT_PATH=${transcript}`,
    "Read the transcript payload, update only files under MEMORY_DIR, and commit every intended memory change.",
    ...target,
    "Do not modify Git administration files. Finish with a clean worktree.",
    `Trigger: ${run.request.trigger}${focus}`,
  ].join("\n")
}

async function writeSystemTokenEstimate(repoDir: string, destination: string): Promise<void> {
  const estimate = await estimateSystemTokens(repoDir)
  await writeFile(
    destination,
    `${JSON.stringify({ totalTokens: estimate.totalTokens, files: estimate.files }, null, 2)}\n`,
    "utf8",
  )
}

async function copyJsonOrEmpty(source: string, destination: string): Promise<void> {
  let content = "{}\n"
  try {
    content = await readFile(source, "utf8")
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error
  }
  await writeFile(destination, content, "utf8")
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined
  return typeof error.code === "string" ? error.code : undefined
}

function safeRunId(runId: string): string {
  const safe = basename(runId.trim())
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!safe || safe === "." || safe === "..") throw new TypeError("runId must contain a safe identifier")
  return safe.slice(0, 80)
}
