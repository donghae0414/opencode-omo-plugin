# LSP 도구

플러그인은 `lsp_diagnostics`, `lsp_goto_definition`, `lsp_find_references`, `lsp_symbols`를 네이티브 도구로 제공합니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 도구

| 도구 | 용도 |
|------|-----|
| `lsp_diagnostics` | 파일 하나의 오류, 경고, 힌트. 또는 디렉터리 하나의 오류, 경고, 힌트(한 언어의 파일 최대 50개) |
| `lsp_goto_definition` | 한 위치에 있는 심볼이 정의된 곳 |
| `lsp_find_references` | 한 위치에 있는 심볼의 모든 참조 |
| `lsp_symbols` | 파일의 개요. 또는 `query`로 하는 워크스페이스 심볼 검색 |

위치는 1부터 세는 `line`과 0부터 세는 `character`를 씁니다. 상대 경로는 세션의 디렉터리에서 시작합니다.

## 언어 서버

도구는 처음 쓸 때 언어 서버를 시작합니다. 같은 프로젝트 루트에서는 그 서버를 다시 씁니다. 쓰지 않는 서버는 5분 뒤에 멈춥니다. 플러그인을 내리면 모든 서버가 멈춥니다.

도구에는 자주 쓰는 서버의 정의가 들어 있습니다(`typescript-language-server`, `pyright`, `gopls`, `rust-analyzer` 등). 서버는 설치되어 있어야 하고 `PATH`(또는 프로젝트의 `node_modules/.bin`)에 있어야 합니다.

도구는 opencode 설정의 `lsp` 키도 읽습니다. opencode 2.5.1은 이 키를 받지만 아직 쓰지 않습니다.

```json
{
  "lsp": {
    "typescript": { "command": ["typescript-language-server", "--stdio"] },
    "my-lang": { "command": ["my-lang-ls", "--stdio"], "extensions": [".mylang"] },
    "pyright": { "disabled": true }
  }
}
```

내장 id를 쓴 항목은 그 서버의 명령이나 확장자를 바꿉니다. `disabled: true`는 서버 하나를 끕니다. `"lsp": false`는 모든 서버를 끕니다.

플러그인은 전역 설정(`~/.config/opencode/opencode.json`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`)과 프로젝트의 `opencode.json` / `.opencode/opencode.json`을 읽습니다. 가까운 설정이 먼저입니다. `{env:...}`와 `{file:...}` 치환은 적용하지 않습니다.

`command`와 `env`는 전역 설정만 정할 수 있습니다. 그래서 복제한 저장소가 도구에게 임의의 프로그램을 실행시킬 수 없습니다. 프로젝트 항목은 내장 서버를 조정할 수 있습니다(`extensions`, `priority`, `initialization`, `disabled`). 프로젝트 항목의 `command`와 `env`는 무시합니다. 내장되지 않은 서버의 항목은 건너뜁니다. 무시한 항목마다 서버 로그에 경고가 하나 남습니다.

## 편집 뒤 진단

opencode의 `write`, `edit`, `patch` 도구가 성공하면, 플러그인은 편집한 파일마다 `lsp_diagnostics`(오류만)로 검사합니다. 오류가 있으면 도구 결과에 `LSP errors detected in <file>, please fix:`로 붙입니다. 그래서 모델은 타입 오류를 그 오류를 만든 편집 바로 뒤에 봅니다.

서버가 없는 파일 유형은 그 세션의 나머지 동안 건너뜁니다. 설치되지 않은 서버는 한 번만 알립니다. `lsp.diagnostics: false`, `lsp.enabled: false`, 또는 `disabled_tools`의 `lsp_diagnostics`가 이 검사를 끕니다.

explore 프롬프트는 등록된 LSP 도구만 이름으로 말합니다. 그래서 `lsp.enabled: false`이거나 `disabled_tools`에 `lsp_*` 이름이 있으면, 이 프롬프트는 모델에게 없는 도구를 부르라고 하지 않습니다.

## 설정

| 키 | 기본값 | 효과 |
|---|---|---|
| `lsp.enabled` | `true` | `false`이면 `lsp_*` 도구를 하나도 등록하지 않고 편집 뒤 진단을 끕니다. |
| `lsp.diagnostics` | `true` | `false`이면 편집 뒤 진단을 끕니다. |

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.

## 한계

- 편집 뒤 진단은 opencode의 `write`, `edit`, `patch` 도구만 따릅니다. 셸 명령이 바꾼 파일은 검사하지 않습니다.
