---
title: 설치
---

# 설치

Lumiverse는 자신의 컴퓨터에서 실행됩니다. 빠른 JavaScript 런타임인 **Bun**이 필요하며 설정에는 약 2분이 걸립니다.

---

## 요구 사항

- **Bun** v1.5.0 이상 — [Bun 설치](https://bun.sh)(시작 스크립트는 Bun이 없으면 자동 설치하고 이전 버전은 최신 안정 버전으로 자동 업그레이드합니다.)
- 최신 웹 브라우저(Chrome, Firefox, Edge, Safari)
- 하나 이상의 AI 프로바이더(OpenAI, Anthropic, Google 등)의 API 키

!!! note "운영체제"
    Lumiverse는 **macOS**, **Linux**, **Windows**, **Termux**(Android)에서 작동합니다.

!!! note "Linux 데스크톱 오디오"
    Linux에서 Lumiverse Desktop을 사용한다면 Debian/Ubuntu, Fedora, Arch Linux용 GStreamer 플러그인 설치 명령은 [Linux 오디오 설정](desktop-tray.md#audio-is-silent-on-linux)을 보세요.

---

## 설치와 실행

단계별 설명은 [데스크톱 설치](desktop-installation.md) 또는 [Android / Termux](android-installation.md)를 보세요.

### 1. 저장소 복제

```bash
git clone https://github.com/prolix-oc/Lumiverse.git
cd Lumiverse
```

### 2. 선택 사항: Nix 셸 진입

flakes를 켠 **Nix** 또는 **NixOS**를 사용한다면 저장소의 `flake.nix`를 이용할 수 있습니다. Bun, Node.js/npm, Git, SQLite, FFmpeg, `pkg-config`, Python 3와 Lumiverse에서 쓰는 일반적인 네이티브 라이브러리가 포함됩니다.

```bash
nix develop
```

셸이 열리면 아래의 일반 시작 명령으로 계속하세요.

### 3. 서버 시작

=== "macOS / Linux"

    ```bash
    chmod +x start.sh
    ./start.sh
    ```

=== "Windows"

    !!! warning "Windows 셸 요구 사항"
        **Terminal**(Windows 11) 또는 **PowerShell**(Windows 10)을 **반드시** 사용해야 합니다. 명령 프롬프트(`cmd.exe`)는 지원하지 않습니다.

        처음 PowerShell 스크립트를 실행한다면 먼저 실행 차단을 해제하세요.

        ```powershell
        Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
        ```

    ```powershell
    .\start.ps1
    ```

=== "Termux (Android)"

    ```bash
    chmod +x start.sh
    ./start.sh
    ```

    스크립트는 Termux를 자동 감지해 필요한 패키지(`glibc-repo`, `glibc-runner`, `proot`)를 설치합니다. 3단계 실행 전략으로 기기에서 Bun을 실행할 최적의 방법을 찾은 뒤, 정확한 `proot` 래핑 경로를 검증해 나중에 `bun install`에 사용합니다. Bun이 1.5.0보다 오래되었으면 시작 시 `bun-termux` 관리자로 Bun 런타임과 래퍼를 모두 원자적으로 업데이트한 뒤 계속합니다.

    `grun bun --version`은 작동하지만 네이티브 Termux 설치 경로가 여전히 깨져 있다면 `start.sh`는 첫 실행 설정을 계속하기 전에 `bun-termux` 재빌드를 시도합니다.

    런타임이나 빌드 오류가 계속되면 Ubuntu 대안이 포함된 [Termux 문제 해결](../reference/termux-troubleshooting.md)을 보세요.

=== "Docker"

    아래 [Docker 설치](#docker)를 보세요.

시작 스크립트가 필요한 Bun 자동 설치, `bun install`, 첫 실행 시 설정 마법사 실행, 서버 시작을 모두 처리합니다.

!!! tip "선택적 데스크톱 트레이"
    macOS, Windows, Linux에서는 선택적인 메뉴 막대/시스템 트레이 보조 앱을 미리 빌드된 파일로 받거나 소스에서 빌드할 수 있습니다. 로컬 Lumiverse 체크아웃을 관리합니다. Linux 아이콘에는 StatusNotifier/AppIndicator를 지원하는 데스크톱 환경이 필요합니다.
    다운로드, 요구 사항, 설정은 [실험적 Lumiverse Desktop](desktop-tray.md)을 보세요.

### 4. 브라우저에서 열기

`http://localhost:7860`으로 이동하세요. 첫 실행에서는 설정 마법사가 계정 생성을 안내합니다.

---

## 첫 실행 설정 마법사

첫 실행 시 설정 마법사가 자동 실행됩니다. 다섯 단계를 거칩니다.

1. **관리자 계정** — 사용자 이름(기본값 `admin`)과 비밀번호(최소 8자) 설정
2. **서버 포트** — 포트 선택(기본값 `7860`)
3. **확장 기능 저장소** — 확장 기능의 최대 저장 용량 설정(기본값 500MB)
4. **디스크 상태 모니터링** — SMART 디스크 상태 검사용 smartmontools 선택 설치
5. **신원 생성** — 암호화 키인 `data/lumiverse.identity`와 `data/owner.credentials` 생성

SMART 수동 설치, Linux의 `sudo` 요구 사항, 표시되는 드라이브 지표의 설명은 [디스크 상태와 SMART](../settings/disk-health.md)를 보세요.

마법사를 수동으로 실행할 수도 있습니다.

```bash
./start.sh --setup
```

!!! warning "`data/` 폴더를 백업하세요"
    `data/` 디렉터리에는 데이터베이스, 암호화 키, 자격 증명, 업로드 이미지가 들어 있습니다. 암호화 키를 잃으면 저장된 API 키를 복구할 수 없습니다. 안전한 곳에 이 폴더를 복사하세요.

---

## <a id="start-script-options"></a>시작 스크립트 옵션

시작 스크립트의 동작은 다음 플래그로 제어합니다.

=== "macOS / Linux (`start.sh`)"

    | 플래그 | 설명 |
    |------|-------------|
    | *(플래그 없음)* | 일반 시작. Bun이 1.5.0 미만이면 최신 안정 버전으로 자동 업그레이드 |
    | `-b`, `--build` | 시작 전에 프런트엔드 재빌드 |
    | `-a`, `--auto-open` | 시작할 때 기본 브라우저에서 Lumiverse 열기 |
    | `--build-only` | 프런트엔드만 재빌드하고 시작하지 않음 |
    | `--backend-only` | 프런트엔드를 다시 빌드하지 않고 백엔드를 시작합니다. 기존 프런트엔드 빌드가 있으면 제공합니다. |
    | `--dev` | 감시 모드(변경 시 자동 새로고침) |
    | `--setup` | 설정 마법사 실행 |
    | `--reset-password` | 소유자 계정 비밀번호 초기화 |
    | `--edit-env` | 편집기에서 [`.env`](../reference/environment-variables.md#find-and-edit-the-file) 열기 |
    | `-m`, `--migrate-st` | [SillyTavern 마이그레이션](#migrating-from-sillytavern) 도구 실행 |
    | `-k`, `--kill-pkgs` | 프런트엔드와 백엔드의 `bun.lock` 파일과 `node_modules` 디렉터리를 삭제합니다. 백엔드 의존성은 즉시, 프런트엔드 의존성은 다음 빌드 때 다시 설치합니다. |
    | `--install-desktop` 또는 `--desktop` | Lumiverse Desktop을 빌드하고 설치한 뒤 실행 바로가기 만들기 |
    | `--no-runner` | 러너 없이 시작(운영자 패널의 업데이트/재시작/브랜치 전환 제어 비활성화) |
    | `--safe-theme` | 테마 복구를 위해 사용자 지정 CSS와 컴포넌트 재정의를 끈 상태로 시작 |
    | `--upgrade-bun` | Bun을 최신 안정 릴리스로 업그레이드한 뒤 계속 |
    | `--upgrade-bun-canary` | Bun을 최신 canary 빌드로 업그레이드한 뒤 계속 |
    | `-h`, `--help` | 실행기 사용법을 표시하고 종료 |

    다른 프런트엔드 소스 디렉터리를 사용하려면 `start.sh`를 실행하기 전에 셸에서 `FRONTEND_PATH`를 설정하세요. 기본값은 스크립트 옆의 `frontend/` 폴더입니다.

    !!! note "Termux 동작"
        Bun 내장 `bun upgrade` 명령은 네이티브 Termux에서 작동하지 않습니다. Termux는 glibc 대신 Android의 bionic libc를 사용하므로 `'bun upgrade' is unsupported on systems without ld` 오류로 중단됩니다. Termux에서는 다음과 같이 동작합니다.

        * `--upgrade-bun`은 [`bun-termux`](https://github.com/Happ1ness-dev/bun-termux)로 Bun 런타임을 업데이트하며 [공식 Bun 릴리스](https://github.com/oven-sh/bun/releases)에서 바이너리를 직접 다운로드합니다. 별도 Termux Bun 릴리스를 기다릴 필요가 없습니다. 설치된 Bun 버전이 실제로 바뀌면 `$HOME/.bun-termux`의 래퍼도 재빌드합니다. 이미 최신이면 정상 작동하는 래퍼는 그대로 둡니다. 업스트림 관리자는 원자적 이름 변경으로 업데이트하므로 이미 실행 중인 래퍼가 Android의 `Text file busy` 오류를 일으키지 않습니다. 업데이트 후 Bun 1.5.0 이상이 되지 않으면 시작을 중단합니다.
        * `--upgrade-bun-canary`는 Lumiverse의 네이티브 Termux 경로에서 **지원하지 않습니다**. 시작 스크립트는 이 업그레이드를 건너뛰고 안정 릴리스로 동일한 최소 버전 1.5.0를 적용합니다. 꼭 canary가 필요하면 표준 `bun upgrade --canary`가 정상 작동하는 [proot-distro Linux](https://github.com/termux/proot-distro) 환경 안에서 Lumiverse를 실행하세요.
        * 네이티브 Termux에서 설치 경로가 깨졌다고 보고하면 실행기 검증이 경로 실패로 처리하기 전에 래퍼 재빌드를 자동 시도합니다.

=== "Windows (`start.ps1`)"

    | 플래그 | 설명 |
    |------|-------------|
    | `-Mode all`(기본값) | 일반 시작. Bun이 1.5.0 미만이면 최신 안정 버전으로 자동 업그레이드 |
    | `-Build` 또는 `-b` | 시작 전에 프런트엔드 재빌드 |
    | `-Mode build-only` | 프런트엔드만 재빌드 |
    | `-Mode backend-only` | 프런트엔드를 다시 빌드하지 않고 백엔드를 시작합니다. 기존 프런트엔드 빌드가 있으면 제공합니다. |
    | `-Mode dev` | 감시 모드 |
    | `-Mode setup` | 설정 마법사 실행 |
    | `-Mode reset-password` | 소유자 계정 비밀번호 초기화 |
    | `-EditEnv` 또는 `-Mode edit-env` | 편집기에서 [`.env`](../reference/environment-variables.md#find-and-edit-the-file) 열기 |
    | `-MigrateST`, `-m` 또는 `-Mode migrate-st` | [SillyTavern 마이그레이션](#migrating-from-sillytavern) 도구 실행 |
    | `-KillPkgs`, `-k` 또는 `-Mode kill-pkgs` | 프런트엔드와 백엔드의 `bun.lock` 파일과 `node_modules` 디렉터리를 삭제합니다. 백엔드 의존성은 즉시, 프런트엔드 의존성은 다음 빌드 때 다시 설치합니다. |
    | `-InstallDesktop`, `-Desktop` 또는 `-Mode install-desktop` | Lumiverse Desktop을 빌드하고 설치한 뒤 실행 바로가기 만들기 |
    | `-FrontendPath <path>` | 다른 프런트엔드 소스 디렉터리를 사용합니다. 기본값은 스크립트 옆의 `frontend/` 폴더입니다. |
    | `-NoRunner` | 러너 없이 시작(운영자 패널의 업데이트/재시작/브랜치 전환 제어 비활성화) |
    | `-SafeTheme` | 테마 복구를 위해 사용자 지정 CSS와 컴포넌트 재정의를 끈 상태로 시작 |
    | `-UpgradeBun` | Bun을 최신 안정 릴리스로 업그레이드한 뒤 계속 |
    | `-UpgradeBunCanary` | Bun을 최신 canary 빌드로 업그레이드한 뒤 계속 |

---

## Docker

Lumiverse는 최대한 간단히 배포할 수 있도록 미리 빌드된 Docker 이미지를 제공합니다.

### 사용 가능한 이미지 태그

미리 빌드된 이미지는 GitHub Container Registry의 `ghcr.io/prolix-oc/lumiverse`에 게시됩니다.

| 태그 | 빌드 기준 | 주기 | 대상 |
|-----|------------|---------|----------|
| `latest` | `main` 브랜치 | 태그 릴리스 | 모든 사용자의 기본값. 가장 안정적입니다. |
| `staging` | `staging` 브랜치 | **매일 05:00 UTC** | 예정된 작업을 매일 미리 보고 싶은 사용자. 다듬어지지 않은 부분이 있을 수 있습니다. |
| `staging-<sha>` | `staging` 브랜치 | 매일 | staging 브랜치의 특정 커밋 고정. 새 staging 빌드에 회귀 문제가 생겼을 때 되돌리기 좋습니다. |

태그를 바꾸려면 `image:` 줄을 `docker-compose.yml`에서 수정하고 `docker-compose pull && docker-compose up -d`를 실행하면 됩니다. `lumiverse-data` 볼륨은 그대로이므로 데이터베이스와 설정도 태그 간에 유지됩니다.

!!! tip "재빌드 없이 staging 따라가기"
    일일 빌드 워크플로가 생기기 전에는 Docker에서 `staging`을 따라가려면 `docker-compose.build.yml`로 소스를 재빌드해야 했습니다. 여전히 가능하지만 하루 한 번 최신 staging 변경만 원한다면 이미지를 `ghcr.io/prolix-oc/lumiverse:staging`으로 바꾸고 `docker-compose pull`을 실행하세요. 로컬 빌드는 필요 없습니다.

### 빠른 시작(미리 빌드된 이미지)

```bash
docker-compose up -d
```

백엔드 포트를 바꾸려면 컨테이너를 시작하기 전에 `PORT`를 `.env` 파일에 설정하세요. 이 파일은 `docker-compose.yml` 옆에 있습니다(예: `PORT=8080`). Compose는 이 값을 백엔드 수신 포트와 호스트 공개 포트 모두에 사용하며, 설정하지 않으면 둘 다 `7860`입니다.

`docker-compose.yml`을 편집해 소유자 비밀번호와 기타 구성을 설정하세요. 지원되는 모든 앱 `.env` 값은 Docker의 `environment:` 항목으로도 전달할 수 있습니다.

```yaml
services:
  lumiverse:
    image: ghcr.io/prolix-oc/lumiverse:latest
    container_name: lumiverse
    ports:
      - "${PORT:-7860}:${PORT:-7860}"
    environment:
      - OWNER_PASSWORD=changeme123    # Required — minimum 8 characters
      - OWNER_USERNAME=admin          # Optional
      - PORT=${PORT:-7860}            # Set PORT in .env to customize
      - TRUST_ANY_ORIGIN=true

      # Optional app-level env values
      # - DATA_DIR=/app/data
      # - AUTH_SECRET=
      # - ENCRYPTION_KEY=
      # - SPINDLE_EPHEMERAL_GLOBAL_MAX_BYTES=524288000
      # - SPINDLE_EPHEMERAL_EXTENSION_DEFAULT_MAX_BYTES=52428800
      # - SPINDLE_EPHEMERAL_EXTENSION_MAX_OVERRIDES=example.extension:104857600
      # - SPINDLE_EPHEMERAL_RESERVATION_TTL_MS=600000

      # Optional one-time SillyTavern migration
      # - LUMIVERSE_ST_MIGRATE=true
      # - SILLYTAVERN_PATH=/app/data/SillyTavern
      # - SILLYTAVERN_TARGET_USER=default-user
      # - SILLYTAVERN_MIGRATION_TARGET=5
      # - LUMIVERSE_FORCE_NEW_MIGRATION=false
    volumes:
      - lumiverse-data:/app/data
      # - /path/to/SillyTavern:/app/data/SillyTavern:ro
    restart: unless-stopped

volumes:
  lumiverse-data:
```

### 소스에서 빌드

이미지를 로컬에서 빌드하려면 다음과 같이 합니다.

```bash
docker-compose -f docker-compose.build.yml up -d
```

#### <a id="forcing-a-fresh-frontend-bundle"></a>새 프런트엔드 번들 강제 생성

빌드 과정은 Docker 레이어 캐시를 사용합니다. 프런트엔드 입력에 유의미한 변화가 없으면 이전 Vite 번들을 재사용합니다. 보통 바람직한 동작이지만 `staging`처럼 변경이 잦은 브랜치를 따라간다면 이미지에 넣기 전에 현재 체크아웃에서 번들을 재빌드했음을 보장하고 싶을 수 있습니다.

빌드는 `FRONTEND_REFRESH` 인수를 지원합니다. apt, CA 갱신, 백엔드 의존성을 무효화하지 않고 Vite 빌드 레이어의 캐시만 무효화합니다.

=== "macOS / Linux"

    ```bash
    FRONTEND_REFRESH=$(date -u +%s) docker compose -f docker-compose.build.yml build
    docker compose -f docker-compose.build.yml up -d
    ```

=== "Windows (PowerShell)"

    ```powershell
    $env:FRONTEND_REFRESH = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    docker compose -f docker-compose.build.yml build
    docker compose -f docker-compose.build.yml up -d
    ```

이전 빌드와 다른 값이면 무엇이든 됩니다. 위 타임스탬프는 고유성을 쉽게 보장하기 위한 예시입니다.

!!! tip "Staging 사용자"
    `staging`은 `main`보다 프런트엔드가 자주 바뀝니다. `git pull` 직후 이미지를 빌드했는데 실행 중인 컨테이너에 최신 UI가 안 보이면 위의 `FRONTEND_REFRESH` 호출로 Vite 단계를 강제 재실행하세요. `CA_REFRESH` 인수도 CA 신뢰 저장소에 같은 방식으로 작동합니다. 프로바이더와 통신할 때 “unable to verify the first certificate” 오류가 나면 유용합니다.

    ```bash
    CA_REFRESH=$(date -u +%G-W%V) FRONTEND_REFRESH=$(date -u +%s) \
      docker compose -f docker-compose.build.yml build
    ```

캐시 전체를 버리고 싶다면(더 느리지만 확실하게) `--no-cache`를 `docker compose build`에 전달하세요.

### Docker 환경 변수

| 변수 | 기본값 | 설명 |
|----------|---------|-------------|
| `OWNER_PASSWORD` | *(필수)* | 소유자 계정 비밀번호(최소 8자) |
| `OWNER_USERNAME` | `admin` | 소유자 계정 사용자 이름 |
| `PORT` | `7860` | 서버 포트 |
| `DATA_DIR` | `./data` | 컨테이너 내 데이터 디렉터리 |
| `TRUST_ANY_ORIGIN` | `true` | 모든 원본의 요청 허용 |
| `LUMIVERSE_SAFE_THEME` | `false` | 비상 복구를 위해 사용자 지정 CSS와 컴포넌트 재정의를 일시 억제 |
| `TRUSTED_ORIGINS` | — | 쉼표로 구분한 허용 원본(운영용) |
| `TRUSTED_PROXIES` | — | 전달된 호스트, 프로토콜, 클라이언트 IP 헤더를 제공할 수 있는 프록시 IP/CIDR. [환경 변수](../reference/environment-variables.md)의 서버 접근 설정을 참고하세요. |
| `AUTH_BASE_URL` | 요청 원본 | 선택적인 단일 원본 인증/OAuth 재정의. 보통 운영자 → 신뢰할 수 있는 호스트 이름을 사용합니다. |
| `LUMIVERSE_TLS_CERT_FILE` | — | 직접 HTTPS용 PEM 인증서/전체 체인 파일. `LUMIVERSE_TLS_KEY_FILE`과 함께 설정합니다. |
| `LUMIVERSE_TLS_KEY_FILE` | — | `LUMIVERSE_TLS_CERT_FILE`에 대응하는 PEM 개인 키 |
| `LUMIVERSE_TLS_KEY_PASSPHRASE_FILE` | — | 암호화된 개인 키의 암호문구를 담은 선택적 파일 |
| `LUMIVERSE_TLS_CONFIG_FILE` | — | 다중 인증서 SNI용 JSON 인증서 매니페스트 |
| `AUTH_SECRET` | 자동 유도 | 명시적 인증 서명 비밀값. 보통 설정하지 않습니다. |
| `ENCRYPTION_KEY` | 자동 생성 | 레거시/수동 암호화 키 재정의. 보통 설정하지 않습니다. |
| `SPINDLE_EPHEMERAL_GLOBAL_MAX_BYTES` | `524288000` | 확장 기능 전체 저장 용량 한도(바이트) |
| `SPINDLE_EPHEMERAL_EXTENSION_DEFAULT_MAX_BYTES` | `52428800` | 확장 기능별 기본 저장 용량 한도(바이트) |
| `SPINDLE_EPHEMERAL_EXTENSION_MAX_OVERRIDES` | — | `extension.id:maxBytes,...` 형식의 확장 기능별 저장 용량 재정의 |
| `SPINDLE_EPHEMERAL_RESERVATION_TTL_MS` | `600000` | 확장 기능 저장소 예약 TTL(밀리초) |
| `LUMIVERSE_ST_MIGRATE` | `false` | 시작 시 일회성 SillyTavern 가져오기 실행 |
| `SILLYTAVERN_PATH` | `./data/SillyTavern` | 바인드 마운트된 SillyTavern 루트 경로 |
| `SILLYTAVERN_TARGET_USER` | `default-user` | 가져올 SillyTavern 사용자 폴더 |
| `SILLYTAVERN_MIGRATION_TARGET` | `5` | 가져오기 범위: `1=chars`, `2=world books`, `3=personas`, `4=chars+chats`, `5=everything` |
| `LUMIVERSE_FORCE_NEW_MIGRATION` | `false` | 이전에 성공했어도 Docker 마이그레이션 재실행 |

### Docker SillyTavern 마이그레이션

기존 SillyTavern 설치에서 옮긴다면 컨테이너 시작 시 일회성 가져오기를 자동 수행할 수 있습니다.

```yaml
services:
  lumiverse:
    environment:
      - OWNER_PASSWORD=changeme123
      - LUMIVERSE_ST_MIGRATE=true
      - SILLYTAVERN_PATH=/app/data/SillyTavern
      - SILLYTAVERN_TARGET_USER=default-user
      - SILLYTAVERN_MIGRATION_TARGET=5
    volumes:
      - lumiverse-data:/app/data
      - /path/to/SillyTavern:/app/data/SillyTavern:ro
```

* SillyTavern 폴더는 읽기 전용 바인드 마운트를 사용하세요. Lumiverse는 읽기만 하며 원본 데이터를 수정하지 않습니다.
* 가져오기 도구는 새 SillyTavern 구조(`data/<user>/`)와 여전히 `public/`을 사용하는 이전 설치를 모두 지원합니다.
* `SILLYTAVERN_MIGRATION_TARGET`으로 가져올 내용을 제어합니다.
    * `1` = 캐릭터만
    * `2` = 월드북만
    * `3` = 페르소나만
    * `4` = 캐릭터와 채팅 기록(그룹 채팅 포함)
    * `5` = 모두
* 성공 후 마이그레이션 상태가 저장되므로 이후 컨테이너 재시작에서는 자동으로 건너뜁니다.
* 의도적으로 다시 가져올 때만 `LUMIVERSE_FORCE_NEW_MIGRATION=true`를 설정하세요.

### 데이터 유지

Docker 구성은 명명된 볼륨(`lumiverse-data`)을 `/app/data`에 마운트해 사용합니다. 컨테이너가 재시작되어도 데이터베이스, 암호화 키, 자격 증명, 업로드 이미지, 확장 기능이 유지됩니다.

!!! tip "백업"
    Docker 볼륨을 정기적으로 백업하세요. 파일에 직접 접근하고 싶다면 `docker cp`를 사용하거나 명명된 볼륨 대신 호스트 디렉터리를 마운트하세요.

---

## <a id="configuration"></a>구성

원격 접속과 모바일 PWA의 단계별 설정은 [Tailscale을 이용한 원격 접속](tailscale.md)을 보세요.

Lumiverse는 런타임 구성에 `.env` 파일을 사용합니다(설정 마법사가 생성). 편집 방법, 기본값, 추가 설정은 [환경 변수(.env)](../reference/environment-variables.md)를 보세요. 자주 사용하는 옵션은 다음과 같습니다.

| 변수 | 기본값 | 설명 |
|----------|---------|-------------|
| `PORT` | `7860` | 서버 포트 |
| `DATA_DIR` | `./data` | 데이터 디렉터리 위치 재정의 |
| `TRUSTED_ORIGINS` | — | CORS 원본(쉼표 구분) |
| `TRUSTED_PROXIES` | — | 전달된 호스트, 프로토콜, 클라이언트 IP 헤더를 제공할 수 있는 프록시 IP/CIDR. [환경 변수](../reference/environment-variables.md)의 서버 접근 설정을 참고하세요. |
| `TRUST_ANY_ORIGIN` | `false` | 모든 원본의 요청 허용 |
| `LUMIVERSE_SAFE_THEME` | `false` | 비상 복구를 위해 사용자 지정 CSS와 컴포넌트 재정의를 일시 억제 |
| `FRONTEND_DIR` | — | 프런트엔드 dist 폴더의 사용자 지정 경로 |
| `SPINDLE_EPHEMERAL_GLOBAL_MAX_BYTES` | `524288000` | 확장 기능 저장 용량 한도(500MB) |
| `SPINDLE_EPHEMERAL_EXTENSION_DEFAULT_MAX_BYTES` | `52428800` | 확장 기능별 기본 저장 용량 한도 |
| `SPINDLE_EPHEMERAL_EXTENSION_MAX_OVERRIDES` | — | `extension.id:maxBytes,...` 형식의 확장 기능별 저장 용량 재정의 |
| `SPINDLE_EPHEMERAL_RESERVATION_TTL_MS` | `600000` | 확장 기능 저장소 예약 TTL(밀리초) |
| `AUTH_SECRET` | 자동 유도 | 명시적 인증 서명 비밀값 |
| `AUTH_BASE_URL` | 요청 원본 | 선택적인 단일 원본 인증/OAuth 재정의. 보통 운영자 → 신뢰할 수 있는 호스트 이름을 사용합니다. |
| `LUMIVERSE_TLS_CERT_FILE` | — | 직접 HTTPS용 PEM 인증서/전체 체인 파일. `LUMIVERSE_TLS_KEY_FILE`과 함께 설정합니다. |
| `LUMIVERSE_TLS_KEY_FILE` | — | `LUMIVERSE_TLS_CERT_FILE`에 대응하는 PEM 개인 키 |
| `LUMIVERSE_TLS_KEY_PASSPHRASE_FILE` | — | 암호화된 개인 키의 암호문구를 담은 선택적 파일 |
| `LUMIVERSE_TLS_CONFIG_FILE` | — | 다중 인증서 SNI용 JSON 인증서 매니페스트 |
| `ENCRYPTION_KEY` | 자동 생성 | 레거시/수동 암호화 키 재정의 |

API 키와 계정 비밀번호는 `data/` 디렉터리에 암호화해 저장하며 `.env`에는 저장하지 않습니다. 기존 설치를 의도적으로 이어 쓰는 경우가 아니면 `AUTH_SECRET`과 `ENCRYPTION_KEY`는 설정하지 마세요.

### <a id="direct-tls-and-custom-certificates"></a>직접 TLS와 사용자 지정 인증서

Lumiverse는 요청이 Hono에 도달하기 전에 Bun에서 직접 TLS를 종료할 수 있습니다. 직접 TLS는 같은 포트에서 HTTP/2 또는 HTTP/1.1을 협상하며 WebSocket 클라이언트는 계속 HTTP/1.1 업그레이드를 사용합니다. 이미 ACME 발급과 갱신을 관리한다면 리버스 프록시도 좋은 선택이지만 자체 인증서가 있다면 더 이상 필수는 아닙니다.

인증서 하나를 사용하려면 PEM 전체 체인과 대응하는 개인 키를 설정하세요.

```dotenv
PORT=7860
LUMIVERSE_TLS_CERT_FILE=/etc/lumiverse/tls/fullchain.pem
LUMIVERSE_TLS_KEY_FILE=/etc/lumiverse/tls/privkey.pem
```

인증서는 여러 DNS SAN을 포함할 수 있으며 모두 같은 Hono 앱을 제공합니다. 직접 TLS를 켜면 이 수신기는 HTTPS 전용이므로 클라이언트와 상태 검사에 `https://`를 사용하세요. 모든 공개 HTTPS 원본을 **설정 → 운영자 → 신뢰할 수 있는 호스트 이름**에 추가한 뒤 Lumiverse를 다시 시작하세요. 원한다면 `AUTH_BASE_URL`로 인증을 하나의 원본에 고정할 수 있습니다. 실행기의 `--auto-open` 옵션과 러너의 **O** 단축키에도 SAN 범위에 포함된 안전한 URL을 제공합니다. 설정하지 않았다면 원하는 HTTPS 호스트명을 수동으로 여세요.

한 포트에서 서로 다른 인증서를 사용하려면 `LUMIVERSE_TLS_CONFIG_FILE`만 설정하세요. JSON 매니페스트는 각 인증서를 클라이언트가 SNI로 보내는 정확한 호스트명에 매핑합니다.

```json
{
  "certificates": [
    {
      "certFile": "./customer-a/fullchain.pem",
      "keyFile": "./customer-a/privkey.pem",
      "serverNames": ["chat.customer-a.example"]
    },
    {
      "certFile": "./customer-b/fullchain.pem",
      "keyFile": "./customer-b/privkey.pem",
      "keyPassphraseFile": "./customer-b/passphrase",
      "serverNames": ["chat.customer-b.example", "alt.customer-b.example"]
    }
  ]
}
```

매니페스트의 인증서, 키, 암호문구 경로는 매니페스트 기준 상대 경로로 해석합니다. 각 `serverNames` 값은 해당 인증서 SAN에 포함된 정확한 DNS 호스트명이어야 합니다. 와일드카드 SAN 인증서도 응답할 구체적인 SNI 호스트명을 나열해야 합니다. 인증서가 하나인 매니페스트는 `serverNames`를 생략할 수 있으며, 간단한 환경 변수 방식처럼 기본 인증서가 됩니다.

Lumiverse는 시작 전에 PEM 파일, 개인 키 일치, SAN 매핑, 중복 SNI 이름을 검증합니다. Bun이 수신기 TLS 설정을 즉시 다시 불러오지 않으므로 인증서 변경에는 Lumiverse 재시작이 필요합니다. 개인 키와 암호문구 파일은 Lumiverse 실행 계정에서 읽기 전용으로 유지하세요.

Docker에서는 인증서 디렉터리를 읽기 전용 바인드 마운트하고 컨테이너 경로를 사용하세요.

```yaml
services:
  lumiverse:
    environment:
      - LUMIVERSE_TLS_CERT_FILE=/run/lumiverse-tls/fullchain.pem
      - LUMIVERSE_TLS_KEY_FILE=/run/lumiverse-tls/privkey.pem
    volumes:
      - ./certs:/run/lumiverse-tls:ro
```

---

## <a id="updating"></a>업데이트

가장 쉬운 업데이트 방법은 실행 중인 앱의 **운영자 패널**을 사용하는 것입니다. 터미널 조작이 필요 없습니다.

### 운영자 패널에서 업데이트(권장)

1. **설정 → 운영자 패널**을 엽니다.
2. **업데이트 확인**을 클릭합니다. 현재 몇 커밋 뒤처져 있는지와 최신 커밋 메시지 미리보기가 표시됩니다.
3. 업데이트가 있으면 **업데이트 적용**을 클릭합니다. 최신 코드를 가져오고 의존성을 재설치하며 프런트엔드를 재빌드하고 서버를 다시 시작합니다. 새 빌드가 준비되면 브라우저가 자동 재연결합니다.

Windows, macOS 또는 Linux(WSL 포함)에서 업데이트에 더 새로운 Bun이 필요하면 러너가 서버를 중지하기 전에 준비합니다. Bun을 준비할 수 없으면 운영자 패널에 오류가 표시되고 현재 서버는 계속 실행됩니다.

시작 스크립트가 실행하는 러너가 업데이트를 대신 수행합니다. 운영자 패널 버튼이 작동하려면 러너가 연결되어 있어야 하며, 연결되어 있으면 **Runner IPC: 연결됨**이 표시됩니다. 배지가 _사용 불가_이면(예: `--no-runner` / `-NoRunner`로 실행했거나 러너 밖에서 백엔드를 재시작한 경우) 아래 명령줄 절차를 사용하세요.

### 명령줄에서 업데이트

=== "macOS / Linux"

    ```bash
    git pull
    ./start.sh --build
    ```

=== "Windows"

    ```powershell
    git pull
    .\start.ps1 -Build
    ```

=== "Docker"

    ```bash
    docker-compose pull
    docker-compose up -d
    ```

`--build` / `-Build` 플래그는 시작 전에 프런트엔드를 재빌드합니다. 새 코드를 가져온 직후에는 미리 컴파일한 자산과 소스가 맞지 않으므로 중요합니다.

데이터베이스 마이그레이션은 시작 시 자동 실행되며 업데이트 후에도 데이터는 보존됩니다.

---

## <a id="switching-branches"></a>브랜치 전환

Lumiverse는 두 개의 장기 유지 브랜치를 제공합니다.

| 브랜치 | 주기 | 대상 |
|--------|---------|----------|
| **`main`** | 태그 릴리스. 가장 안정적입니다. | 모든 사용자의 기본값 |
| **`staging`** | `main`보다 먼저 병합된 작업을 받습니다. 다듬어지지 않았거나 진행 중인 기능이 포함될 수 있습니다. | 예정된 변경을 미리 보고 가끔 발생하는 회귀 문제를 감수할 사용자 |

언제든지 브랜치를 오갈 수 있습니다. `data/` 폴더는 영향을 받지 않습니다.

### 운영자 패널에서 전환(권장)

시작 스크립트로 실행했다면 기본적으로 러너가 연결되어 있으므로 앱을 벗어나지 않고 전환할 수 있습니다.

1. **설정 → 운영자 패널**을 엽니다.
2. **브랜치** 카드에서 현재 브랜치(`main` 또는 `staging`)를 확인합니다.
3. **staging으로 전환**을 클릭합니다(이미 staging이면 **main으로 전환**).
4. 확인 메시지를 승인합니다. Lumiverse가 체크아웃, 가져오기, 재설치, 프런트엔드 재빌드, 서버 재시작을 수행합니다. 새 빌드가 실행되면 브라우저가 자동 재연결합니다.

!!! note "Runner IPC가 연결되어 있어야 합니다"
    운영자 패널의 **Runner IPC** 배지가 _사용 불가_이면 버튼이 비활성화됩니다. 러너가 체크아웃/가져오기/재빌드를 대신 수행합니다. 러너 없이 실행했다면(`--no-runner` / `-NoRunner`) 러너를 켜서 다시 시작하거나 아래 git 명령 절차를 사용하세요.

### 명령줄에서 전환

=== "macOS / Linux"

    ```bash
    git fetch origin
    git checkout staging      # or: git checkout main
    git pull
    ./start.sh --build
    ```

=== "Windows"

    ```powershell
    git fetch origin
    git checkout staging      # or: git checkout main
    git pull
    .\start.ps1 -Build
    ```

`--build` / `-Build` 플래그는 시작 전에 프런트엔드를 재빌드합니다. 브랜치마다 미리 컴파일한 자산이 다르므로 전환할 때 중요합니다.

!!! warning "Docker 사용자"
    운영자 패널의 브랜치 전환과 `git checkout` 절차는 git 체크아웃에서 실행 중이라고 가정합니다. 미리 빌드된 Docker 이미지에는 전환할 작업 트리가 없으므로 대신 `image:` 줄을 `docker-compose.yml`에서 바꾸세요.

    * `ghcr.io/prolix-oc/lumiverse:latest` → `main` 브랜치(태그 릴리스)
    * `ghcr.io/prolix-oc/lumiverse:staging` → `staging` 브랜치(매일 05:00 UTC 재빌드)

    그다음 `docker-compose pull && docker-compose up -d`를 실행합니다. 일일 빌드 *사이*에 게시된 staging 변경이 필요하면 `docker-compose -f docker-compose.build.yml up -d`로 소스에서 다시 빌드하세요. 먼저 `git checkout staging`을 실행해야 합니다. `FRONTEND_REFRESH=$(date -u +%s)`도 전달해 새 체크아웃에서 Vite 번들을 재생성하세요([새 프런트엔드 번들 강제 생성](#forcing-a-fresh-frontend-bundle) 참고).

!!! tip "staging이 깨지면 main으로 되돌리세요"
    staging에는 가끔 회귀 문제가 생길 수 있습니다. 운영자 패널에서 `main`으로 전환하거나 `git checkout main && ./start.sh --build`를 실행하면 `data/` 폴더를 건드리지 않고 최신 안정 릴리스로 돌아갑니다.

---

## <a id="migrating-from-sillytavern"></a>SillyTavern에서 마이그레이션

Lumiverse에는 SillyTavern의 캐릭터, 채팅 기록, 월드북, 페르소나를 가져오는 마이그레이션 도구가 있습니다. 로컬 디렉터리에서 옮기거나, 다른 기기에 SillyTavern이 있다면 **SFTP** 또는 **SMB**로 원격 컴퓨터에 연결할 수 있습니다.

### 마이그레이션 실행

두 가지 실행 방법이 있습니다.

#### 웹 UI(권장)

Lumiverse의 **설정 > 마이그레이션**을 열고 마법사를 따르세요. 가장 쉬운 방법이며 로컬, SFTP, SMB 세 연결 방식을 모두 지원합니다.

#### CLI

=== "macOS / Linux"

    ```bash
    ./start.sh --migrate-st
    ```

=== "Windows"

    ```powershell
    .\start.ps1 -MigrateST
    ```

=== "직접 실행"

    ```bash
    bun run migrate:st
    ```

!!! note
    CLI 마이그레이션은 로컬 디렉터리만 지원합니다. SFTP나 SMB 원본에는 웹 UI를 사용하세요.

### 연결 방식

웹 마이그레이션 마법사에서는 SillyTavern 데이터에 접근할 방식을 선택합니다.

#### 로컬

Lumiverse 실행 컴퓨터의 디렉터리를 탐색합니다. 기본 방식이며 추가 설정이 필요 없습니다.

#### SFTP(SSH 파일 전송)

SSH로 원격 컴퓨터에 연결합니다. SillyTavern이 VPS, 홈 서버 또는 SSH로 접속 가능한 컴퓨터에 있을 때 유용합니다.

- **인증**: 비밀번호 또는 개인 키(`.pem`/`.key` 파일 업로드 또는 직접 붙여 넣기)
- **요구 사항**: 원격 컴퓨터에서 실행 중인 SSH 서버(Linux/macOS에서 일반적으로 사용 가능)

#### SMB(Samba / Windows 공유)

네트워크 공유에 연결합니다. SillyTavern 데이터가 NAS(Synology, TrueNAS, QNAP 등), Windows PC, Samba 공유에 있을 때 유용합니다.

- **인증**: 사용자 이름/비밀번호, 선택적 도메인
- **요구 사항**: Lumiverse 실행 컴퓨터에 `smbclient` 패키지 설치

!!! info "SMB 사용 가능 여부"
    시스템에서 `smbclient`를 감지한 경우에만 UI에 SMB 옵션이 나타납니다. 없다면 아래에서 운영체제에 맞는 패키지를 설치하세요.

##### smbclient 설치

=== "Debian / Ubuntu"

    ```bash
    sudo apt install smbclient
    ```

=== "Fedora / RHEL"

    ```bash
    sudo dnf install samba-client
    ```

=== "Arch Linux"

    ```bash
    sudo pacman -S smbclient
    ```

=== "Alpine"

    ```bash
    sudo apk add samba-client
    ```

=== "macOS (Homebrew)"

    ```bash
    brew install samba
    ```

=== "Termux (Android)"

    ```bash
    pkg install samba
    ```

!!! tip "Windows 사용자"
    Windows에는 SMB 지원을 추가할 필요가 없습니다. `\\server\share` 같은 네트워크 공유는 기본 파일시스템 경로입니다. **로컬** 연결 모드에서 UNC 경로를 직접 입력하세요.

### 마이그레이션 절차

웹 UI 마법사는 다음 단계를 안내합니다.

1. **연결 선택** — 로컬, SFTP, SMB를 고르고 필요하면 자격 증명을 입력합니다. 원격 연결은 계속하기 전에 **연결 테스트**로 확인하세요.
2. **탐색과 검증** — `data/` 하위 폴더가 있는 SillyTavern 루트 디렉터리로 이동해 **검증**을 클릭합니다.
3. **ST 사용자 선택** — SillyTavern에 사용자 프로필이 여러 개면 옮길 대상을 고릅니다.
4. **범위 선택** — 가져올 내용을 선택합니다.
    - 캐릭터만
    - 월드북만
    - 페르소나만
    - 캐릭터 + 채팅 기록(그룹 채팅 포함)
    - 모두(권장)
    - **갤러리 및 미디어** — 선택한 사용자의 `user/images/` 폴더에서 CharacterLibrary 미디어를 복사해 가져온 캐릭터에 연결합니다. **캐릭터**가 필요합니다. 알려진 로컬 경로와 일치하는 외부 URL은 카드 텍스트, 대체 필드, 포함된 설정, 가져온 일대일 채팅 메시지와 스와이프에서 다시 작성됩니다. 공유 갤러리 폴더와 모호한 URL 일치는 경고와 함께 건너뜁니다. 외부 미디어는 다운로드하지 않습니다.
    - 사용자 지정 선택
5. **대상 선택** — 데이터를 받을 Lumiverse 계정을 고릅니다.
6. **(선택 사항) TagLibrary 백업** — [SillyTavern-TagLibrary](https://github.com/Inkbottle007/SillyTavern-TagLibrary) 확장 기능에서 JSON 백업을 내보냈다면 여기 업로드하세요. 주 마이그레이션이 끝나면 가져온 캐릭터에 태그를 다시 적용합니다. 아래 [TagLibrary 다시 적용](#taglibrary-re-apply)을 보세요.
7. **확인과 가져오기** — 요약을 검토하고 마이그레이션을 시작합니다. 진행 상황과 로그가 실시간 스트리밍됩니다.
8. **결과** — 가져온 항목, 건너뛴 항목, 실패한 항목 수를 확인합니다.

### <a id="taglibrary-re-apply"></a>TagLibrary 다시 적용

SillyTavern의 독립적인 **TagLibrary** 확장 기능은 캐릭터 태그를 카드 밖에 저장하므로 일반 SillyTavern 내보내기에는 포함되지 *않습니다*. Lumiverse에서 다시 가져올 수 있습니다.

1. SillyTavern에서 TagLibrary 확장 기능을 열고 JSON으로 백업을 내보냅니다.
2. 마이그레이션 마법사의 **확인** 단계에서 **선택 사항: TagLibrary 백업**을 펼치고 JSON 파일을 업로드합니다.
3. 주 마이그레이션이 끝나면 Lumiverse가 자동으로 TagLibrary 가져오기를 실행하고 원본 파일명과 원래 이미지 파일명으로 가져온 캐릭터의 태그를 맞춥니다.

토스트에 적용한 태그 수, 일치하는 캐릭터가 없어 건너뛴 수, 분석 실패 수가 표시됩니다. 기존 캐릭터 태그는 보존됩니다. 가져오기는 태그를 *추가*할 뿐 제거하지 않습니다.

!!! tip "필요한 경우"
    SillyTavern-TagLibrary 확장 기능을 썼을 때만 해당합니다. SillyTavern 내장 태그 시스템으로 카드에 직접 저장한 태그는 캐릭터 가져오기로 자동 이동하므로 이 단계가 필요 없습니다.

### 가져오는 내용

| 콘텐츠 | 원본 | 참고 |
|---------|--------|-------|
| **캐릭터** | 카드 데이터가 포함된 PNG 파일 | 아바타를 자동 추출해 업로드 |
| **채팅 기록** | 캐릭터별 JSONL 채팅 파일 | 메시지 내용, 스와이프, 타임스탬프, 메타데이터 보존 |
| **그룹 채팅** | ST 그룹 채팅 데이터 | 여러 캐릭터의 대화 기록 |
| **월드북** | JSON 월드 정보 파일 | 키워드, 위치, 설정을 포함한 모든 항목 |
| **페르소나** | ST `settings.json` | 이름, 설명, 아바타 이미지 |

!!! tip "먼저 Lumiverse를 실행하세요"
    마이그레이션 도구는 API로 실행 중인 Lumiverse 인스턴스에 연결합니다. 마이그레이션을 시작하기 전에 Lumiverse가 실행 중인지 확인하세요.

!!! tip "체크포인트에서 재개(CLI)"
    네트워크 문제나 충돌로 CLI 가져오기가 중단되면 다시 실행하세요. 도구가 체크포인트 파일을 감지해 처음부터 시작하는 대신 중단한 곳에서 재개할지 묻습니다.

!!! tip "중복 감지"
    이전에 가져온 캐릭터는 자동으로 건너뛰므로 마이그레이션을 여러 번 실행해도 안전합니다.

---

## 다음 단계

Lumiverse가 실행되면 [첫 단계](first-steps.md)에서 첫 AI 프로바이더를 연결하고 채팅을 시작하세요.
