# 카테고리 에이전트

플러그인은 senpi의 카테고리 아홉 개를 서브에이전트로 추가합니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 카테고리

카테고리는 `visual-engineering`, `artistry`, `ultrabrain`, `deep`, `architect`, `quick`, `unspecified-low`, `unspecified-high`, `writing`입니다. 메인 에이전트는 `task(category: ...)`로 카테고리를 시작합니다. 메인 에이전트는 `task` 도구 설명의 카테고리 목록에서 카테고리를 봅니다. 이 목록에는 senpi의 설명과 호출한 에이전트용 안내가 있습니다. 새 카테고리 자식 세션은 자기 프롬프트 뒤에 senpi의 카테고리 텍스트를 받습니다.

## 모델 선택 규칙

- **카테고리**는 위의 서브에이전트 아홉 개입니다. 각 카테고리는 `categories.<name>.model`에서 실행합니다. 모델이 없으면 그 카테고리를 호출한 세션의 모델에서 실행합니다. 기본 모델과 대체 모델 목록은 없습니다.
- **`deep`**은 아홉 카테고리 중 하나입니다. 다른 특별한 점은 없습니다.
- **`gate-reviewer`**는 카테고리가 아닌 별도의 서브에이전트입니다. 이 서브에이전트는 `categories.deep`의 모델을 빌립니다. 그 모델이 없으면 `categories.unspecified-high`의 모델을 빌립니다. 빌린 모델은 variant `high`로 실행합니다. 두 카테고리 모두 모델이 없으면 호출한 에이전트의 모델에서 실행합니다.
- `gate-reviewer`에는 플러그인의 `categories`만 적용합니다. opencode의 `agents.deep`은 `deep` 서브에이전트를 바꿉니다. `gate-reviewer`는 바꾸지 않습니다.
- opencode의 `agents.gate-reviewer.model`(`"<provider>/<model>#<variant>"`)은 `gate-reviewer`를 직접 설정합니다. 이 설정은 위의 모든 규칙보다 우선합니다.
- **`plan-consultant`**와 **`plan-reviewer`**에는 자기 모델이 없습니다. 이 두 에이전트는 카테고리를 빌리지 않습니다. 두 에이전트는 opencode의 `agents.plan-consultant.model`과 `agents.plan-reviewer.model`에서 실행합니다. 이 설정이 없으면 호출한 에이전트의 모델에서 실행합니다. 대체 모델 목록은 없습니다. omo와 같이, `task`는 이 내장 에이전트에 대한 `model`을 거부합니다.

`gate-reviewer`는 [gate-reviewer](../gate-reviewer/README.md)에, 두 계획 에이전트는 [계획 에이전트](../plan-agents/README.md)에 설명이 있습니다.

## 설정 예

다음 `opencode.json`은 모든 카테고리, `gate-reviewer`, `plan-consultant`, `plan-reviewer`를 senpi의 기본 모델로 설정합니다. 두 계획 에이전트에는 senpi 모델 목록의 첫 항목을 씁니다. 모델 id는 사용자의 제공자와 모델로 바꿉니다.

```json
{
  "plugins": [
    "-opencode.goal",
    {
      "package": "github:donghae0414/opencode-omo-plugin#main",
      "options": {
        "categories": {
          "visual-engineering": { "model": "google/gemini-4-argon", "variant": "low" },
          "artistry": { "model": "anthropic/claude-fable-5-2", "variant": "max" },
          "ultrabrain": { "model": "openai/gpt-6.3-astra", "variant": "max" },
          "deep": { "model": "openai/gpt-6.3-astra", "variant": "medium" },
          "architect": { "model": "anthropic/claude-fable-5-2", "variant": "xhigh" },
          "quick": { "model": "openai/gpt-6-luna-fast", "variant": "low" },
          "unspecified-low": { "model": "anthropic/claude-sonnet-5-5", "variant": "medium" },
          "unspecified-high": { "model": "anthropic/claude-opus-5-5", "variant": "medium" },
          "writing": { "model": "google/gemini-4-argon", "variant": "low" }
        }
      }
    }
  ],
  "agents": {
    "gate-reviewer": { "model": "openai/gpt-6.3-astra#high" },
    "plan-consultant": { "model": "anthropic/claude-fable-5-2#max" },
    "plan-reviewer": { "model": "openai/gpt-6.3-astra#xhigh" }
  }
}
```

## 설정

| 키 | 기본값 | 효과 |
|----|--------|------|
| `categories` | `{}` | 카테고리 이름별 설정입니다. 알 수 없는 카테고리 이름은 서버 로그에 보고하고 무시합니다. |
| `categories.<name>.model` | 없음 | 모델입니다. `"<provider>/<model>"` 형식으로 씁니다. |
| `categories.<name>.variant` | 없음 | `model`의 variant입니다. omo의 `reasoning`이나 `reasoningEffort` 대신 이 키를 씁니다. |
| `categories.<name>.prompt_append` | 없음 | senpi의 카테고리 텍스트 뒤에 붙는 텍스트입니다. |
| `categories.<name>.disable` | 없음 | `true`이면 카테고리 에이전트를 제거합니다. |
| `categories.<name>.description` | 없음 | senpi의 설명을 바꿉니다. 호출한 에이전트용 안내는 남습니다. |
| `categories.<name>.tools` | 없음 | opencode 권한 동작 이름(`shell`, `edit`, `webfetch` 등)입니다. 각 값은 `true`(허용) 또는 `false`(거부)입니다. 도구 이름이 아닙니다. opencode는 `write`를 `edit`로 검사합니다. 따라서 `edit: false`는 쓰기를 막고, `write: false`는 막지 않습니다. 거부는 전역 `permission`의 허용보다 우선합니다. |
| `categories.<name>.models` | 없음 | 모델 목록입니다. 카테고리 에이전트는 이 키를 읽지 않습니다. [메모리](../memory/README.md)의 모델 사다리만 이 키를 읽습니다. |
| `categories.<name>.fallback_models` | 없음 | 대체 모델 하나 또는 목록입니다. 카테고리 에이전트는 이 키를 읽지 않습니다. [메모리](../memory/README.md)의 모델 사다리만 이 키를 읽습니다. |

`temperature`, `reasoningEffort` 같은 다른 omo 키에는 대응하는 opencode 에이전트 필드가 없습니다. 플러그인은 이 키를 서버 로그에 보고하고 무시합니다. opencode의 `agents.<category>`에 있는 설정은 `categories`의 같은 설정보다 우선합니다.

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.
