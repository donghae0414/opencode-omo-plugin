# 규칙 주입

프로젝트와 홈의 규칙 파일을 에이전트에게 줍니다. senpi의 rules(pi-rules)와 같은 규칙 파일 형식과 같은 선택 규칙을 씁니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 규칙 파일

- 규칙 폴더의 `.md`·`.mdc` 파일은 규칙입니다. 하위 폴더도 찾습니다. 아래 순서가 넣는 순서입니다.
  - 프로젝트: `.opencode-omo/rules`, `.pi/rules`, `.omo/rules`, `.claude/rules`, `.cursor/rules`, `.github/instructions`
  - 홈: `~/.opencode-omo/rules`, `~/.pi/rules`, `~/.omo/rules`, `~/.opencode/rules`, `~/.claude/rules`
- 이 플러그인의 폴더(`.opencode-omo/rules`)가 맨 앞입니다. senpi가 자기 폴더 `.pi/rules`를 `.omo/rules` 앞에 둔 것과 같은 방식입니다. 다른 폴더의 순서는 senpi와 같습니다. 같은 이름의 규칙이 두 폴더에 있으면 둘 다 넣습니다. 앞 폴더의 규칙이 먼저 옵니다.
- 한 파일 규칙도 있습니다: `.github/copilot-instructions.md`, `AGENTS.md`, `CLAUDE.md`, `CONTEXT.md`, 그리고 홈의 `~/.config/opencode/AGENTS.md`(없으면 `~/.claude/CLAUDE.md`).
- 플러그인은 규칙 파일을 읽기만 합니다. 규칙 파일을 쓰거나 바꾸지 않습니다.
- frontmatter의 키:

| 키 | 뜻 |
|----|----|
| `alwaysApply: true` | 언제나 적용합니다. 시스템 프롬프트에 들어갑니다. |
| `globs` | 이 패턴에 맞는 파일을 다룰 때 적용합니다. 문자열, 쉼표로 나눈 문자열, 배열을 받습니다. `!`로 시작하는 패턴은 제외 패턴입니다. |
| `paths`, `applyTo` | `globs`와 같습니다(Claude, Copilot 이름). |
| `description` | 설명입니다. 선택에는 쓰지 않습니다. |

## 동작

- 정적 주입: 모든 요청의 시스템 프롬프트 끝에 `<project_rules>` 블록을 넣습니다. 블록에는 프로젝트 루트의 한 파일 규칙(처음 있는 파일 하나), `alwaysApply` 규칙, 홈의 한 파일 규칙이 있습니다.
- opencode가 시스템 프롬프트에 이미 넣은 지시문 파일(AGENTS.md, CLAUDE.md, 설정의 `instructions`)은 블록에 다시 넣지 않습니다.
- 동적 주입: `read`, `edit`, `write`, `patch`가 성공하면, 그 파일의 폴더부터 저장소 루트까지의 규칙 중 맞는 규칙을 도구 결과 뒤에 넣습니다. 규칙의 패턴은 그 규칙 폴더가 있는 위치를 기준으로 맞춥니다.
- 하위 폴더의 AGENTS.md(없으면 CLAUDE.md)는 프로젝트 안 파일의 `read` 뒤에는 opencode가 넣습니다. 프로젝트 밖 파일의 `read`, 그리고 `edit`, `write`, `patch` 뒤에는 플러그인이 opencode와 같은 형식의 메시지로 넣습니다. opencode는 프로젝트 밖 파일의 `read`에는 지시문을 찾지 않습니다. 그래서 같은 파일은 한 번만 들어갑니다.
- 같은 규칙은 세션에서 한 번만 넣습니다. 시스템 프롬프트에 있는 규칙도 다시 넣지 않습니다. 규칙 파일을 고치면 고친 규칙을 다시 넣습니다. 압축이 끝나면 다시 넣을 수 있습니다.
- 규칙 하나는 `max_rule_chars`에서 자르고, 한 블록은 `max_result_chars`를 넘지 않습니다. 자른 규칙의 끝에는 전체 규칙 파일의 경로가 있습니다.
- 동적 주입을 하면 TUI에 `Project rules · <경로>` 알림이 보입니다. 알림에는 넣은 규칙의 경로가 있습니다. 알림은 세션 기록에 남지 않습니다.
- Code Mode 스크립트 안의 도구 호출에는 넣지 않습니다.

## 설정

| 키 | 기본값 | 효과 |
|----|--------|------|
| `rules.mode` | `"both"` | senpi의 `pi-rules-mode`입니다. `"static"`은 정적 주입만, `"dynamic"`은 동적 주입만 합니다. `"off"`는 규칙 주입을 끕니다. |
| `rules.max_rule_chars` | `12000` | 규칙 하나의 최대 글자 수입니다. |
| `rules.max_result_chars` | `40000` | 한 블록의 최대 글자 수입니다. |

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.
