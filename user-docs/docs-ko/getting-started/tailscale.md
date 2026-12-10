---
title: Tailscale 원격 접속
---

# Tailscale 원격 접속

이 안내서는 모바일 PWA를 설치하기에 적합한 HTTPS 주소로 휴대폰이나 다른 컴퓨터에서 호스트 컴퓨터의 Lumiverse에 접속하는 방법을 설명합니다. 먼저 [로컬에서 Lumiverse를 실행](desktop-installation.md)하세요.

## 1. 기기 연결하기

호스트와 클라이언트 기기에 [Tailscale](https://tailscale.com/download)을 설치하고 같은 tailnet에 로그인합니다. Android와 iOS는 해당 앱 스토어에서 다운로드하세요. 두 기기 모두 Tailscale 연결을 유지하세요.

## 2. 로컬 서버 확인하기

평소처럼 Lumiverse를 실행하고 호스트에서 `http://localhost:7860`을 엽니다. 다른 포트를 설정했다면 아래 명령에서도 해당 포트로 바꾸세요. Lumiverse를 실행한 상태로 둡니다.

## 3. HTTPS 켜기

[Tailscale DNS 설정](https://login.tailscale.com/admin/dns)에서 **MagicDNS**와 **HTTPS Certificates**를 켭니다. Tailscale 관리 콘솔에서 호스트의 전체 `.ts.net` 이름을 확인하세요.

호스트에서 다음을 실행합니다.

```bash
tailscale serve --bg --https=443 http://127.0.0.1:7860
tailscale serve status
```

활성화 안내가 나오면 따르세요. 상태 출력에 HTTPS 주소가 표시됩니다. Serve는 tailnet 안에서 해당 주소를 공유합니다. `--bg`를 설정하면 Tailscale이나 호스트가 재시작된 뒤에도 다시 제공됩니다. 호스트 재부팅 후에는 Lumiverse도 시작해야 합니다. [Tailscale Serve 참고 문서](https://tailscale.com/docs/reference/tailscale-cli/serve)를 확인하세요.

## 4. Lumiverse에 HTTPS 주소 설정하기

로컬 Lumiverse 브라우저에서 다음을 진행합니다.

1. **설정 → 운영자 → 신뢰하는 호스트 이름**을 엽니다.
2. **직접 추가**를 선택하고 `https://your-device.your-tailnet.ts.net`처럼 전체 HTTPS 출처를 입력합니다.
3. 추가한 뒤, Lumiverse를 다시 시작하기 전에 아래 로컬 프록시 설정을 합니다.

이 HTTP 리버스 프록시가 전달하는 호스트와 프로토콜을 Lumiverse가 신뢰하도록 호스트의 `.env`를 편집합니다.

```dotenv
TRUSTED_PROXIES=127.0.0.1
```

`TRUSTED_PROXIES`에 다른 프록시가 이미 있으면 쉼표로 구분된 목록에 `127.0.0.1`을 추가하세요. 저장한 뒤 다시 시작합니다. 환경 편집기는 [시작 스크립트 옵션](installation.md#start-script-options)을 참고하거나 `.env`를 직접 편집하세요.

경로나 `:7860` 없이 전체 HTTPS 출처를 사용하세요. 호스트 이름만 입력하면 Lumiverse의 백엔드 포트가 기본으로 적용되는데, 이는 Serve의 HTTPS 포트와 다릅니다. 이렇게 호스트를 지정하는 구성에는 광범위한 **원격 모드**가 필요하지 않습니다.

## 5. 다른 기기에서 열기

Tailscale이 연결된 상태에서 `tailscale serve status`에 표시된 HTTPS 주소를 엽니다. `:7860`은 로컬 백엔드 포트이므로 붙이지 마세요. Lumiverse에 로그인합니다.

모바일 PWA는 이 HTTPS 주소에서 브라우저의 **앱 설치** 또는 **홈 화면에 추가**로 설치하세요. iPhone에서는 Safari 공유 메뉴의 **홈 화면에 추가**를 사용합니다. 설치된 앱을 열고 로그인하여 채팅에 접근할 수 있는지 확인하세요.

## <a id="troubleshooting"></a>문제 해결

- **호스트에서 localhost가 열리지 않음:** 로컬 서버부터 해결하세요. 포트와 터미널 출력을 확인합니다.
- **원격 주소가 열리지 않음:** 두 기기의 Tailscale 연결, tailnet 접근 규칙, `tailscale serve status`를 확인합니다.
- **호스트가 거부되거나 로그인 실패:** 신뢰하는 호스트 이름과 로컬 프록시 설정을 다시 확인하고 재시작합니다. 인증 출처 재정의는 [설정](installation.md#configuration)을 참고하세요.
- **브라우저는 되지만 설치된 앱은 안 됨:** 브라우저에서 같은 HTTPS 주소를 열고, PWA 바로가기가 다른 주소를 가리키면 해당 주소에서 다시 설치하세요. 사이트 데이터 삭제는 필요할 때만 하세요. 로그아웃되며 브라우저의 로컬 상태가 지워집니다.
- **업데이트 뒤 앱이 오래된 화면을 표시함:** 운영자 패널이나 [업데이트 명령](installation.md#updating)으로 다시 빌드하고 브라우저에서 새로고침한 뒤 PWA를 다시 엽니다.

호스트에서 이 HTTPS 매핑을 중지하려면 다음을 실행합니다.

```bash
tailscale serve --https=443 off
```
