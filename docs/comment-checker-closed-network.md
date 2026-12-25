# 폐쇄망에서 플러그인과 comment-checker 준비

comment-checker 훅은 두 곳에서만 바이너리를 찾는다.

1. `OMO_COMMENT_CHECKER_BIN`. 있는 파일의 절대 경로일 때만 쓴다.
2. `@code-yeongyu/comment-checker` 0.8.2 의존성의 플랫폼 패키지 `@code-yeongyu/comment-checker-<os>-<cpu>`. 네이티브 바이너리는 이 패키지에 있다.

플러그인은 `PATH`와 omo 공유 캐시(`~/.cache/oh-my-opencode/bin`)에서 찾지 않는다. 실행 중에 바이너리를 받지도 않는다. 바이너리가 없으면 opencode 로그에 한 줄을 남기고 검사를 하지 않는다. 편집은 정상으로 계속된다.

npm 플랫폼 패키지는 darwin-arm64, darwin-x64, linux-arm64, linux-x64, win32-x64의 다섯 개이다.

## 절차

폐쇄망 PC에서는 네트워크로 플러그인을 설치할 수 없다. 그래서 인터넷에 연결된 머신에서 플러그인 디렉터리를 의존성과 함께 만들고, 그 디렉터리를 폐쇄망 PC로 옮긴다.

### 1. 인터넷에 연결된 머신에서 디렉터리를 만든다

플러그인 저장소를 체크아웃하고 의존성을 설치한다.

```sh
git clone https://github.com/donghae0414/opencode-omo-plugin.git
cd opencode-omo-plugin
git checkout <커밋 SHA 또는 태그>
bun install
```

- 폐쇄망 PC와 OS, CPU가 같은 머신에서는 `bun install`만 실행한다. 그 머신의 플랫폼 패키지가 설치된다.
- 다른 플랫폼의 머신에서는 폐쇄망 PC의 OS와 CPU를 지정한다. 다음 예는 대상이 linux-x64이다.

  ```sh
  bun install --os linux --cpu x64
  ```

  이 명령은 `node_modules/@code-yeongyu/comment-checker-linux-x64/bin/comment-checker`(x86-64 ELF)를 설치한다. linux-arm64 머신에서 실행해 확인했다. 대상 플랫폼의 바이너리만 설치된다. 그래서 이 디렉터리는 만든 머신에서는 바이너리를 찾지 못할 수 있다.
- bun은 신뢰하지 않는 패키지의 postinstall을 실행하지 않는다(`Blocked 2 postinstalls`). comment-checker의 postinstall은 플랫폼 패키지가 없을 때만 GitHub에서 받는다. 플랫폼 패키지가 설치되었으면 이 스크립트는 필요 없다.
- 플랫폼 패키지만 이름으로 설치하면(`bun add @code-yeongyu/comment-checker-linux-x64@0.8.2`) 동작하지 않는다. bun은 지원하지 않는 플랫폼이라고 건너뛴다.

`node_modules`를 포함한 디렉터리 전체를 묶는다.

```sh
cd ..
tar -czf opencode-omo-plugin.tgz opencode-omo-plugin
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

opencode는 이 디렉터리에서 플러그인을 바로 로드한다. 플러그인을 로드하고 comment-checker를 실행할 때 네트워크를 쓰지 않는다. 네트워크 네임스페이스(`unshare -rn`)에서 모델 API 호스트만 허용하고 opencode 2.5.1을 실행해 확인했다(E26).

### 3. 플랫폼 패키지가 없는 플랫폼

다섯 플랫폼 밖의 머신(예: musl Linux, Windows arm64)에는 npm 플랫폼 패키지가 없다. 그 머신용 바이너리를 [comment-checker](https://github.com/code-yeongyu/go-claude-code-comment-checker)에서 빌드하거나 구한다. 그 다음에 opencode를 실행하는 환경에서 `OMO_COMMENT_CHECKER_BIN`에 바이너리의 절대 경로를 넣는다.

```sh
export OMO_COMMENT_CHECKER_BIN=/opt/comment-checker/comment-checker
```

이 값은 의존성 패키지보다 먼저 쓰인다. 다른 플랫폼에서 만든 디렉터리에 대상 머신의 바이너리가 없을 때도 이 방법을 쓸 수 있다.
