---
title: 환경 변수(.env)
---

# 환경 변수(.env)

`.env` 파일은 Lumiverse 서버의 포트, 데이터 위치, 네트워크, 런타임 동작, 선택적 연동 등 시작 방식을 제어합니다. 대부분은 설정 마법사의 기본값을 유지해도 됩니다. 필요한 설정만 바꾸세요.

API 연결, 프리셋, 일반 계정 환경설정은 Lumiverse 설정에서 관리합니다. `-Build`, `--build` 같은 실행기 옵션은 `.env` 항목이 아닌 명령줄 플래그입니다. [시작 스크립트 옵션](../getting-started/installation.md#start-script-options)을 참고하세요.

## <a id="find-and-edit-the-file"></a>파일 찾기와 편집

`.env`는 Lumiverse 폴더의 `start.ps1`, `start.sh`, `.env.example` 옆에 있습니다. 그 폴더에서 터미널을 여세요.

=== "Windows"

    ```powershell
    .\start.ps1 -EditEnv
    ```

    설정된 편집기를 사용하며 기본값은 메모장입니다.

=== "macOS / Linux / Termux"

    ```bash
    ./start.sh --edit-env
    ```

    Termux에서는 nano를 우선 사용합니다. 필요하면 `pkg install nano`로 설치하세요.

`bun run edit-env`도 사용할 수 있습니다. `.env`가 없으면 `.env.example`에서 만들지 물어봅니다.

### 항목 작성 방식

한 줄에 하나씩 `NAME=value`를 씁니다. `#`으로 시작하는 줄은 주석입니다. 예시 설정을 켜려면 `#`을 제거하세요. 같은 이름을 중복 추가하지 말고 기존 항목을 고치세요.

```dotenv
# Change the server port
PORT=8080

# Temporary recovery from broken custom styling
LUMIVERSE_SAFE_THEME=true
```

저장한 뒤 Lumiverse를 재시작하세요. 위 예시라면 `http://localhost:8080`을 엽니다. 저장된 스타일을 복원하려면 `LUMIVERSE_SAFE_THEME`를 제거하고 재시작하세요.

불리언 형식은 설정마다 다릅니다. 표의 값을 사용하세요. 모든 옵션에서 `1`, `true`, `yes`를 서로 바꿔 쓸 수 있는 것은 아닙니다. `_MS`로 끝나는 시간은 밀리초, `_BYTES`로 끝나는 크기는 바이트 단위입니다.

비밀 정보가 든 `.env`는 비공개로 관리하세요. 사용자 지정 경로나 암호화 설정이 있다면 데이터 백업과 함께 보존하세요. 예시는 [Termux 백업과 재설치](termux-troubleshooting.md#reinstall-while-preserving-your-data)를 참고하세요.

## 서버와 데이터

| 변수 | 미설정 시 기본값 | 변경 내용 |
|----------|--------------------|-----------------|
| `PORT` | `7860` | 서버 포트. `1`–`65535`의 정수입니다. |
| `DATA_DIR` | `./data` | 데이터베이스, 식별 정보, 자산 등 서버 데이터 디렉터리입니다. 상대 경로는 서버 작업 디렉터리를 기준으로 합니다. 바꾸면 다른 데이터 위치를 선택하며 기존 파일을 옮기지는 않습니다. |
| `FRONTEND_DIR` | 백엔드에서는 미설정 | 빌드된 프런트엔드 경로입니다. 시작 스크립트가 제공하며 데스크톱 실행기는 기존 번들을 찾을 수 있습니다. 일반 실행에서는 바꾸지 마세요. |
| `LUMIVERSE_SAFE_THEME` | `false` | `true`로 하면 저장된 사용자 지정 CSS와 컴포넌트 재정의를 삭제하지 않고 억제합니다. `1`, `yes`, `on`도 허용합니다. |

## 네트워크와 인증

### 네이티브 iOS 푸시

선택적 설정으로 Lumiverse를 Apple APNs 서비스 제공자로 구성합니다. Apple Developer Program에 등록된 팀과 푸시 가능한 iOS 앱 서명이 필요합니다. 개인 키는 서버에 보관하고 변경 후 재시작하세요.

| 변수 | 미설정 시 기본값 | 변경 내용 |
|----------|--------------------|-----------------|
| `APNS_TEAM_ID` | 미설정 | 앱과 APNs 키를 소유한 Apple 팀의 10자 ID입니다. |
| `APNS_KEY_ID` | 미설정 | APNs 인증 키의 10자 식별자입니다. |
| `APNS_PRIVATE_KEY_PATH` | 미설정 | 개인 `.p8` 서명 키 경로입니다. 전송을 켜려면 세 서명 값이 모두 필요합니다. |
| `APNS_BUNDLE_ID` | `chat.lumiverse.ios` | 해당 키가 허용하는 앱 번들 식별자입니다. |

### 서버 접근

특정 공개 주소에는 **설정 → 운영자 → 신뢰할 수 있는 호스트 이름**을 우선 사용하세요. HTTPS 휴대전화 접속의 전체 예시는 [Tailscale로 원격 접속하기](../getting-started/tailscale.md)를 참고하세요.

| 변수 | 미설정 시 기본값 | 변경 내용 |
|----------|--------------------|-----------------|
| `TRUSTED_ORIGINS` | localhost, `127.0.0.1`, 감지한 LAN IPv4의 `PORT` 출처 | `http://localhost:7860,https://app.example.com` 같은 쉼표 구분 허용 출처입니다. 스킴과 기본값이 아닌 포트를 포함하세요. 운영자 설정의 신뢰 호스트도 허용 출처에 반영됩니다. |
| `TRUST_ANY_ORIGIN` | `false` | 정확히 `true`로 하면 폭넓은 원격 모드가 켜져 모든 출처를 허용합니다. 특정 주소만 필요하면 이름을 지정한 신뢰 호스트를 사용하세요. |
| `TRUSTED_PROXIES` | 비어 있음 | 전달된 호스트, 프로토콜, 클라이언트 IP 헤더를 제공할 수 있는 프록시 IP 또는 CIDR의 쉼표 구분 목록입니다. 목록이 비어 있으면 Lumiverse는 요청 제한과 잠금에 직접 연결된 상대의 주소를 사용합니다. |
| `AUTH_BASE_URL` | 승인된 요청 출처 | `https://app.example.com` 같은 인증/OAuth용 선택적 고정 출처입니다. 보통은 신뢰할 수 있는 호스트 이름을 사용하세요. |
| `AUTH_SECRET` | 식별 파일에서 파생 | 명시적 인증 서명 비밀 값입니다. 보통 비워 두세요. |
| `ENCRYPTION_KEY` | 식별 파일 키 | 이전 방식/수동 암호화 키 재정의입니다. 이전할 때 기존 값을 보존하고 정상 설치에 새 값을 임의로 만들지 마세요. |
| `OWNER_USERNAME` | `admin` | 소유자 표시 이름/폴백입니다. 실제 계정 사용자 이름은 소유자 인증 정보에 저장됩니다. |
| `OWNER_PASSWORD` | 미설정 | 이전 방식 인증 정보 이전 또는 최초 Docker 프로비저닝용입니다. 일반 로컬 설정은 마법사가 해시된 인증 정보를 씁니다. 비밀번호 초기화에는 실행기 또는 `bun run reset-password`를 사용하세요. |

!!! note "미설정은 무제한이라는 뜻이 아닙니다"
    `TRUSTED_ORIGINS`를 비워 두면 위의 로컬/LAN 기본값을 사용합니다. `TRUST_ANY_ORIGIN`이 켜지지는 않습니다.

로컬 또는 LAN 프록시를 자동으로 신뢰하는 기존 동작에 의존했다면 프록시의 연결 주소를 `TRUSTED_PROXIES`에 추가하고 Lumiverse를 재시작하세요. 가능하면 IPv4 루프백으로 연결하는 프록시의 `127.0.0.1`처럼 정확한 주소를 지정하세요.

외부 요청을 처음 받는 프록시에서 수신한 `Forwarded`, `X-Forwarded-For`, `X-Real-IP` 헤더를 교체하거나 제거하세요. 프록시가 하나라면 `X-Forwarded-For`를 클라이언트의 연결 주소로 설정하고 나머지 두 헤더를 제거할 수 있습니다. 프록시가 여러 개라면 외부 프록시에서 주소 목록을 새로 만들고, 이후 프록시가 각각 직접 연결된 상대의 주소를 뒤에 추가하도록 설정하세요. 각 프록시 주소를 `TRUSTED_PROXIES`에 지정하세요.

## 직접 HTTPS 인증서

Tailscale Serve나 다른 리버스 프록시가 HTTPS를 처리하면 비워 두세요. 인증서 예시와 Docker 마운트는 [직접 TLS와 사용자 지정 인증서](../getting-started/installation.md#direct-tls-and-custom-certificates)를 참고하세요.

| 변수 | 기본값 | 변경 내용 |
|----------|---------|-----------------|
| `LUMIVERSE_TLS_CERT_FILE` | 미설정 | PEM 인증서/전체 체인 경로. `LUMIVERSE_TLS_KEY_FILE`과 함께 지정하면 백엔드 리스너가 HTTPS 전용이 됩니다. |
| `LUMIVERSE_TLS_KEY_FILE` | 미설정 | 일치하는 PEM 개인 키 경로입니다. |
| `LUMIVERSE_TLS_KEY_PASSPHRASE_FILE` | 미설정 | 암호화된 개인 키의 암호가 담긴 파일입니다. |
| `LUMIVERSE_TLS_CONFIG_FILE` | 미설정 | 호스트 이름/SNI로 인증서를 선택하는 JSON 매니페스트입니다. 나머지 세 TLS 변수 대신 사용하며 함께 쓸 수 없습니다. |

## 메모리와 백그라운드 작업

선택적인 조정/문제 해결 설정입니다. 바꿀 이유가 없으면 기본값을 유지하세요.

| 변수 | 기본값 | 값과 동작 |
|----------|---------|---------------------|
| `LUMIVERSE_SMOL` | 활성화됨 | 메인 백엔드의 저메모리 모드입니다. `false`나 `0`으로 끌 수 있습니다. 소스 설치 실행기는 `off`와 `no`도 지원합니다. |
| `LUMIVERSE_SPINDLE_PREBUNDLE` | 비활성화됨 | `true` 또는 `1`을 설정하면 백엔드 확장 기능의 하위 프로세스에서 [미리 번들링한 Spindle 런타임](#spindle-runtime-prebundle)을 시험할 수 있습니다. |
| `BUN_OPTIONS` | 미설정 | 추가 Bun 실행 옵션입니다. `--smol`을 지정하면 확장 기능의 Bun 하위 프로세스에도 작은 힙 모드를 적용합니다. |
| `LUMIVERSE_PROMPT_ASSEMBLY_WORKER` | 호환되면 활성화 | 정확히 `false`로 하면 메인 프로세스에서 프롬프트를 조립합니다. 호환되지 않는 확장 기능 훅도 자동 폴백을 일으킬 수 있습니다. |
| `LUMIVERSE_PROMPT_ASSEMBLY_WORKERS` | `2` 요청 | 양의 워커 수이며 사용 가능한 CPU 병렬 처리 수로 제한됩니다. |
| `LUMIVERSE_PROMPT_ASSEMBLY_IDLE_MS` | `600000`(10분) | 워커 유휴 제한 시간. `30000`–`1800000`(30초~30분)으로 제한됩니다. |
| `LUMIVERSE_CORTEX_WORKER` | 활성화됨 | 정확히 `false`로 하면 메모리 코텍스의 상주 워커를 끕니다. |
| `LUMIVERSE_CHAT_VECTORIZATION_SUBPROCESS` | Windows에서는 꺼짐, 그 외에는 사용 가능 시 켜짐 | `true`로 Windows에서도 사용하거나 `false`로 끕니다. 실패하면 프로세스 내부 실행으로 폴백할 수 있습니다. |
| `LUMIVERSE_LANCEDB_STARTUP_MAINTENANCE` | 활성화됨 | 시작 후 지연된 LanceDB 유지보수입니다. `false`, `0`, `no`, `off`로 끌 수 있으며 이후 운영자 화면에서 실행할 수 있습니다. |
| `LUMIVERSE_SQLITE_MMAP_ENABLED` | `false` | 정확히 `true`로 하면 SQLite 메모리 매핑 I/O를 켭니다. 파일시스템/디스크 공간 오류로 프로세스가 충돌할 수 있어 보통 꺼 두세요. |
| `LUMIVERSE_SQLITE_MMAP_DISABLED` | 미설정 | 이전 방식 강제 종료 스위치입니다. 정확히 `true`이면 mmap 활성화보다 우선합니다. |
| `LUMIVERSE_INLINE_TOOL_MAX_ROUNDS` | `3` | **설정 → MCP 서버**에서 **최대 도구 호출 라운드**를 비워 두었을 때 적용되는 응답당 인라인 도구 호출 라운드 수입니다. 최소 `1`이며 소수점 이하는 버립니다. |

### <a id="spindle-runtime-prebundle"></a>Spindle 런타임 사전 번들링

체크아웃의 `.env` 또는 [Desktop 내장 서버의 `server.env`](../getting-started/desktop-tray.md#built-in-server-environment)에 다음 줄을 추가하고 서버를 재시작하세요. Docker Compose를 사용한다면 Lumiverse 서비스의 `environment` 항목에 설정을 추가하고 `docker compose up -d`로 적용하세요.

```dotenv
LUMIVERSE_SPINDLE_PREBUNDLE=true
```

각 백엔드 확장 기능은 자체 하위 프로세스에서 공통 Spindle 런타임 번들을 불러옵니다. Lumiverse는 배포본에 포함된 번들이 있으면 사용하고, 소스에서 실행할 때는 백엔드를 실행할 때마다 한 번 빌드합니다. 빌드에 실패하면 기존 TypeScript 진입점을 사용합니다.

백엔드 로그에 `Using the packaged worker runtime bundle` 또는 `Built the worker runtime bundle for this backend session`이 표시되는지 확인하세요. 이 기능은 실험적이며 메모리 절감 효과는 플랫폼과 작업 부하에 따라 달라집니다. 기본 동작으로 돌아가려면 해당 줄을 삭제하거나 값을 `false`로 바꾼 뒤 재시작하세요.

## 디스크 상태

모니터링 설정은 [디스크 상태와 SMART](../settings/disk-health.md)를 참고하세요. 디스크 압박 경고는 임계값 **둘 다**를 넘어야 합니다. 소유자가 운영자 화면에서 재정의를 저장하기 전까지 환경 변수가 시작 기본값을 제공합니다.

| 변수 | 기본값 | 값과 동작 |
|----------|---------|---------------------|
| `LUMIVERSE_DISK_WARNING_USAGE_PERCENT` | `90`퍼센트 | 사용량 임계값입니다. `0` 초과 `1` 이하의 비율 또는 `1` 초과 `100` 이하의 백분율을 받습니다. |
| `LUMIVERSE_DISK_WARNING_MIN_FREE_BYTES` | `107374182400`(100 GiB) | 여유 공간 임계값인 양의 바이트 수입니다. |
| `LUMIVERSE_SMARTCTL_PATH` | 자동 감지 | `smartctl` 실행 파일의 명시적 경로입니다. |
| `LUMIVERSE_SMART_MONITOR` | 활성화됨 | 정확히 `false`로 하면 정기 SMART 검사를 끕니다. 사용 가능한 도구와 장치 접근 권한이 필요합니다. |
| `LUMIVERSE_SMARTCTL_AUTO_INSTALL` | 비활성화됨 | 정확히 `true`로 하면 지원 패키지 관리자로 시작 시 무인 설치합니다. sudo를 실행하거나 인증 정보를 묻지 않습니다. |

## 확장 기능 저장소

Spindle의 임시 저장소 풀 설정입니다. 확장 기능 개수가 아니라 바이트 한도입니다.

| 변수 | 기본값 | 값과 동작 |
|----------|---------|---------------------|
| `SPINDLE_EPHEMERAL_GLOBAL_MAX_BYTES` | `524288000`(500 MiB) | 전체 임시 저장소 한도. 양의 정수입니다. |
| `SPINDLE_EPHEMERAL_EXTENSION_DEFAULT_MAX_BYTES` | `52428800`(50 MiB) | 확장 기능별 기본 한도. 양의 정수입니다. |
| `SPINDLE_EPHEMERAL_EXTENSION_MAX_OVERRIDES` | 비어 있음 | `extension.id:bytes` 형식의 쉼표 구분 재정의입니다. |
| `SPINDLE_EPHEMERAL_RESERVATION_TTL_MS` | `600000`(10분) | 저장소 예약 수명. 밀리초 단위 양의 정수입니다. |

```dotenv
SPINDLE_EPHEMERAL_EXTENSION_MAX_OVERRIDES=example.extension:104857600
```

`example.extension`을 설치한 확장 기능의 실제 식별자로 바꾸세요.

## 벡터 데이터베이스 재정의

보통 운영자 화면에서 설정합니다. `LUMIVERSE_VECTOR_STORE_PROVIDER`를 지정하면 저장된 제공자/연결을 덮어쓰고 해당 UI 필드를 읽기 전용으로 만듭니다. 저장된 런타임 조정은 계속 적용됩니다. 여기에 넣는 제공자 인증 정보는 비밀 정보입니다.

| 변수 | 기본값 | 변경 내용 |
|----------|---------|-----------------|
| `LUMIVERSE_VECTOR_STORE_PROVIDER` | 저장된 설정 | `lancedb`, `qdrant`, `milvus` 중 선택합니다. 비워 두면 UI 설정을 사용합니다. |
| `LUMIVERSE_QDRANT_URL` | 비어 있음 | Qdrant 사용 시 서버 URL입니다. |
| `LUMIVERSE_QDRANT_API_KEY` | 비어 있음 | 선택적 Qdrant 인증 키입니다. |
| `LUMIVERSE_MILVUS_ADDRESS` | 비어 있음 | Milvus 서버 주소입니다. |
| `LUMIVERSE_MILVUS_DATABASE` | 서버 기본값 | 런타임과 유지보수 도구가 공유하는 Milvus 데이터베이스입니다. |
| `LUMIVERSE_MILVUS_USERNAME` | 비어 있음 | Milvus 사용자 이름입니다. |
| `LUMIVERSE_MILVUS_PASSWORD` | 비어 있음 | Milvus 비밀번호입니다. |
| `LUMIVERSE_MILVUS_SSL` | `false` | 정확히 `true`로 하면 Milvus에 TLS로 연결합니다. |
| `LUMIVERSE_MILVUS_CONNECT_TIMEOUT_MS` | 제공자 기본값 | 밀리초 단위의 양의 연결 제한 시간입니다. |
| `LUMIVERSE_MILVUS_REQUEST_TIMEOUT_MS` | 제공자 기본값 | 밀리초 단위의 음수가 아닌 요청 제한 시간. `0`도 허용합니다. |
| `LUMIVERSE_MILVUS_FLUSH_POLICY` | `per_write` | `manual`이면 명시적 유지보수 때 플러시하고 Strong 읽기로 가시성을 확보합니다. 운영자 화면에 저장한 정책이 우선합니다. 켜기 전에 [Milvus 유지보수 도구](../settings/milvus-maintenance.md)로 검증하세요. |

## 이전과 원격 파일

대화형 가져오기는 [설정 → 마이그레이션](../getting-started/installation.md#migrating-from-sillytavern)을 사용하세요. 다음 시작 시 이전 변수는 Docker의 일회성 가져오기용입니다.

| 변수 | 기본값 | 변경 내용 |
|----------|---------|-----------------|
| `LUMIVERSE_ST_MIGRATE` | `false` | 정확히 `true`로 하면 시작 시 SillyTavern 이전을 켭니다. |
| `SILLYTAVERN_PATH` | `./data/SillyTavern` | 서버/컨테이너에서 보이는 원본 데이터 경로입니다. |
| `SILLYTAVERN_TARGET_USER` | `default-user` | 가져올 SillyTavern 사용자 디렉터리입니다. |
| `SILLYTAVERN_MIGRATION_TARGET` | `5` | 범위: `1` 캐릭터, `2` 월드북, `3` 페르소나, `4` 캐릭터와 채팅, `5` 전체. `1`–`5`로 제한됩니다. |
| `LUMIVERSE_FORCE_NEW_MIGRATION` | `false` | 정확히 `true`이면 완료한 가져오기가 있어도 시작 시 이전을 다시 실행합니다. |
| `LUMIVERSE_ENABLE_SFTP` | 비활성화됨 | `1` 또는 `true`로 선택적 SFTP 원본 탐색을 켭니다. 네이티브 의존성을 불러올 수 있는 런타임에서만 켜세요. 지원하지 않는 Bun 빌드는 가져오기 시 충돌할 수 있습니다. 로컬 및 다른 이전 원본에는 필요하지 않습니다. |
| `LUMIVERSE_ST_MIGRATION_SUBPROCESS` | 활성화됨 | 정확히 `false`이면 문제 해결을 위해 이전 하위 프로세스 실행을 끕니다. |
| `LUMIVERSE_REMOTE_FILE_MAX_BYTES` | `104857600`(100 MiB) | 보호된 가져오기에서 사용할 양의 원격 파일 크기 한도입니다. |
| `LUMIVERSE_REMOTE_FETCH_TIMEOUT_MS` | `30000`(30초) | 원격 HTTP 파일 제공자의 요청별 양의 제한 시간(밀리초)입니다. |

## 기타 선택적 연동

| 변수 | 기본값 | 변경 내용 |
|----------|---------|-----------------|
| `POLLINATIONS_APP_KEY` | 내장 공개 가능 앱 키 | 인스턴스별 Pollinations BYOP 공개 가능 앱 키 재정의입니다. |

이 문서는 실행기, 자식 프로세스, 테스트, 개발자 진단이 내부 제공하는 변수가 아닌 운영자 설정을 다룹니다. 저장소의 `.env.example`은 시작용 템플릿이며, 지원 설정은 템플릿에 없어도 작동합니다.
