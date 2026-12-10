---
title: 통합 로그인
---

# 통합 로그인

소유자는 Lumiverse를 OpenID Connect 신원 프로바이더에 연결해 사용자가 SSO로 로그인하도록 할 수 있습니다. 현재 **authentik**, **Authelia**, **Keycloak**용 프로바이더 템플릿을 지원합니다.

SSO는 기본 상태에서 안전하도록 설계되었습니다.

- SSO는 사용자를 자동 생성하지 **않습니다**.
- SSO는 이메일 주소가 일치한다고 계정을 자동 연결하지 **않습니다**.
- 사용자는 먼저 Lumiverse에 존재해야 하며, 로컬로 로그인한 뒤 SSO 신원을 명시적으로 연결해야 합니다.
- 비상 복구용으로 로컬 비밀번호가 있는 소유자 계정을 하나 이상 유지하세요.

---

## 시작하기 전에

필요한 사항은 다음과 같습니다.

1. `https://app.example.com` 같은 고정된 공개 URL로 접근 가능한 정상 작동 중인 Lumiverse 인스턴스.
2. Lumiverse 소유자 권한.
3. 신원 프로바이더 관리자 권한.
4. **설정 → 운영자 → 신뢰할 수 있는 호스트 이름**에 추가한 공개 HTTPS 원본. 인증 탐색이 원본을 인식하도록 추가 후 Lumiverse를 재시작하세요.

`AUTH_BASE_URL=https://app.example.com`으로 인증을 하나의 공개 원본에 고정할 수 있지만 더 이상 필수는 아닙니다. 등록할 콜백 URL은 계속 아래의 프로바이더별 **공개 Lumiverse 원본**을 기준으로 합니다.

---

## Lumiverse 설정

1. 로컬 비밀번호로 소유자 계정에 로그인합니다.
2. **설정 > SSO**를 엽니다.
3. **authentik**, **Authelia**, **Keycloak** 중 프로바이더 템플릿을 고릅니다.
4. 다음을 입력합니다.
   - **이름**: `authentik` 같은 알아보기 쉬운 표시 이름.
   - **슬러그**: `authentik`, `authelia`, `keycloak` 같은 고정 프로바이더 ID.
   - **발급자 URL**: 프로바이더의 OIDC 발급자.
   - **탐색 URL**: 보통 비워 둡니다. Lumiverse가 발급자 URL에서 `/.well-known/openid-configuration`을 유도합니다.
   - **공개 Lumiverse 원본**: `https://app.example.com` 같은 Lumiverse 원본.
   - **클라이언트 ID**: 신원 프로바이더에서 받은 값.
   - **클라이언트 비밀값**: 신원 프로바이더에서 받은 값.
   - **범위**: `openid profile email`.
5. **탐색 테스트**를 클릭합니다.
6. 프로바이더를 활성화합니다.
7. 저장합니다.
8. Lumiverse를 다시 시작합니다.
9. **설정 > SSO**로 돌아가 프로바이더 행이 **활성**인지 확인합니다.
10. 표시된 **리디렉션** URI를 신원 프로바이더에 복사합니다.

리디렉션 URI 형식은 다음과 같습니다.

```text
https://app.example.com/api/auth/oauth2/callback/<slug>
```

예를 들면 다음과 같습니다.

```text
https://app.example.com/api/auth/oauth2/callback/authentik
```

리디렉션 URI의 스킴, 호스트, 포트, 경로, 슬러그는 정확히 일치해야 합니다. Lumiverse는 Better Auth 1.7 업그레이드에서도 이 콜백 경로를 유지하고 라이브러리의 새 내부 경로로 매핑하므로 기존 프로바이더 등록을 바꿀 필요가 없습니다.

---

## 소유자 계정 연결

프로바이더가 활성화되면 진행합니다.

1. 로컬 소유자 비밀번호로 Lumiverse에 로그인합니다.
2. **설정 > SSO**를 엽니다.
3. **구성된 프로바이더**에서 해당 프로바이더의 연결 아이콘을 클릭합니다.
4. 신원 프로바이더의 인증 절차를 완료합니다.
5. Lumiverse가 SSO 설정 페이지로 돌아와 연결된 신원을 표시합니다.

이 연결이 있어야만 해당 Lumiverse 계정으로 SSO 로그인할 수 있습니다.

---

## 다른 사용자에게 SSO 추가

현재 SSO 설정은 소유자 범위입니다. 먼저 소유자 계정을 연결하고 검증하는 데 사용하세요.

더 많은 사용자에게 도입하려면 **설정 > 사용자**에서 평소처럼 로컬 사용자를 만들고 로컬 비밀번호를 유지하세요. 사용 중인 Lumiverse 버전에 소유자가 아닌 계정의 명시적 연결 또는 프로비저닝 절차가 제공되기 전에는 일반 사용자에게 SSO를 강제하지 마세요.

권장 도입 순서는 다음과 같습니다.

1. **설정 > 사용자**에서 로컬 사용자를 만듭니다.
2. 사용자 이름/비밀번호 로그인을 유지합니다.
3. 소유자 계정으로 SSO를 검증합니다.
4. 영향을 받는 모든 계정에 의도적인 계정 연결 경로가 마련된 뒤에만 SSO 사용을 확대합니다.

모든 로컬 소유자 자격 증명을 삭제하거나 비활성화하지 마세요. 복구 경로를 유지하세요.

---

## authentik 설정

authentik에서 Lumiverse용 OAuth2/OpenID 프로바이더와 애플리케이션을 만듭니다.

### 1. 프로바이더 만들기

1. authentik에서 **Applications > Providers**로 이동합니다.
2. **Create**를 클릭합니다.
3. **OAuth2/OpenID Provider**를 선택합니다.
4. 다음을 구성합니다.
   - **Name**: `Lumiverse`.
   - **Client type**: `Confidential`.
   - **Client ID**: 고정 값을 생성하거나 입력합니다.
   - **Client Secret**: 비밀값을 생성해 Lumiverse에 복사합니다.
   - **Redirect URIs/Origins**: Lumiverse 리디렉션 URI를 정확히 추가합니다.
   - **Signing Key**: 사용자 지정 정책이 없다면 authentik의 기본 서명 키를 사용합니다.
   - **Subject mode**: 보통 사용자 ID를 기반으로 하는 안정적인 주체 값을 사용합니다.
5. 저장합니다.

리디렉션 URI 예시:

```text
https://app.example.com/api/auth/oauth2/callback/authentik
```

### 2. 애플리케이션 만들기

1. **Applications > Applications**로 이동합니다.
2. **Create**를 클릭합니다.
3. 다음을 구성합니다.
   - **Name**: `Lumiverse`.
   - **Slug**: `lumiverse`.
   - **Provider**: 위에서 만든 프로바이더를 선택합니다.
4. 저장합니다.

### 3. Lumiverse 값

**설정 > SSO**에서 다음 값을 사용합니다.

| Lumiverse 필드 | 값 |
|-----------------|-------|
| 프로바이더 | `authentik` |
| 슬러그 | `authentik` |
| 발급자 URL | `https://auth.example.com/application/o/lumiverse/` |
| 범위 | `openid profile email` |
| 공개 Lumiverse 원본 | `https://app.example.com` |

`auth.example.com`, `lumiverse`, `app.example.com`을 실제 도메인과 authentik 애플리케이션 슬러그로 바꾸세요.

---

## Authelia 설정

Authelia에 Lumiverse를 OpenID Connect 클라이언트로 추가합니다.

### 1. OIDC 클라이언트 구성

Authelia의 OpenID Connect 구성에 클라이언트 항목을 추가하세요. 정확한 파일 구조는 Authelia 버전과 배포 방식에 따라 다르지만 클라이언트에는 다음 값이 필요합니다.

```yaml
client_id: lumiverse
client_name: Lumiverse
client_secret: <hashed-or-digested-secret-required-by-your-authelia-version>
redirect_uris:
  - https://app.example.com/api/auth/oauth2/callback/authelia
scopes:
  - openid
  - profile
  - email
grant_types:
  - authorization_code
response_types:
  - code
token_endpoint_auth_method: client_secret_basic
```

Authelia는 사용하는 버전이 요구하는 형식의 클라이언트 비밀값을 필요로 합니다. 다이제스트/해시 생성은 Authelia 문서를 따르세요.

구성을 바꾼 뒤 Authelia를 다시 시작하거나 다시 불러오세요.

### 2. Lumiverse 값

**설정 > SSO**에서 다음 값을 사용합니다.

| Lumiverse 필드 | 값 |
|-----------------|-------|
| 프로바이더 | `Authelia` |
| 슬러그 | `authelia` |
| 발급자 URL | Authelia 발급자, 일반적으로 `https://auth.example.com` |
| 범위 | `openid profile email` |
| 공개 Lumiverse 원본 | `https://app.example.com` |

저장한 뒤 Lumiverse를 다시 시작하고 소유자 계정을 연결하세요.

---

## Keycloak 설정

Keycloak에서 Lumiverse 사용자를 인증할 realm에 비공개 OIDC 클라이언트를 만듭니다.

### 1. 클라이언트 만들기

1. Keycloak에서 대상 realm을 선택합니다.
2. **Clients**로 이동합니다.
3. **Create client**를 클릭합니다.
4. 다음을 구성합니다.
   - **Client type**: `OpenID Connect`.
   - **Client ID**: `lumiverse`.
   - **Name**: `Lumiverse`.
5. 다음을 켭니다.
   - **Standard flow**.
   - **Client authentication**.
6. 저장합니다.

### 2. 리디렉션 구성

클라이언트 설정에서 다음을 지정합니다.

| Keycloak 필드 | 값 |
|----------------|-------|
| Valid redirect URIs | `https://app.example.com/api/auth/oauth2/callback/keycloak` |
| Web origins | `https://app.example.com` |

운영 환경에서는 가능하면 와일드카드를 피하세요.

### 3. 클라이언트 비밀값 가져오기

1. 클라이언트를 엽니다.
2. **Credentials**로 이동합니다.
3. 클라이언트 비밀값을 Lumiverse에 복사합니다.

### 4. Lumiverse 값

**설정 > SSO**에서 다음 값을 사용합니다.

| Lumiverse 필드 | 값 |
|-----------------|-------|
| 프로바이더 | `Keycloak` |
| 슬러그 | `keycloak` |
| 발급자 URL | `https://keycloak.example.com/realms/<realm>` |
| 범위 | `openid profile email` |
| 공개 Lumiverse 원본 | `https://app.example.com` |

Keycloak 발급자는 realm별로 다릅니다. 예를 들면 다음과 같습니다.

```text
https://keycloak.example.com/realms/main
```

---

## PWA와 모바일 동작

Lumiverse는 가능하면 SSO 인증을 팝업이나 별도 창으로 엽니다. 설치된 PWA가 인증 중 현재 경로를 잃지 않도록 합니다.

모바일 플랫폼에서는 신원 프로바이더가 외부 브라우저나 시스템 웹뷰에서 열릴 수 있습니다. 인증을 완료하면 Lumiverse는 원래 앱 창에 알리고 세션 또는 연결 계정 상태를 새로 고칩니다.

모바일 브라우저가 팝업을 막으면 같은 탭에서 이동할 수 있습니다.

---

## 문제 해결

### Authentik에 `missing, invalid, or mismatching redirection URI`가 표시됨

Lumiverse가 보낸 `redirect_uri`가 authentik에 등록된 URI와 정확히 일치하지 않습니다.

다음을 확인하세요.

1. **설정 → 운영자 → 신뢰할 수 있는 호스트 이름**에 공개 원본이 있고, 추가 후 Lumiverse를 다시 시작했는지 확인합니다.
2. **설정 > SSO > 공개 Lumiverse 원본**이 같은 원본인지 확인합니다.

   ```text
   https://app.example.com
   ```

3. SSO 프로바이더를 저장한 뒤 Lumiverse를 다시 시작했는지 확인합니다.
4. 프로바이더 행이 **재시작 필요**가 아닌 **활성**인지 확인합니다.
5. 프로바이더 행의 **리디렉션** 값이 프로바이더의 허용 리디렉션 URI와 정확히 일치하는지 확인합니다.
6. Lumiverse의 프로바이더 슬러그가 리디렉션 URI 경로와 일치하는지 확인합니다.

예를 들어 슬러그가 `authentik`이면 다음이 필요합니다.

```text
https://app.example.com/api/auth/oauth2/callback/authentik
```

### 로그인 페이지에 SSO 버튼이 나타나지 않음

프로바이더는 활성화되어 있고 실제 활성 상태여야 합니다. 프로바이더를 저장하고 Lumiverse를 다시 시작한 뒤 **설정 > SSO**를 확인하세요.

### 로그인 시 가입이 비활성화되어 있다고 표시됨

SSO 신원이 기존 Lumiverse 계정에 연결되지 않았다면 정상적인 동작입니다. 먼저 로컬로 로그인한 뒤 **설정 > SSO**에서 SSO 프로바이더를 연결하세요.

### 소유자가 신원 프로바이더에 없음

로컬 소유자 비밀번호를 계속 사용하세요. 로컬 소유자 자격 증명을 제거하지 마세요. 신원 프로바이더에 소유자를 추가하고 프로바이더 로그인을 성공적으로 완료할 수 있을 때만 신원을 연결하세요.

### 리디렉션 URI를 바꿨는데 이전 값을 계속 사용함

BetterAuth는 Lumiverse 시작 시 SSO 프로바이더를 불러옵니다. 프로바이더를 저장하고 Lumiverse를 다시 시작하세요. 시작 로그에 활성 리디렉션 URI가 표시됩니다.

```text
[Auth] SSO authentik redirect URI: https://app.example.com/api/auth/oauth2/callback/authentik
```
