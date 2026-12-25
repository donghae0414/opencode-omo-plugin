# 폐쇄망에서 플러그인과 네이티브 바이너리 준비

플러그인에는 네이티브 바이너리가 든 의존성이 두 개 있다. 두 바이너리는 플랫폼마다 다르다.

| 의존성 | 쓰는 기능 | 플랫폼 패키지 |
|---|---|---|
| `@code-yeongyu/comment-checker` 0.8.2 | comment-checker 훅 | `@code-yeongyu/comment-checker-<os>-<cpu>`: darwin-arm64, darwin-x64, linux-arm64, linux-x64, win32-x64 |
| `@ast-grep/cli` 0.51.3 | `ast_grep_search`, `ast_grep_rewrite`, `ast_grep_scan` 도구 | `@ast-grep/cli-<os>-<cpu>[-<libc>]`: darwin-arm64, darwin-x64, linux-arm64-gnu, linux-x64-gnu, linux-arm64-musl, linux-x64-musl, win32-arm64-msvc, win32-ia32-msvc, win32-x64-msvc |

comment-checker 훅은 두 곳에서만 바이너리를 찾는다.

1. `OMO_COMMENT_CHECKER_BIN`. 있는 파일의 절대 경로일 때만 쓴다.
2. `@code-yeongyu/comment-checker` 의존성의 플랫폼 패키지.

ast-grep 도구는 `@ast-grep/cli`의 플랫폼 패키지에서만 바이너리를 찾는다. Linux에서는 실행하는 머신의 libc(glibc 또는 musl)에 맞는 패키지(`-gnu` 또는 `-musl`)를 찾는다. ast-grep에는 바이너리 경로를 지정하는 환경 변수가 없다.

플러그인은 `PATH`와 omo 공유 캐시(`~/.cache/oh-my-opencode/bin`)에서 찾지 않는다. 실행 중에 바이너리를 받지도 않는다. 바이너리가 없거나 시작하지 못하면 다음과 같이 된다. 두 경우 모두 편집과 다른 기능은 정상으로 계속된다.

- comment-checker: opencode 로그에 한 줄을 남기고 검사를 하지 않는다.
- ast-grep: 도구 호출마다 `BINARY_NOT_FOUND`와 그 이유를 돌려준다.

## 절차

폐쇄망 PC에서는 네트워크로 플러그인을 설치할 수 없다. 그래서 인터넷에 연결된 머신에서 플러그인 디렉터리를 의존성과 함께 만들고, 그 디렉터리를 폐쇄망 PC로 옮긴다.

### 1. 인터넷에 연결된 머신에서 디렉터리를 만든다

플러그인 저장소를 체크아웃하고 의존성을 설치한다.

```sh
git clone https://github.com/donghae0414/opencode-omo-plugin.git
cd opencode-omo-plugin
git checkout <커밋 SHA 또는 태그>
bun install --production
```

- `--production`은 개발 의존성을 설치하지 않는다. 플러그인을 실행할 때는 개발 의존성이 필요 없다.
- 폐쇄망 PC와 OS, CPU, libc가 같은 머신에서는 다른 옵션이 필요 없다. 그 머신의 플랫폼 패키지가 설치된다.
- 다른 플랫폼의 머신에서는 폐쇄망 PC의 OS와 CPU를 지정한다. 다음 예는 대상이 glibc를 쓰는 linux-x64이다.

  ```sh
  bun install --production --os linux --cpu x64
  ```

  이 명령은 x86-64 ELF 두 개를 설치한다: `node_modules/@code-yeongyu/comment-checker-linux-x64/bin/comment-checker`와 `node_modules/@ast-grep/cli-linux-x64-gnu/ast-grep`. 대상 플랫폼의 바이너리만 설치된다. 그래서 이 디렉터리는 만든 머신에서는 바이너리를 찾지 못할 수 있다.
- bun은 `--libc`를 지정하지 않으면 만드는 머신의 libc를 쓴다. 대상 Linux가 musl(예: Alpine)이면 `--libc musl`을 추가한다.

  ```sh
  bun install --production --os linux --cpu x64 --libc musl
  ```

  이 명령은 `@ast-grep/cli-linux-x64-musl`을 설치한다. comment-checker에는 musl 패키지가 없다. bun은 glibc용 `comment-checker-linux-x64`를 설치하고, 이 바이너리는 musl 머신에서 시작하지 못한다. 그래서 musl 머신에서는 3절의 `OMO_COMMENT_CHECKER_BIN`도 설정한다.
- bun은 신뢰하지 않는 패키지의 postinstall을 실행하지 않는다(`Blocked 2 postinstalls`). 두 스크립트는 `@ast-grep/cli`와 `@code-yeongyu/comment-checker`의 것이다. 플러그인에는 두 스크립트가 필요 없다.
  - comment-checker의 postinstall은 플랫폼 패키지가 없을 때만 GitHub에서 바이너리를 받는다.
  - ast-grep의 postinstall은 플랫폼 패키지의 바이너리를 `@ast-grep/cli`의 `ast-grep`, `sg` 파일 위에 복사한다. 플러그인은 이 파일들을 실행하지 않는다. 플러그인은 플랫폼 패키지의 바이너리 경로를 바로 실행한다.
- 플랫폼 패키지만 이름으로 설치하면(`bun add @code-yeongyu/comment-checker-linux-x64@0.8.2`) 동작하지 않는다. bun은 지원하지 않는 플랫폼이라고 건너뛴다.

`node_modules`를 포함한 디렉터리 전체를 묶는다. `.git`은 실행에 필요 없으므로 뺀다.

```sh
cd ..
tar --exclude=.git -czf opencode-omo-plugin.tgz opencode-omo-plugin
```

### 2. 폐쇄망 PC에서 디렉터리를 설정한다

묶음을 풀고, `opencode.json`의 `plugins`에 그 디렉터리의 절대 경로를 넣는다.

```sh
tar -xzf opencode-omo-plugin.tgz -C /opt
```

```json
{
  "plugins": ["-opencode.goal", "/opt/opencode-omo-plugin"]
}
```

opencode는 이 디렉터리에서 플러그인을 바로 로드한다. 플러그인을 로드하고 comment-checker와 ast-grep을 실행할 때 네트워크를 쓰지 않는다.

### 3. 플랫폼 패키지가 없는 플랫폼

comment-checker의 다섯 플랫폼 밖의 머신(예: musl Linux, Windows arm64)에는 npm 플랫폼 패키지가 없다. 그 머신용 바이너리를 [comment-checker](https://github.com/code-yeongyu/go-claude-code-comment-checker)에서 빌드하거나 구한다. 그 다음에 opencode를 실행하는 환경에서 `OMO_COMMENT_CHECKER_BIN`에 바이너리의 절대 경로를 넣는다.

```sh
export OMO_COMMENT_CHECKER_BIN=/opt/comment-checker/comment-checker
```

이 값은 의존성 패키지보다 먼저 쓰인다. 다른 플랫폼에서 만든 디렉터리에 대상 머신의 바이너리가 없을 때도 이 방법을 쓸 수 있다.

ast-grep의 아홉 플랫폼 밖의 머신에서는 ast-grep 도구를 쓸 수 없다. 다른 기능은 동작한다.

## 확인한 내용

다음 내용을 실제로 실행해 확인했다.

- linux-arm64 머신에서 1절처럼(`bun install --production`, `.git` 제외) 만든 묶음을 다른 디렉터리에 풀었다. 그 디렉터리를 `plugins`의 절대 경로로 opencode 2.5.1에 로드했다. ast-grep 검색과 다시 쓰기(E16, E19)와 comment-checker 경고(E26)가 동작했다. 또 `bun install`로 만든 묶음으로 E26을 네트워크 네임스페이스(`unshare -rn`)에서 모델 API 호스트만 허용하고 실행했다.
- linux-arm64 머신에서 `bun install --os linux --cpu x64`로 만든 디렉터리를 1절처럼 묶었다. 그 묶음을 네트워크가 없는 linux/amd64 컨테이너(Debian 12, glibc)에서 풀었다. 플러그인의 ast-grep 도구 코드로 검색과 다시 쓰기 적용을 하고, 플러그인의 comment-checker 코드로 주석 경고를 받았다. `--production`과 `--exclude=.git`으로 만든 묶음에서도 같았다.
- 같은 방법으로 `--libc musl`을 추가해 만든 묶음을 Alpine linux/amd64 컨테이너에서 확인했다. ast-grep 도구는 동작했다. comment-checker 바이너리는 시작하지 못했고, 플러그인은 검사를 하지 않았다. `--libc musl` 없이 만든 묶음에서는 ast-grep 도구가 `BINARY_NOT_FOUND`를 돌려주었다.
