---
title: 실행 순서
---

# 실행 순서

이 안내서는 프롬프트를 조립할 때 매크로가 정확히 **언제**, **어떻게** 평가되는지 설명합니다. SillyTavern에서 옮겨 왔다면 주의 깊게 읽어 주세요. Lumiverse는 매크로 결과를 캐시하거나 후처리로 순서 문제를 해결하지 않습니다. 작성한 내용이 작성한 순서대로 실행됩니다.

---

## 전체 흐름

전송을 누르면 Lumiverse는 정해진 순서로 프롬프트를 구성합니다. 처음부터 끝까지의 전체 과정입니다.

```
1.  Load character, persona, chat, connection, preset
2.  Resolve alternate field selections (per-chat overrides)
3.  Build the macro environment (all data snapshots taken NOW)
4.  Activate World Info (keyword scan + vector search)
5.  Walk preset blocks in order:
       → Evaluate each block's macros
       → Insert structural content (description, scenario, etc.)
       → Insert chat history (each message macro-evaluated independently)
       → Insert World Info entries at their configured positions
6.  Inject Author's Note at configured depth (macro-evaluated)
7.  Inject utility prompts (continue nudge, impersonation, etc.)
8.  Apply assistant prefill and prompt bias
9.  Apply context filters (HTML stripping, details removal, etc.)
10. Merge sampler parameters (preset → connection → request overrides)
11. Send to AI provider
```

핵심은 **매크로 평가가 5단계의 블록 순회 중 이루어진다**는 점입니다. 매크로 환경은 3단계에서 한 번 만들고 모든 블록에서 재사용합니다. 월드 정보는 매크로 실행 *전*인 4단계에서 활성화합니다.

---

## 매크로 평가 방식

### 깊이 우선 평가와 작은 안전 재시도 루프

Lumiverse는 주로 한 번의 AST 순회로 매크로를 평가하며, 중첩 매크로를 깊이 우선으로 해석하고 반환된 매크로 텍스트를 그 자리에서 확장합니다. 같은 템플릿 뒤쪽에서 바꾼 상태에 앞쪽 출력이 의존하는 예외적 상황에 대비해 작은 외부 재시도 루프(블록당 최대 2회)를 안전장치로 유지합니다.

```
Pass 1: parse the block into an AST
        resolve nested macros depth-first
        expand any macro output that still contains {{...}} inline

Pass 2: only runs if the overall block changed in a way that might expose
        newly-resolvable macros due to state mutations elsewhere in the block
```

각 평가 회차는 다음과 같습니다.

1. 텍스트를 AST(추상 구문 트리)로 **분석**합니다.
2. 모든 매크로를 왼쪽부터 깊이 우선으로 **평가**합니다.
3. 가능하면 **중첩되거나 반환된 매크로 텍스트를 그 자리에서 확장**합니다.
4. 블록 변화가 여전히 영향을 줄 수 있을 때만 **한 번 재시도**합니다.

대부분의 중첩 매크로 연결은 한 회차에 해소되며, 왼쪽에서 오른쪽으로의 결정적인 상태 흐름은 유지됩니다.

!!! warning "SillyTavern에서 옮겨 온 경우"
    Lumiverse는 같은 블록 뒤에서 발생하는 부수 효과를 앞에서 볼 수 있도록 매크로 순서를 바꾸지 않습니다. `{{getvar::key}}`를 `{{setvar::key::value}}`보다 앞에 두면 읽기가 먼저 실행되어 이전 값 또는 빈 값을 얻습니다. `{{if}}`, `{{switch}}` 같은 분기 매크로는 선택한 분기만 해석하므로 선택하지 않은 분기의 부수 효과는 실행되지 않습니다.

### 왼쪽부터 깊이 우선으로

한 회차 안에서는 읽는 순서, 즉 왼쪽에서 오른쪽, 위에서 아래로 매크로를 해석합니다. 중첩 매크로(매크로 인수 안의 매크로)는 바깥 매크로가 실행되기 전에 해석됩니다.

```
{{setvar::greeting::Hello}} {{getvar::greeting}}
           ↑ runs first                ↑ runs second, gets "Hello"
```

```
{{pick::{{getvar::option_a}}::{{getvar::option_b}}::{{getvar::option_c}}}}
        ↑ resolved first     ↑ then this          ↑ then this
                    ↑ then pick runs with the three resolved values
```

### 결과 캐시 없음

`{{user}}`는 호출할 때마다 핸들러를 다시 실행합니다. `{{random::1::100}}`은 매번 새 숫자를 만듭니다. `{{getvar::key}}`는 현재 값을 읽습니다. 같은 블록 안이나 블록 사이에서 사용 결과를 캐시하지 않습니다.

같은 블록에서 `{{random::1::100}}`을 두 번 호출하면 서로 다른 숫자를 얻습니다. 여러 곳에서 같은 난수가 필요하면 변수에 저장하세요.

```
{{setvar::today_roll::{{random::1::100}}}}
You rolled a {{getvar::today_roll}}. That's right, {{getvar::today_roll}}.
```

---

## 블록 처리 순서

블록은 프리셋의 `prompt_order`에 나타난 순서대로 처리합니다. 활성 블록마다 조립 서비스는 다음 중 하나를 수행합니다.

### 콘텐츠 블록(사용자 지정 텍스트)

블록의 `content` 필드를 매크로 평가기로 처리합니다. 해석된 텍스트는 블록에 설정된 `role`의 프롬프트 메시지가 됩니다.

```
Block: "You are {{char}}. {{description}}"
  → Evaluate macros
  → Result: "You are Aria. A curious adventurer..."
  → Add as system message
```

### 구조 마커

`char_description`, `char_personality`, `scenario` 같은 마커가 있는 블록에는 자체 콘텐츠가 없습니다. 대응하는 매크로(`{{description}}`, `{{personality}}`, `{{scenario}}`)로 캐릭터 카드의 내용을 가져옵니다. 다른 콘텐츠 블록과 같은 방식으로 매크로를 평가합니다.

### 채팅 기록 마커

`chat_history` 블록은 모든 채팅 메시지를 삽입합니다. **각 메시지의 매크로는 독립적으로 평가**합니다. 한 메시지의 매크로는 변수 부수 효과를 제외하면 다음 메시지의 평가에 영향을 주지 않습니다.

### 월드 정보 마커

`world_info_before`와 `world_info_after` 마커는 활성화된 월드 정보 항목을 삽입합니다. 다른 프롬프트 콘텐츠처럼 활성 항목의 내용도 삽입 전에 매크로를 평가합니다.

### 비활성 블록

완전히 건너뜁니다. 평가도 출력도 없습니다. [프리셋 프로필](preset-profiles.md)도 컨텍스트별로 블록을 켜고 끄는 방식으로 작동합니다.

### 삽입 트리거

블록에 `injectionTrigger`가 설정되어 있으면(예: `["continue", "regenerate"]`만) 목록에 없는 생성 유형에서는 건너뜁니다. 트리거 목록이 비어 있으면 항상 포함합니다.

---

## 단계별 처리 시점

각 단계에서 사용 가능한 데이터를 설명한 정확한 순서입니다.

### 1~2단계: 데이터 불러오기

데이터베이스에서 캐릭터, 페르소나, 프리셋, 연결, 채팅을 불러옵니다. 대체 필드 선택을 해석합니다. 이 채팅에 대체 설명을 선택했다면 다른 작업에 앞서 캐릭터 설명을 교체합니다.

### 3단계: 매크로 환경 구성

모든 데이터의 스냅샷을 만들어 매크로 환경에 저장합니다. 매크로가 읽는 데이터는 다음과 같습니다.

- `{{char}}`, `{{user}}`, `{{group}}` — 이 시점의 이름으로 고정
- `{{description}}`, `{{personality}}`, `{{scenario}}` — 대체 필드가 적용된 캐릭터 필드
- `{{persona}}` — 페르소나 설명에 페르소나 아웃렛이 없는 활성 추가 기능을 덧붙인 내용
- `{{persona_outlet::name}}` — 해당 페르소나 전용 아웃렛에 할당된 활성 추가 기능
- `{{lastMessage}}`, `{{messageCount}}` — 이 시점의 채팅 상태
- `{{rejectedSwipe}}` — 재생성/스와이프 시 새 스와이프를 준비하기 전에 캡처한 대상 응답 내용. 그 외에는 빈 값
- `{{model}}`, `{{maxContext}}` — 연결/모델 정보
- 프롬프트 변수 — 최종 사용자가 구성한 입력을 로컬 변수 범위에 초기화
- 변수 — 로컬 및 전역 변수 맵 불러오기

!!! info "스냅샷의 의미"
    환경은 **한 번만** 만듭니다. 매크로가 `{{setvar}}`로 변수를 바꾸면 같은 블록이나 뒤 블록의 매크로는 새 값을 봅니다(변수는 실시간 참조입니다). 하지만 캐릭터/페르소나/채팅 데이터는 스냅샷이므로 조립 도중 바뀌지 않습니다.

### 4단계: 월드 정보 활성화

캐릭터 연결, 페르소나 연결, 전역 월드북의 모든 항목을 모아 활성화 과정을 실행합니다.

1. 최근 메시지에서 키워드 스캔
2. 선택 논리(AND/NOT/OR)
3. 확률 판정
4. 지연/고정/쿨다운 상태
5. 그룹 경쟁
6. 우선순위 정렬
7. 예산 적용(항목 수 한도, 토큰 예산)

**어떤 블록도 처리하기 전에 수행합니다.** 활성 항목은 위치(앞, 뒤, 깊이 등)별로 나누어 삽입할 준비를 합니다.

월드 정보 내용은 삽입 전에 매크로를 평가합니다. 따라서 활성 항목 안에서도 `{{char}}`, `{{if}}`, 변수, 아웃렛 참조가 해석됩니다.

### 5단계: 블록 순회

블록을 순서대로 처리하며 각 블록에서 다음을 수행합니다.

1. 활성 여부 확인 → 꺼져 있으면 건너뜀
2. 삽입 트리거 확인 → 생성 유형이 맞지 않으면 건너뜀
3. 매크로 평가기로 블록 내용 평가
4. 결과를 블록 역할의 메시지로 프롬프트에 추가

월드 정보 항목은 마커 블록(`world_info_before` 또는 `world_info_after`)에 도달하면 삽입합니다. 명시적 마커 블록이 없으면 블록 반복문 뒤에 기본 위치로 자동 삽입합니다.

채팅 메시지는 `chat_history` 마커 블록에 도달하면 삽입합니다.

### 6단계: 작가 노트

모든 블록을 처리한 뒤 작가 노트가 설정되어 있으면 다음과 같이 처리합니다.

1. 매크로 평가
2. 메시지 목록의 `result.length - depth` 위치에 삽입

### 7~8단계: 보조 프롬프트

다음은 마지막에 삽입합니다.

- **이어쓰기 유도** — 이어쓰기 생성 지침
- **사용자 대행 프롬프트** — AI가 사용자로 작성할 때의 지침
- **어시스턴트 프리필** — AI 응답을 시작할 텍스트
- **프롬프트 바이어스** — 생성에 영향을 주는 접두사
- **재생성 피드백** — 재생성 이유에 대한 사용자 피드백

모두 매크로 평가를 거칩니다.

### 9단계: 컨텍스트 필터

다른 처리가 끝난 뒤 채팅 기록 메시지에 적용합니다.

- **HTML 태그 제거** — 이전 메시지의 서식 태그 제거
- **상세 블록 제거** — 이전 메시지의 `<details>` 제거
- **Loom 태그 제거** — 이전 메시지의 Loom 관련 태그 제거

각 필터에는 `keepDepth`가 있습니다. 끝에서 해당 수만큼의 메시지는 건드리지 않습니다.

---

## 블록 사이의 변수 부수 효과

공유 환경에서 블록을 순차 평가하므로 변수 매크로의 블록 간 동작은 예측 가능합니다.

```
Block 1 (system): {{setvar::scene_count::0}}

Block 2 (system): Scene count is {{getvar::scene_count}}
                   → "Scene count is 0"

Block 3 (system): {{incvar::scene_count}}
                   Scene count is now {{getvar::scene_count}}
                   → "Scene count is now 1"
```

한 블록에서 바꾼 변수는 모든 뒤쪽 블록에서 볼 수 있습니다. 이는 **결정적**입니다. 순서를 바꿀 수 있는 캐싱이나 지연 평가는 없습니다.

---

## 조건부 평가

`{{if}}` 매크로는 조건을 평가하고 일치하는 분기만 반환합니다.

```
{{if::{{isGroupChat}}}}
Group members: {{group}}
{{else}}
Private chat with {{char}}
{{/if}}
```

### 조건 규칙

조건은 `""`(빈 값), `"0"`, `"false"`, `"null"`, `"undefined"` 중 하나가 아니면 **참으로 취급**됩니다.

조건 안에서 비교 연산자를 사용할 수 있습니다.

| 연산자 | 예시 | 참고 |
|----------|---------|-------|
| `==` | `{{if::{{messageCount}} == 10}}` | 양쪽이 숫자이면 숫자로, 그 외에는 문자열로 비교 |
| `!=` | `{{if::{{user}} != Guest}}` | |
| `>` | `{{if::{{messageCount}} > 5}}` | 숫자 비교 |
| `>=` | `{{if::{{getvar::hp}} >= 0}}` | |
| `<` | `{{if::{{random::1::100}} < 30}}` | |
| `<=` | `{{if::{{getvar::trust}} <= 50}}` | |

### 분기 평가

**선택한 분기만 해석합니다.** `{{if}}` 매크로는 본문 평가를 미루고 조건을 확인한 다음 해당 분기만 해석합니다. 버려진 분기의 부수 효과 매크로(`{{setvar}}` 등)는 **실행되지 않습니다**.

```
{{if::{{isGroupChat}}}}
{{.greeting = Welcome everyone!}}
{{else}}
{{.greeting = Hello {{char}}!}}
{{/if}}

{{.greeting}} // Safely outputs the correct greeting without side-effect collisions
```

---

## 중첩 제한

| 제한 | 값 | 결과 |
|-------|-------|-------------|
| **최대 평가 회차** | 5 | 평가를 중단하고 남은 `{{`를 일반 텍스트로 유지 |
| **최대 중첩 깊이** | 20 | 오류 진단 표시, 너무 깊이 중첩된 매크로는 빈 문자열 반환 |
| **AST 캐시** | 32개 항목 | 가장 오래된 캐시 구문 트리 제거(LRU) — 성능에만 관여하며 동작에는 영향 없음 |

5회 제한에 도달했다면 무한 재귀일 가능성이 높습니다(매크로 A가 B를 출력하고 B가 A를 출력). 연결을 단순화하세요.

---

## SillyTavern과의 차이

SillyTavern 프리셋을 옮길 때 주의할 동작입니다.

| 동작 | SillyTavern | Lumiverse |
|----------|-------------|-----------|
| **평가 회차** | 단일 회차 + 후처리 정리 | 그 자리 확장과 작은 재시도 루프가 있는 깊이 우선 AST 평가 |
| **결과 캐싱** | 한 회차 안에서 매크로 결과를 캐시할 수 있음 | 캐시 없음 — 호출마다 재평가 |
| **실행 순서** | 후처리가 순서 변경/문제 수정 가능 | 엄격하게 왼쪽부터, 위에서 아래로 |
| **월드 정보 매크로** | 항목 매크로 평가 | 삽입 전에 항목 매크로 평가 |
| **`{{random}}`** | 캐시되면 같은 값이 나올 수 있음 | 호출마다 항상 새 값 반환 |
| **부수 효과** | 캐싱으로 완화될 수 있음 | 즉시 적용되어 이후 매크로에 보임 |
| **오류 처리** | 다양함 | 닫혀 있고 범위가 없는 알 수 없는 매크로는 중첩 인수를 포함해 [원래 표기](macros-reference.md#unknown-macros-and-imported-templates)를 유지하며, 닫히지 않았거나 이스케이프된 형식은 복구 처리 |
| **레거시 구문** | 다양함 | `<USER>`, `<BOT>`, `<CHAR>` 자동 변환 |

### 실용적인 마이그레이션 팁

1. **순서에 대한 편법에 의존하지 마세요.** 블록 A가 변수를 설정하고 블록 B가 읽으면 프리셋 순서에서 A가 먼저 와야 합니다. 예외는 없습니다.

2. **난수를 저장하세요.** `{{random}}`으로 얻은 같은 값을 여러 곳에서 써야 한다면 먼저 `{{setvar}}`로 저장하세요.

3. **월드 정보는 동적입니다.** Lumiverse는 활성 월드북 항목의 매크로를 평가하므로 항목 안에서도 `{{char}}`, 변수, 조건 논리가 해석됩니다.

4. **모의 실행으로 시험하세요.** 모든 매크로가 해석되어 완성된 프롬프트를 보여 줍니다. 프리셋을 옮길 때 자주 사용하세요.

5. **선택한 조건 분기만 실행됩니다.** `{{if}}`나 `{{switch}}`에서 선택되지 않은 분기 안의 부수 효과 매크로는 실행되지 않습니다.

6. **중첩 확장은 계속 작동합니다.** 매크로 이름을 동적으로 구성할 수 있으며(`{{getvar::note_{{user}}}}`), 대부분 같은 평가 안에서 그 자리에서 해소합니다. 예외 상황에는 한 번의 재시도 회차가 있습니다.
