// senpi omo-senpi `components/memory/sandbox-engine-trust.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 플러그인의 가져오기 경로를 쓴다.
// - 이식 범위 밖인 trust-generation의 검사만 제외했다.

import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { readUsernsView, USERNS_ROOTS_ENV } from "../../src/memory/sandbox-trust-userns"
import { buildSandboxTransform } from "../../src/memory/sandbox"
import { rmSyncEfaultTolerant } from "./sandbox/teardown.test-support"
import type { ReflectionSpawnArgs } from "../../src/memory/worker/spawn"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSyncEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omo-sandbox-trust-")))
  roots.push(root)
  const worktree = join(root, "parent", "runtime", "worktree")
  const gitCommonDir = join(root, "parent", ".git")
  const payload = join(root, "payload", "transcript.json")
  // A host TMPDIR outside every writable bind is read-only inside the sandbox (EROFS), and one under /tmp is hidden by its tmpfs.
  const hostTmp = join(root, "host-tmp")
  for (const dir of [worktree, gitCommonDir, join(root, "payload"), hostTmp]) mkdirSync(dir, { recursive: true })
  writeFileSync(payload, "payload")
  return { root, worktree, gitCommonDir, payload, hostTmp }
}

function spawnArgs(setup: ReturnType<typeof fixture>, env: NodeJS.ProcessEnv, args: string[]): ReflectionSpawnArgs {
  return {
    attempt: 1,
    hardDeadlineAt: Date.now() + 30_000,
    category: "quick",
    conversationIds: ["conversation-a"],
    model: "fixture/model",
    command: process.execPath,
    args,
    cwd: setup.worktree,
    env,
    detached: true,
    paths: {
      sessionDir: dirname(setup.worktree),
      worktree: setup.worktree,
      gitCommonDir: setup.gitCommonDir,
      transcript: setup.payload,
      persona: join(dirname(setup.worktree), "persona.md"),
      prompt: join(dirname(setup.worktree), "prompt.md"),
    },
  }
}

test("#given a stale inherited attestation #when the Linux transform wraps the child #then TMPDIR is the sandbox tmpfs and the attestation is the launcher's own", async () => {
  // given
  const setup = fixture()
  const env = { PATH: process.env.PATH, HOME: setup.root, [USERNS_ROOTS_ENV]: "stale" }
  const transform = buildSandboxTransform({
    policy: "required",
    worktreeDir: setup.worktree,
    gitCommonDir: setup.gitCommonDir,
    payloadPaths: [setup.payload],
    command: "/bin/sh",
    env,
    platform: "linux",
    which: () => "/usr/bin/bwrap",
    probe: () => ({ usable: true }),
  })

  // when
  const result = await transform({ ...spawnArgs(setup, env, ["-c", "exit 0"]), command: "/bin/sh" })

  // then
  expect(result.env.TMPDIR).toBe("/tmp")
  const attested = result.env[USERNS_ROOTS_ENV]
  expect(attested).not.toBe("stale")
  // On an initial-namespace Linux host "/" is always attested (the launcher
  // walks to the root), so a transform that drops the variable must fail here
  // instead of passing through the undefined guard (#12120, #12119). Inside a
  // user namespace the launcher writes nothing and undefined stays acceptable.
  const paths = attested === undefined ? undefined : (JSON.parse(attested) as [string, string][]).map(([path]) => path)
  const inInitialNamespace = process.platform === "linux" && !readUsernsView(process.env).namespaced
  if (inInitialNamespace) {
    expect(paths).toContain("/")
  } else if (paths !== undefined) {
    expect(paths).toContain("/")
  }
})

test("#given the macOS sandbox #when it wraps the child #then it never writes the Linux attestation", async () => {
  // given
  const setup = fixture()
  const env = { PATH: process.env.PATH, HOME: setup.root, [USERNS_ROOTS_ENV]: "inherited" }
  const transform = buildSandboxTransform({
    policy: "required",
    worktreeDir: setup.worktree,
    gitCommonDir: setup.gitCommonDir,
    payloadPaths: [setup.payload],
    command: "/bin/sh",
    env,
    platform: "darwin",
    which: () => "/usr/bin/sandbox-exec",
  })

  // when
  const result = await transform({ ...spawnArgs(setup, env, ["-c", "exit 0"]), command: "/bin/sh" })

  // then
  expect(result.env[USERNS_ROOTS_ENV]).toBe("inherited")
})
