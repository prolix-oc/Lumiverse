---
title: Termux 문제 해결
---

# Termux 문제 해결

먼저 [Android / Termux 설치 안내](../getting-started/android-installation.md)를 보세요. 명령은 하나씩 실행하고 첫 오류 메시지를 보관하세요. 런타임 문제와 프런트엔드 빌드 실패를 구분하는 데 도움이 됩니다.

## 패키지 또는 미러 오류

Termux에서 `termux-change-repo`를 실행해 작동하는 미러를 선택한 뒤 다시 시도하세요.

```bash
pkg update
pkg upgrade
```

Termux 설치 출처를 통일하고 서로 다른 출처의 부가 기능을 섞지 마세요. [공식 설치 문서](https://github.com/termux/termux-app#installation)를 참고하세요.

## Bun, glibc, “Bad system call” 오류

현재 실행기는 `glibc-repo`, `glibc-runner`, `proot`를 설치하고 Bun 실행 경로를 검증하며 필요하면 런타임 재빌드를 시도합니다. 먼저 체크아웃을 업데이트하고 일반 실행 경로로 다시 시도하세요.

```bash
cd ~/Lumiverse
git pull --ff-only
./start.sh -b
```

Git이 로컬 수정을 보고하면 `git status`와 `git diff`로 살펴보세요. 업데이트 문제를 해결하기 전에 수정 내용을 보존하세요. `git reset --hard`는 일반적인 복구 명령이 아닙니다.

패키지 설치 자체가 실패했다면 기본 Termux 환경에서 패키지를 다시 설치하세요.

```bash
pkg install glibc-repo
pkg update
pkg install glibc-runner proot
cd ~/Lumiverse
./start.sh -b
```

런타임 또는 설정 오류가 계속되면 아래 Ubuntu 대안을 시도하세요. PRoot는 Linux 사용자 공간을 제공하지만 Android 커널을 그대로 사용하므로 기기의 모든 제약을 해결하지는 못합니다.

## Sharp가 android-arm64 런타임을 불러오지 못함

네이티브 Android Bun에는 Android용 Sharp 바인딩이 필요합니다. 표준 Linux 패키지는 다른 C 라이브러리를 사용합니다. 실행기는 이제 변경 불가능한 Lumiverse 릴리스에서 버전이 맞는 Sharp/libvips 엔진을 다운로드하고 아카이브와 라이브러리를 검증한 뒤, 이미지 처리를 시험하고 나서 백엔드 의존성 설치 완료로 표시합니다. 같은 사전 검사는 서버 시작 전과 Termux 업데이트 중에도 실행되며, 패키지 매니페스트가 바뀌지 않은 업데이트도 포함합니다.

이 수정이 포함된 리비전으로 업데이트한 뒤 평소처럼 다시 시작하세요.

```bash
cd ~/Lumiverse
git pull --ff-only
./start.sh -b
```

첫 실행에는 GitHub 릴리스 다운로드에 접근할 수 있어야 합니다. 네이티브 라이브러리는 `vendor/sharp-android/`에 캐시되며 `node_modules` 바깥에 있습니다. 손상되거나 없는 파일은 다시 다운로드합니다. 체크섬이나 다운로드가 실패하면 실제 오류와 함께 의존성 검증을 중단합니다. 데이터나 잠금 파일을 삭제할 필요는 없습니다. Ubuntu/PRoot 런타임은 계속 표준 Linux Sharp 패키지를 사용합니다.

## Ubuntu / proot-distro 대안

다음 단계는 Ubuntu 안에 별도의 Lumiverse 설치를 만듭니다. 기존 Termux 체크아웃의 데이터를 자동으로 옮기지는 않습니다.

### 1. 기본 Termux에서 Ubuntu 설치

```bash
pkg install proot-distro
proot-distro install ubuntu
proot-distro login ubuntu
```

현재 PRoot-Distro는 `ubuntu:24.04` 같은 명시적 이미지 태그도 지원합니다. 사용하는 버전이 이미지 태그 방식이라면 [설치 참고 문서](https://github.com/termux/proot-distro#quick-start)를 확인하세요. Ubuntu가 이미 설치되어 있다면 재설치하지 말고 `proot-distro login ubuntu`를 사용하세요.

### 2. Ubuntu 안에서 설치하고 실행

Ubuntu에 진입한 뒤 실행합니다.

```bash
apt update
apt install -y git curl ca-certificates unzip nodejs npm
cd ~
git clone https://github.com/prolix-oc/Lumiverse.git
cd Lumiverse
chmod +x start.sh
./start.sh
```

설정을 진행하고 Android 브라우저에서 `http://localhost:7860`을 여세요. 포트를 다르게 설정했다면 해당 포트를 사용하세요. 두 설치가 같은 포트를 두고 충돌하지 않도록 기존 Termux 서버를 먼저 중지하세요.

### 3. 나중에 다시 실행

기본 Termux에서 실행합니다.

```bash
proot-distro login ubuntu
cd ~/Lumiverse
./start.sh
```

서버를 중지한 뒤 `exit`로 Ubuntu에서 나오세요. `~/Lumiverse` 같은 경로는 현재 환경의 홈 폴더를 가리킵니다.

## Apache Arrow, Rollup, Rolldown 빌드 실패

실행기는 이미 Termux 의존성 처리 과정에서 npm으로 프런트엔드 네이티브 바인딩을 복구하고 Bun 설치 캐시를 비웁니다. 먼저 업데이트한 실행기를 `./start.sh -b`로 다시 실행해 오류를 확인하세요.

의존성 설치가 깨졌다면 실행기의 정리 모드가 **백엔드와 프런트엔드의 잠금 파일 및 node_modules를 모두** 제거한 뒤 백엔드 의존성을 다시 설치합니다. 의도적으로 수정한 잠금 파일이 있다면 먼저 보존한 뒤 사용하세요.

```bash
cd ~/Lumiverse
./start.sh --kill-pkgs
./start.sh -b
```

데이터 디렉터리는 유지되지만 의존성 버전이 다시 결정될 수 있습니다. Apache Arrow/백엔드 오류는 프런트엔드 바인딩 오류와 원인이 다를 수 있습니다. 도움을 요청할 때 실패한 패키지 이름과 터미널 출력을 보관하세요.

## <a id="reinstall-while-preserving-your-data"></a>데이터를 보존하면서 재설치

먼저 Lumiverse를 중지하세요. 다음 예시는 기본 `~/Lumiverse/data` 디렉터리를 가정합니다. `.env`에 `DATA_DIR`를 설정했다면 실제 디렉터리를 찾아 백업하세요. 설치가 있는 환경, 즉 기본 Termux 또는 Ubuntu에서 이 단계를 실행하세요.

### 1. 백업하고 확인

이전 백업에 합치지 말고 새 백업 폴더를 만드세요.

```bash
cd ~
mkdir ~/lumi-backup
cp -a ~/Lumiverse/data ~/lumi-backup/data
cp -a ~/Lumiverse/.env ~/lumi-backup/.env
ls -la ~/lumi-backup/data
```

`mkdir`가 폴더가 이미 있다고 알리면 사용하지 않는 다른 이름을 정해 이후 모든 명령에서 사용하세요. 복사가 완료되었고 백업에 데이터베이스, 자산, `lumiverse.identity`가 있는지 확인하세요. 백업이 불완전하면 계속하지 마세요. `data/` 밖의 사용자 지정 파일은 별도로 백업하세요. `.env` 사본은 사용자 지정 데이터 경로와 명시적 암호화 설정 등의 구성을 보존합니다.

### 2. 기존 체크아웃을 보관하고 새로 복제

기존 체크아웃을 옮기기 전에 그 안에서 `git branch --show-current`를 실행해 브랜치를 기록하세요. 데이터를 복원하기 전에 새 체크아웃도 같은 브랜치로 맞춰, 재설치로 staging 데이터베이스가 실수로 main으로 다운그레이드되지 않게 하세요.

```bash
cd ~
mv ~/Lumiverse ~/Lumiverse-old
git clone https://github.com/prolix-oc/Lumiverse.git
cd ~/Lumiverse
```

`Lumiverse-old`에는 사용하지 않는 이름을 쓰세요. 기존 체크아웃을 보관하면 새 설치를 검증하는 동안 복구용 사본으로 사용할 수 있습니다.

새 복제는 `main`에서 시작합니다. 기존 설치가 `staging`이었다면 계속하기 전에 새 체크아웃에서 `git switch staging`을 실행하세요.

### 3. 시작하기 전에 복원

기본 데이터 위치인 경우 다음과 같이 합니다.

```bash
cp -a ~/lumi-backup/data ~/Lumiverse/data
cp -a ~/lumi-backup/.env ~/Lumiverse/.env
chmod +x start.sh
./start.sh -b
```

사용자 지정 `DATA_DIR`라면 설정된 위치로 복원하세요. 복원한 계정 위에서 새 초기 설정을 실행하지 마세요. 로그인한 뒤 캐릭터, 채팅, 설정, 연결을 확인하고 나서 복구 사본을 제거하세요. 이후에도 독립된 백업을 유지하세요.

계정 아카이브와 실행 중인 설치 간 데이터 이동은 [데이터 이동](../data-portability/index.md)을 보세요. 휴대전화 접근이나 PWA 문제는 [Tailscale을 이용한 원격 접속](../getting-started/tailscale.md#troubleshooting)을 참고하세요.
