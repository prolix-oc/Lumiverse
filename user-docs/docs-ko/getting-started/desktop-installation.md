---
title: 데스크톱 설치 안내
---

# 데스크톱 설치 안내

Windows 또는 macOS에서 Git 설치부터 Lumiverse 실행까지 안내합니다. Linux, Docker 및 전체 설정 참고 자료는 [설치](installation.md)를, Android는 [Termux 안내](android-installation.md)를 참고하세요.

번들 네이티브 데스크톱 앱은 [공식 릴리스](https://github.com/prolix-oc/Lumiverse/releases)에서 맞는 설치 파일을 내려받고 [실험적 Lumiverse Desktop](desktop-tray.md) 안내를 따르세요. 번들 릴리스에는 서버와 Bun이 포함되며 내장 인스턴스, 기존 체크아웃, 원격 HTTPS 연결을 선택할 수 있습니다. Linux 릴리스는 AppImage입니다.

아래 과정은 **소스 체크아웃**을 설치하고 웹 브라우저에서 엽니다. Bun과 의존성을 설치하며 별도로 설정하지 않으면 체크아웃 안에 서버 데이터를 저장합니다. 나중에 Desktop의 **브라우저 → 인스턴스 연결… → 기존 체크아웃**에서도 선택할 수 있습니다.

## 1. Git 설치

=== "Windows"

    Windows Terminal에서 **PowerShell**을 여세요. 이 안내에서는 계속 PowerShell을 사용합니다.

    ```powershell
    winget install --id Git.Git -e --source winget
    ```

    `winget`을 사용할 수 없다면 [Git for Windows](https://gitforwindows.org/)에서 설치 파일을 다운로드하세요.

    PowerShell을 완전히 닫았다가 다시 열고 확인하세요.

    ```powershell
    git --version
    ```

=== "macOS"

    **Terminal**을 열고 확인하세요.

    ```bash
    git --version
    ```

    Git이 없다면 Apple 명령줄 도구를 설치하고 완료될 때까지 기다리세요.

    ```bash
    xcode-select --install
    ```

    진행하기 전에 `git --version`을 다시 실행하세요.

## 2. 폴더 선택 및 Lumiverse 다운로드

자신이 소유하고 쓸 수 있는 폴더를 선택하세요. `C:\Windows\System32` 같은 Windows 시스템 폴더 안에는 체크아웃을 두지 마세요. 다음 명령은 홈 폴더 안에 `Lumiverse` 폴더를 만듭니다.

=== "Windows"

    ```powershell
    Set-Location $HOME
    git clone https://github.com/prolix-oc/Lumiverse.git
    Set-Location Lumiverse
    ```

=== "macOS"

    ```bash
    cd ~
    git clone https://github.com/prolix-oc/Lumiverse.git
    cd Lumiverse
    ```

이미 체크아웃이 있다면 다시 복제하지 말고 해당 폴더에서 터미널을 여세요.

## 3. Lumiverse 시작

=== "Windows"

    PowerShell이 스크립트 실행을 막으면 다음을 실행하세요.

    ```powershell
    Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
    ```

    그다음 Lumiverse 폴더에서 실행하세요.

    ```powershell
    .\start.ps1
    ```

=== "macOS"

    ```bash
    chmod +x start.sh
    ./start.sh
    ```

실행기는 필요한 경우 Bun을 설치하고, 의존성을 설치한 뒤 최초 설정 마법사를 엽니다. 안내에 따라 소유자 계정을 만들고 서버를 설정하세요. Lumiverse를 사용하는 동안 터미널을 열어 두세요.

## 4. Lumiverse 열기

브라우저에서 `http://localhost:7860`을 여세요. 설정 중 다른 포트를 선택했다면 그 포트를 사용하세요. 만든 계정으로 로그인하고 [첫 단계](first-steps.md)를 따라 AI 제공자를 연결하고 채팅을 시작하세요.

## 나중에 다시 열기

같은 Lumiverse 폴더에서 터미널을 열고 같은 시작 명령을 실행하세요. 다시 복제하거나 설정을 반복할 필요는 없습니다.

Windows에서는 다음 내용을 `Start Lumiverse.bat`로 저장할 수도 있습니다. 앞서 사용한 홈 폴더 위치를 가정하므로 다른 곳에 설치했다면 경로를 바꾸세요.

```bat
@echo off
cd /d "%USERPROFILE%\Lumiverse" || exit /b 1
powershell -File .\start.ps1
pause
```

선택적으로 사용할 트레이 앱은 [실험적 Lumiverse Desktop](desktop-tray.md)을 참고하세요.

## 업데이트, 이전, staging 사용

- [Lumiverse 업데이트](installation.md#updating)는 운영자 패널과 터미널 명령을 설명합니다.
- [SillyTavern에서 이전하기](installation.md#migrating-from-sillytavern)는 기존 캐릭터, 채팅, 월드북, 페르소나 가져오기를 설명합니다.
- [브랜치 전환](installation.md#switching-branches)은 안정 버전 `main`과 선택적으로 사용할 수 있는 미리보기 `staging`을 설명합니다.
- [시작 스크립트 옵션](installation.md#start-script-options)은 빌드, 설정, 비밀번호 초기화 등 실행기 옵션을 나열합니다.
