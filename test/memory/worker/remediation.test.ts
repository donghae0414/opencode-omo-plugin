// senpi omo-senpi `components/memory/worker/remediation.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { describe, expect, test } from "bun:test"

import { reflectionRemediation } from "../../../src/memory/worker/remediation"

describe("reflectionRemediation", () => {
  describe("#given a category_unavailable failure", () => {
    // 모델을 고르기 전에 실패하면 자식을 시작하지 않으므로 자식 로그도 없다.
    test("#when remediated #then it names the config escape hatches instead of a nonexistent child log", () => {
      const hint = reflectionRemediation(
        "category_unavailable",
        'Reflection category "quick" could not resolve a usable model (cause: model_unavailable); missing providers: kimi-coding, chatgpt-subscription',
      )

      expect(hint).toContain("categories.")
      expect(hint).toContain("/login")
      expect(hint).not.toContain("child-stderr.log")
    })
  })

  describe("#given the senpi child's verbatim model-not-found error", () => {
    // 이전 Senpi 실행의 모델 오류는 일반 자식 오류로 분류되었다.
    // "inspect child-stderr.log" hint that never names the actual cause.
    test("#when remediated #then it names the model the child could not see instead of the generic child log", () => {
      const hint = reflectionRemediation(
        "child_exit",
        'Error: Model "apitopia/z-ai/glm-5.2-ultrafast-unlocked" not found. Use --list-models to see available models.',
      )

      expect(hint).toContain("memory.reflection")
      expect(hint).not.toContain("child-stderr.log")
    })
  })

  describe("#given a pressure dream budget warning", () => {
    test("#when remediated #then it tells the next run to trim system memory below the supplied target", () => {
      expect(
        reflectionRemediation(
          "budget_not_met",
          "Committed system/ estimate is 90 tokens; pressure dream target is below 80 tokens",
        ),
      ).toBe(
        "run /dream again and trim or demote the largest system/ files until the committed estimate is below $SYSTEM_TOKEN_TARGET",
      )
    })
  })

  describe("#given a bubblewrap sandbox setup failure", () => {
    // bwrap 설정 단계에서 실패하면 자식이 없다. 실행 디렉터리도 이미 정리되었다.
    test("#when remediated #then the hint names the sandbox setting instead of the deleted child log", () => {
      const hint = reflectionRemediation("child_exit", "bwrap: setting up uid map: Permission denied")

      expect(hint).toContain("memory.reflection.sandbox")
      expect(hint).not.toContain("child-stderr.log")
    })

    test("#when the uid-map denial arrives without the bwrap prefix #then the sandbox hint still fires", () => {
      const hint = reflectionRemediation("child_exit", "setting up uid map: Permission denied")

      expect(hint).toContain("memory.reflection.sandbox")
      expect(hint).not.toContain("child-stderr.log")
    })

    test("#when bwrap fails setting up the namespace itself #then the sandbox hint fires and offers the host fix", () => {
      const hint = reflectionRemediation("child_exit", "bwrap: setting up namespace: Operation not permitted")

      expect(hint).toContain("memory.reflection.sandbox")
      expect(hint).toContain("user namespace")
    })

    test("#when a real user-namespace error is remediated #then the host fix comes first and disabling the sandbox is only a last resort", () => {
      const hint = reflectionRemediation(
        "child_exit",
        "bwrap: No permissions to creating new namespace, likely because the kernel does not allow non-privileged user namespaces. See https://deb.li/bubblewrap or https://deb.li/bubblewrap-sysctl.",
      )

      expect(hint).toContain("user namespace")
      expect(hint.indexOf("allow unprivileged user namespaces")).toBeGreaterThanOrEqual(0)
      expect(hint.indexOf("allow unprivileged user namespaces")).toBeLessThan(hint.indexOf("memory.reflection.sandbox"))
      expect(hint).toContain("last resort")
    })

    test("#when bwrap cannot find a bind source path #then it names the missing directory and never blames user namespaces or suggests turning the sandbox off (#10317)", () => {
      const hint = reflectionRemediation(
        "child_exit",
        "bwrap: Can't find source path /home/u/.omo/memory/agents/a1/runtime/reflection-sessions: No such file or directory",
      )

      expect(hint).toContain("/home/u/.omo/memory/agents/a1/runtime/reflection-sessions")
      expect(hint).toContain("mkdir")
      expect(hint).not.toContain("user namespace")
      expect(hint).not.toContain("memory.reflection.sandbox")
      expect(hint).not.toContain('"off"')
    })

    // bwrap은 메시지 뒤에 시스템 오류 문자열을 붙인다.
    // 이전 버전과 현재 버전은 namespace 권한 오류의 문구가 다르다.
    const REAL_USERNS_REFUSALS = [
      "bwrap: No permissions to creating new namespace, likely because the kernel does not allow non-privileged user namespaces. On e.g. debian this can be enabled with 'sysctl kernel.unprivileged_userns_clone=1'.",
      "bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces. On e.g. debian this can be enabled with 'sysctl kernel.unprivileged_userns_clone=1'.",
      "bwrap: Creating new namespace failed, likely because the kernel does not support user namespaces.  bwrap must be installed setuid on such systems.",
      "bwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)",
      "bwrap: Creating new namespace failed: No space left on device",
      "bwrap: Creating new namespace failed: Operation not permitted",
      "bwrap: setting up uid map: Permission denied",
      "bwrap: setting up gid map: Permission denied",
    ]
    for (const message of REAL_USERNS_REFUSALS) {
      test(`#when bwrap prints the real user-namespace refusal ${JSON.stringify(message.slice(0, 60))} #then the host fix comes first and "off" is only a last resort`, () => {
        const hint = reflectionRemediation("child_exit", message)

        expect(hint).toContain("allow unprivileged user namespaces")
        expect(hint.indexOf("allow unprivileged user namespaces")).toBeLessThan(
          hint.indexOf("memory.reflection.sandbox"),
        )
        expect(hint).toContain("last resort")
      })
    }

    test("#when the missing bind source path contains spaces #then the whole path is named and quoted in the mkdir advice", () => {
      const hint = reflectionRemediation(
        "child_exit",
        "bwrap: Can't find source path /home/u/My Memory/runtime/reflection-sessions: No such file or directory",
      )

      expect(hint).toContain("mkdir -p '/home/u/My Memory/runtime/reflection-sessions'")
      expect(hint).not.toContain("user namespace")
    })

    test("#when the missing bind source path contains a single quote #then the mkdir advice still names exactly that path when pasted into a shell", () => {
      const hint = reflectionRemediation(
        "child_exit",
        "bwrap: Can't find source path /home/u/it's mine/runtime/reflection-sessions: No such file or directory",
      )

      expect(hint).toContain("mkdir -p '/home/u/it'\\''s mine/runtime/reflection-sessions'")
    })

    test("#when bwrap fails for an unrelated reason #then it does not blame user namespaces or suggest turning the sandbox off", () => {
      const hint = reflectionRemediation("child_exit", "bwrap: execvp senpi: Permission denied")

      expect(hint).not.toContain("user namespace")
      expect(hint).not.toContain('"off"')
    })
  })

  describe("#given a model-admission exhaustion reported as spawn_failed", () => {
    // 모델 후보 소진과 실행 파일 탐색 실패의 이유 코드는 모두 spawn_failed이다.
    // attempted:<models>가 있으면 모델 후보 소진으로 구분한다.
    const attempted = "attempted:openai/gpt-5.6-luna-fast,apitopia/kimi-for-coding-highspeed,anthropic/claude-haiku-4-5"

    test("#when every candidate was rate limited #then the hint names the provider outage instead of SENPI_BIN", () => {
      // 세 후보를 모두 거부한 뒤 park 상태에 남긴 실패 상세이다.
      const detail = `provider_unavailable:OpenAI API error (429): {"type":"usage_limit_reached","message":"The usage limit has been reached"} | 503: {"message":"All providers are temporarily cooling down"} | {"type":"error","error":{"type":"rate_limit_error","message":"All tokens rate limited"}}; ${attempted}`

      const hint = reflectionRemediation("spawn_failed", detail)

      expect(hint).toContain("provider")
      expect(hint).toContain("/reflect")
      expect(hint).not.toContain("SENPI_BIN")
      expect(hint).not.toContain("child-stderr.log")
    })

    test("#when a candidate had no credentials #then the login hint fires instead of SENPI_BIN", () => {
      // 이전의 spawn_failed 처리에서 가려진 auth_missing 사례이다.
      const hint = reflectionRemediation("spawn_failed", `auth_missing:chatgpt-subscription,kimi-coding; ${attempted}`)

      expect(hint).toContain("/login")
      expect(hint).not.toContain("SENPI_BIN")
    })

    test("#when the prompt overflowed every candidate #then the hint names the context escape hatches", () => {
      // 이전에는 문맥 초과도 자식 로그를 안내했다.
      const hint = reflectionRemediation(
        "spawn_failed",
        `context_overflow:prompt is 412000 tokens, limit is 272000; ${attempted}`,
      )

      expect(hint).toContain("memory.reflection")
      expect(hint).not.toContain("SENPI_BIN")
      expect(hint).not.toContain("child-stderr.log")
    })

    test("#when the exhaustion kind is unrecognized #then it still avoids SENPI_BIN and the nonexistent child log", () => {
      // 알 수 없는 오류 종류에도 후보 목록을 둔다.
      const hint = reflectionRemediation("spawn_failed", `something_new:upstream said no; ${attempted}`)

      expect(hint).not.toContain("SENPI_BIN")
      expect(hint).not.toContain("child-stderr.log")
    })
  })

  describe("#given the pre-existing failure taxonomies", () => {
    test("#when the child could not see the model #then the category/model hint is kept", () => {
      expect(reflectionRemediation("child_exit", "Model not found: apitopia/kimi")).toContain("memory.reflection")
    })

    test("#when spawn failed #then the SENPI_BIN hint is kept", () => {
      expect(reflectionRemediation("spawn_failed", "execvp ENOENT")).toContain("SENPI_BIN")
    })

    test("#when no launcher could be resolved at all #then the SENPI_BIN hint is kept", () => {
      // 실행 파일 탐색 오류에는 시도한 모델 목록이 없다.
      expect(reflectionRemediation("spawn_failed", "Unable to resolve a runnable Senpi launcher")).toContain(
        "SENPI_BIN",
      )
    })

    test("#when a running child dies on a missing file #then the hint points at the child log, not SENPI_BIN", () => {
      // 자식은 시작했다. 찾지 못한 것은 자식이 열려던 파일이다.
      const detail = "ENOENT: no such file or directory, open '/opt/omo-runtime/dist/modes/interactive/theme/dark.json'"

      const hint = reflectionRemediation("child_exit", detail)

      expect(hint).not.toContain("SENPI_BIN")
      expect(hint).toContain("child-stderr.log")
    })

    test("#when nothing matches #then the child log hint remains the default for post-spawn failures", () => {
      expect(reflectionRemediation("child_exit", "exit code 1")).toContain("child-stderr.log")
    })
  })
})
