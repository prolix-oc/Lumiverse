---
title: Android / Termux 설치 안내
---

# Android / Termux 설치 안내

Android 기기에서 Lumiverse를 실행하는 과정입니다. 컴퓨터에서 이미 Lumiverse를 실행하고 있고 휴대전화로 접속만 하려면 [Tailscale로 원격 접속하기](tailscale.md)를 참고하세요.

## 1. Termux 설치

[F-Droid](https://f-droid.org/en/packages/com.termux/) 또는 [Termux 공식 GitHub 릴리스](https://github.com/termux/termux-app/releases)에서 Termux를 설치하세요. F-Droid 페이지의 **Download APK**로 Termux를 바로 설치할 수 있으며 F-Droid 클라이언트 설치는 선택 사항입니다.

Termux와 Termux 부가 기능은 같은 배포처에서 받아야 합니다. 지원 버전과 배포처 간 호환성은 [Termux 설치 문서](https://github.com/termux/termux-app#installation)를 참고하세요.

## 2. 패키지 업데이트

Termux를 열고 다음 명령을 하나씩 실행하세요. 각 명령이 끝난 다음에 진행하세요.

```bash
pkg update
pkg upgrade
pkg install git nodejs-lts nano
```

패키지 설치 확인에 동의하세요. 미러에 연결할 수 없다면 `termux-change-repo`를 실행해 작동하는 미러를 선택하고 업데이트를 다시 시도하세요.

## 3. Lumiverse 다운로드 및 시작

```bash
cd ~
git clone https://github.com/prolix-oc/Lumiverse.git
cd Lumiverse
chmod +x start.sh
./start.sh
```

실행기는 Termux를 감지하고 필요한 런타임 구성 요소를 설치하며, 설정 전에 Bun 실행 경로를 확인합니다. 프런트엔드 네이티브 의존성 복구도 처리합니다. 첫 실행 전에 glibc를 직접 설치할 필요는 없습니다.

설정 마법사를 따라 진행한 뒤 Android 브라우저에서 `http://localhost:7860`을 여세요. 포트를 바꿨다면 선택한 포트를 사용하세요. Lumiverse 사용 중에는 Termux를 계속 실행해 두세요. Android 배터리 제한으로 백그라운드 서버가 중단될 수 있습니다.

[첫 단계](first-steps.md)에서 AI 제공자를 연결하고 캐릭터를 가져오는 과정을 이어 가세요.

## 4. 나중에 다시 열기

Termux에서 실행하세요.

```bash
cd ~/Lumiverse
./start.sh
```

다시 복제할 필요는 없습니다. 업데이트는 [운영자 패널 또는 명령줄 업데이트 절차](installation.md#updating)를 사용하세요.

## 선택 사항: 실행 바로가기 추가

Termux 기본 Bash 셸을 사용한다면 설정 파일을 여세요.

```bash
nano ~/.bashrc
```

다음 줄을 한 번만 추가하세요.

```bash
alias lumi='cd ~/Lumiverse && ./start.sh'
alias lumiup='cd ~/Lumiverse && git pull --ff-only && ./start.sh -b'
```

**Ctrl+X**, **Y**, **Enter**로 저장한 뒤 다시 불러오세요.

```bash
source ~/.bashrc
```

`lumi`로 시작하거나 `lumiup`으로 업데이트 후 다시 빌드하세요. 체크아웃 위치가 다르면 별칭을 수정하세요.

## 설정 실패 시

런타임 오류, 빌드 실패, Ubuntu/proot-distro 대체 방법, 데이터를 보존한 재설치는 [Termux 문제 해결](../reference/termux-troubleshooting.md)을 참고하세요.
