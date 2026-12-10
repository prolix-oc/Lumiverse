---
title: 매크로 참고 문서
---

# 매크로 참고 문서

매크로는 `{{macro_name}}` 형식의 템플릿 변수로, 프리셋을 프롬프트로 조립할 때 동적 내용으로 바뀝니다. 이 문서는 Lumiverse에서 사용할 수 있는 내장 매크로 전체를 설명합니다.

---

## 매크로 사용법

프리셋 블록, 채팅용 프롬프트 필드 등 매크로 평가를 거치는 프롬프트 내용 어디에나 매크로를 넣으세요.

```
You are {{char}}, a character described as: {{description}}
You are speaking with {{user}}.
{{persona}}
```

프롬프트 조립 시 각 매크로는 현재 값으로 치환됩니다.

### 인수

일부 매크로는 `::`(이중 콜론) **또는 공백**으로 구분한 인수를 받습니다.

```
{{random::1::100}}          — random number between 1 and 100
{{pick::cat::dog::bird}}    — randomly selects one item
{{roll::2d6}}               — rolls two six-sided dice
```

**공백으로 구분한 인수**도 지원하며 각 단어가 별도 인수가 됩니다.

```
{{upper hello}}             — same as {{upper::hello}}
{{setvar key value}}        — same as {{setvar::key::value}}
{{abs -5}}                  — same as {{abs::-5}}
```

!!! tip "`::`와 공백의 사용 시점"
    간단한 한 단어 인수에는 **공백**을 쓰세요: `{{upper hello}}`, `{{floor 3.7}}`.
    인수에 공백이 포함되면 **`::`**를 쓰세요: `{{replace::hello world::goodbye world::text}}`.
    둘을 섞어도 됩니다: `{{setvar key::long value with spaces}}`.

### 변수 축약 표기

`.`(로컬), `$`(전역), `@`(채팅에 영구 저장) 접두사로 변수에 직접 접근하세요.

```
{{.myVar}}                  — same as {{getvar::myVar}}
{{$theme}}                  — same as {{getgvar::theme}}
{{@hp}}                     — same as {{getchatvar::hp}}
{{.score = 100}}            — same as {{setvar::score::100}}
{{@hp = 100}}               — same as {{setchatvar::hp::100}}
{{.hp -= 25}}               — subtract 25 from hp
{{.counter++}}              — increment by 1
{{@turn++}}                 — increment a persisted counter
{{.counter--}}              — decrement by 1
```

변수 축약 표기는 조건 안에서도 작동합니다.

```
{{if .myVar}}has a value{{/if}}
{{if .score == 100}}perfect!{{/if}}
{{if !.gameOver}}still playing{{/if}}
{{if $theme == dark}}dark mode{{/if}}
{{if @hp > 0}}still alive{{/if}}
```

### 범위 매크로

일부 매크로는 여는 태그와 닫는 태그 사이의 내용을 감쌉니다.

```
{{if::{{isGroupChat}}}}
This is a group conversation with {{group}}.
{{else}}
This is a private conversation.
{{/if}}
```

### 접두사와 범위 태그

Lumiverse는 SillyTavern 형식의 매크로 접두사를 해석합니다. 현재 사용자와 관련된 접두사는 다음과 같습니다.

| 접두사 | 문법 | 효과 |
|--------|--------|--------|
| `!` | `{{!macro}}` | 즉시 실행/호환성 접두사가 있는 매크로로 해석 |
| `?` | `{{?macro}}` | 지연 실행/호환성 접두사가 있는 매크로로 해석 |
| `~` | `{{~macro}}` | 재평가 방식의 호환성을 위해 해석 |
| `>` | `{{>macro}}` | 필터 방식의 호환성을 위해 해석 |
| `#` | `{{#trim}}...{{/trim}}` | 지원하는 매크로의 공백을 보존(`trim`, 목록 반복 `foreach`, `map`, `filter`, `some`, `every`) |

범위 매크로를 닫을 때는 `/`를 사용합니다. 예: `{{/if}}`, `{{/trim}}`, `{{/numbered}}`.

---

### <a id="unknown-macros-and-imported-templates"></a>알 수 없는 매크로와 가져온 템플릿

등록되지 않은 비범위 매크로에 닫는 `}}`가 있으면 원래 표기를 유지합니다. 예를 들어 `{{plugin.memory}}`, `{{unknown:single}}`, `{{ unknown }}`는 작성한 그대로 남습니다. 내장 매크로의 인수 문법으로 변환되지 않습니다.

알 수 없는 매크로 안의 인수도 그대로 남습니다. `{{unknown::{{user}}}}`는 바뀌지 않습니다. 중첩된 주석, 조건 분기, 변수 대입은 평가하거나 제거하지 않습니다. 특히 알 수 없는 매크로 안의 주석은 문자 그대로 모델에 전달될 수 있으므로 버려야 하는 주석은 매크로 밖에 두세요. 바깥에 있는 등록된 매크로는 평소처럼 해석됩니다.

이는 알 수 없는 매크로 표기를 정규화하면서 중첩 주석이나 범위 블록을 누락할 수 있었던 이전 동작을 수정한 것입니다. `{{eq::{{ unknown }}::{{unknown}}}}` 같은 비교는 이제 두 표기가 달라 빈 결과를 반환합니다. `{{foo} tail {{user}}` 같은 잘못된 식은 하나의 닫힌 알 수 없는 매크로로 해석되어 `{{user}}`를 포함한 전체가 그대로 남습니다.

두 복구 경로에서는 여전히 해석된 식을 다시 구성합니다. 끝나지 않은 매크로에는 닫는 중괄호를 추가하고, 백슬래시로 이스케이프한 중괄호가 있는 식에서는 이스케이프를 소비합니다. 이 과정에서 표기가 정규화되거나 중첩 범위 블록이 빠질 수 있습니다. 알 수 없는 범위 래퍼는 기존처럼 본문을 평가한 뒤 래퍼를 제거합니다. 임의의 템플릿 내용을 의도적으로 보존하려면 `{{#escape}}...{{/escape}}`를 사용하세요.

---

## <a id="core-macros"></a>핵심 매크로

텍스트 조작과 흐름 제어를 위한 유틸리티 매크로입니다.

| 매크로 | 별칭 | 설명 |
|-------|---------|-------------|
| `{{space}}` | — | 공백 문자 삽입 |
| `{{newline}}` | `{{nl}}`, `{{n}}` | 줄바꿈 삽입 |
| `{{noop}}` | — | 아무 작업도 하지 않으며 빈 값으로 해석 |
| `{{trim}}...{{/trim}}` | — | 감싼 내용의 앞뒤 공백 제거 |
| `{{comment::...}}` | `{{note::...}}` | 주석 — 내용을 버리고 출력하지 않음 |
| `{{// comment text}}` | — | 인라인 주석 축약 표기 |
| `{{#escape}}...{{/escape}}` | — | 감싼 텍스트를 그대로 출력하며 내부 매크로는 평가하지 않음 |
| `{{input}}` | — | 마지막 사용자 메시지의 원문 |
| `{{reverse::text}}` | — | 주어진 텍스트를 역순으로 변환 |
| `{{outlet::name}}` | — | 활성 월드 정보 항목의 삽입 지점이 내보낸 내용 해석 |
| `{{persona_outlet::name}}` | `{{personaOutlet::name}}` | 해당 삽입 지점에 지정된 활성 페르소나 추가 기능이 내보낸 내용 해석 |
| `{{banned}}` | — | 금지 토큰 목록 자리 표시자 |

### 조건 논리

```
{{if::condition}}
  Content when true
{{else}}
  Content when false
{{/if}}
```

조건에는 어떤 값이든 쓸 수 있습니다. 비어 있거나 `"0"`, `"false"`, `"null"`, `"undefined"`, `"no"`, `"off"`가 아니면 참으로 판단합니다(명시된 거짓 값은 대소문자 구분 없음).

선택된 분기만 해석합니다. 선택되지 않은 분기의 부수 효과 매크로는 실행되지 않습니다.

**부정** — 앞에 `!`를 붙여 반전합니다.

```
{{if::!0}}yes{{/if}}                — "yes" (0 is falsy, negated → truthy)
{{if::!{{hasvar::key}}}}missing{{/if}}
```

**비교** — 조건 안에서 `==`, `!=`, `>`, `<`, `>=`, `<=`를 사용합니다.

```
{{if::{{messageCount}} > 10}}long chat{{/if}}
{{if::{{.score}} == 100}}perfect!{{/if}}
```

**Else-if 연결** — `{{elseif}}`나 `{{elif}}`를 사용하면 `if` 블록을 깊게 중첩하지 않아도 됩니다.

```
{{if::{{groupCardMode}} == solo}}
Solo chat rules.
{{elseif::{{groupCardMode}} == swap}}
Focused group-member rules.
{{elseif::{{groupCardMode}} == merge_ignore_muted}}
Merged non-muted group rules.
{{else}}
Merged group rules.
{{/if}}
```

**Unless** — 블록 수준에서 조건을 반전합니다.

```
{{unless::{{isGroupChat}}}}
Only include this in solo chats.
{{else}}
Only include this in group chats.
{{/unless}}
```

**변수 축약 표기** — `.var`, `$var`, `@var`는 조건에서 자동 해석됩니다.

```
{{if .myVar}}has a value{{/if}}
{{if .x > .y}}x is bigger{{/if}}
{{if !.gameOver}}still playing{{/if}}
{{if @hp > 0}}still alive{{/if}}
```

!!! note "해석 한도"
    매크로 해석은 얕은 중첩 깊이 제한이 아니라 작업 예산으로 보호됩니다. 유한한 매크로 연결은 1000단계보다 깊어도 해석할 수 있지만 끝없는 재귀나 폭발적인 확장은 진단과 함께 중단됩니다. `{{repeat}}`, `{{range}}`, 반복 매크로 같은 개별 생성기는 프롬프트 조립을 제한된 범위로 유지하도록 여전히 항목 수를 1000개로 제한합니다.

---

## 반복

### `{{foreach}}`

목록의 각 항목마다 내용 블록을 한 번 반복합니다. JavaScript의 `forEach`에 대응하는 매크로입니다. 목록은 하나의 문자열이며 구분자(기본값 `,`)로 나눕니다. 각 항목의 앞뒤 공백을 제거하고 빈 항목은 버립니다. `{{#foreach}}`를 쓰면 공백과 빈 항목까지 분리된 그대로 유지합니다.

```
{{foreach::apple, banana, cherry}}
- {{.item}}
{{/foreach}}
```

결과:

```
- apple
- banana
- cherry
```

**사용자 지정 반복 변수** — 두 번째 인수로 반복 변수 이름을 바꿉니다(기본값 `item`).

```
{{foreach::Alice,Bob::name}}{{.name}} is here. {{/foreach}}
```

**사용자 지정 구분자** — 세 번째 인수로 분리 문자를 바꿉니다. 빈 구분자(`::`)를 전달하면 전체 문자열을 하나의 항목으로 취급합니다.

```
{{foreach::a|b|c::item::|}}{{.item}} {{/foreach}}    — splits on "|"
```

본문에서는 다음 반복 변수를 사용할 수 있습니다(`item`을 지정한 변수 이름으로 바꾸세요).

| 변수 | 값 |
|----------|-------|
| `{{.item}}` | 현재 항목 |
| `{{.item_index}}` | 0부터 시작하는 위치(`0`, `1`, `2`, …) |
| `{{.item_number}}` | 1부터 시작하는 위치(`1`, `2`, `3`, …) |
| `{{.item_count}}` | 전체 항목 수 |
| `{{.item_first}}` | 첫 항목이면 `"true"`, 아니면 빈 값 |
| `{{.item_last}}` | 마지막 항목이면 `"true"`, 아니면 빈 값 |

**번호 목록:**

```
{{foreach::Sword,Shield,Potion::loot}}{{.loot_number}}. {{.loot}}{{newline}}{{/foreach}}
```

**쉼표로 연결한 목록** — `{{.x_last}}`로 마지막 구분자를 생략합니다.

```
{{foreach::a,b,c::x}}{{.x}}{{if::!{{.x_last}}}}, {{/if}}{{/foreach}}    — "a, b, c"
```

`{{foreach}}`는 `{{players}}`나 `{{group}}`처럼 구분자가 있는 목록을 반환하는 매크로와 자연스럽게 함께 쓸 수 있습니다.

```
{{foreach::{{players}}}}- {{.item}}{{newline}}{{/foreach}}
```

!!! note "알아 둘 점"
    - 반복 변수의 범위는 반복문 내부입니다. 반복이 끝나면 이전 값이 있었다면 복원되므로 다른 곳에서 쓰는 같은 이름의 변수를 덮어쓰지 않습니다.
    - 반복문을 중첩할 수 있습니다. 안쪽 반복에는 다른 변수 이름을 쓰세요.
    - 반복은 최대 1000개 항목으로 제한됩니다.

### `{{range}}`

쉼표로 구분한 숫자 수열을 생성합니다. 횟수를 정한 반복에 적합합니다.

```
{{range::5}}              — "1, 2, 3, 4, 5"   (1..n inclusive)
{{range::3::6}}           — "3, 4, 5, 6"      (start..end inclusive)
{{range::1::10::2}}       — "1, 3, 5, 7, 9"   (with a step)
{{range::5::1}}           — "5, 4, 3, 2, 1"   (counts down)
```

`{{foreach}}`에 넣으면 인덱스를 사용한 반복을 할 수 있습니다.

```
{{foreach::{{range::1::{{playerCount}}}}::n}}Round {{.n}}…{{newline}}{{/foreach}}
```

### `{{filter}}`

본문의 `{{if}}` 형식 조건이 참인 항목만 남겨 쉼표 구분 목록으로 반환합니다. 본문에서는 `{{foreach}}`와 같은 반복 변수(`{{.item}}`, `{{.item_index}}` 등)를 사용합니다.

```
{{filter::1,2,3,4::n}}{{gt::{{.n}}::2}}{{/filter}}                  — "3, 4"
{{filter::{{players}}::p}}{{ne::{{.p}}::{{hostName}}}}{{/filter}}    — everyone but the host
```

### `{{map}}` / `{{collect}}`

목록의 각 항목을 변환하고 결과를 구분자로 연결한 목록으로 반환합니다. `{{foreach}}`와 같은 반복 바인딩 및 변수 격리 방식을 사용합니다.

```
{{map::a,b,c::x}}{{upper::{{.x}}}}{{/map}}          — "A, B, C"
```

인수:

| 위치 | 의미 | 기본값 |
|----------|---------|---------|
| 1 | 입력 목록 | 필수 |
| 2 | 반복 변수 이름 | `item` |
| 3 | 입력 구분자 | `,` |
| 4 | 출력 구분자 | `, ` |

```
{{map::Alice|Bob|Cara::name::|:: / }}{{.name_number}}={{.name}}{{/map}}
```

결과:

```
1=Alice / 2=Bob / 3=Cara
```

### `{{some}}` / `{{every}}`

항목 중 **하나라도**(`{{some}}`) 또는 **모두**(`{{every}}`) 조건을 만족하는지 검사합니다. 둘 다 `"true"` / `""`를 반환하며 조건으로 사용할 수 있고 결과가 결정되면 평가를 중단합니다. `{{every}}`는 빈 목록에 대해 공허하게 참인 `"true"`를 반환합니다.

```
{{if::{{some::{{players}}::p}}{{eq::{{.p}}::Bob}}{{/some}}}}Bob is here.{{/if}}
{{if::{{every::{{range::1::5}}::n}}{{gt::{{.n}}::0}}{{/every}}}}all positive{{/if}}
```

### `{{foreachMessage}}`

채팅 기록을 순회하며 메시지마다 본문을 한 번 해석합니다. 사용자 지정 대화록, 특정 화자의 대사 추출, 최근 턴 검토에 사용할 수 있습니다.

```
{{foreachMessage}}{{.msg_name}}: {{.msg}}{{newline}}{{/foreachMessage}}
{{foreachMessage::5}}…{{/foreachMessage}}            — only the last 5 messages
{{foreachMessage::5::m}}…{{.m}}…{{/foreachMessage}}  — last 5, body variable "m"
```

첫 인수가 **숫자**이면 최근 N개 메시지를 오래된 순서부터 순회합니다. **숫자가 아니면** 반복 변수 이름입니다(기본값 `msg`). 본문 바인딩은 다음과 같습니다(`msg`를 바꾸세요).

| 변수 | 값 |
|----------|-------|
| `{{.msg}}` | 메시지 내용 |
| `{{.msg_name}}` | 작성자 이름 |
| `{{.msg_is_user}}` | 사용자 메시지이면 `"true"`, 아니면 빈 값 |
| `{{.msg_index}}` / `{{.msg_number}}` / `{{.msg_count}}` | 위치와 전체 개수 |
| `{{.msg_first}}` / `{{.msg_last}}` | 처음/마지막 표시(`"true"` / `""`) |

```
{{foreachMessage::10::m}}{{if::{{.m_is_user}}}}> {{.m}}{{newline}}{{/if}}{{/foreachMessage}}    — the user's recent lines
```

### `{{foreachVar}}` / `{{foreachChatVar}}` / `{{foreachGlobalVar}}`

범위 안에서 이름이 특정 접두사로 시작하는 변수를 순회합니다. 키를 미리 모를 때 **동적 상태 표**를 표시할 수 있습니다. `{{foreachVar}}`는 로컬(`.`) 변수, `{{foreachChatVar}}`는 채팅 영구 저장(`@`) 변수, `{{foreachGlobalVar}}`는 전역(`$`) 변수를 읽습니다. 키의 알파벳 순서로 방문합니다.

```
{{@hp_Alice = 100}}{{@hp_Bob = 80}}
{{foreachChatVar::hp_::p}}{{.p}}: {{.p_value}} HP{{newline}}{{/foreachChatVar}}
```

결과:

```
Alice: 100 HP
Bob: 80 HP
```

본문 바인딩(`item`을 바꾸세요): `{{.item}}`은 접두사 **뒤의** 이름, `{{.item_key}}`는 전체 변수 이름, `{{.item_value}}`는 값입니다. 일반적인 `{{.item_index}}` / `{{.item_number}}` / `{{.item_count}}` / `{{.item_first}}` / `{{.item_last}}`도 있습니다.

---

## <a id="lists"></a>목록

쉼표로 구분한 목록을 조회하고 변환합니다. 반복 매크로 및 목록을 반환하는 매크로(`{{players}}`, `{{group}}`, `{{range}}`)와 조합할 수 있습니다. 입력을 쉼표로 나누고 각 항목의 앞뒤 공백과 빈 항목을 제거합니다. 목록 반환 매크로는 정리된 `, ` 구분 목록을 출력하므로 서로 결과를 다시 입력할 수 있습니다.

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{count::list}}` | `{{listLength}}` | 항목 수 |
| `{{includes::list::item}}` | `{{contains}}`, `{{inList}}` | `"true"` / `""` — 항목 전체의 포함 여부(조건 사용 가능) |
| `{{nth::list::i}}` | `{{at}}` | 인덱스 `i`의 항목(0부터 시작, 음수는 끝에서 셈) |
| `{{first::list}}` | — | 첫 항목 |
| `{{last::list}}` | — | 마지막 항목 |
| `{{slice::list::start::end}}` | — | 부분 목록(`end`는 제외되며 생략 가능, 음수 허용). `{{slice::list::-3}}` → 마지막 3개 |
| `{{take::list::n}}` | — | 처음 `n`개 항목(음수 `n` → 마지막 `|n|`개) |
| `{{sort::list::dir}}` | — | 정렬 결과. 모든 항목이 숫자면 숫자순, 아니면 알파벳순. `dir` = `asc`(기본값) 또는 `desc` |
| `{{unique::list}}` | `{{dedupe}}`, `{{distinct}}` | 중복 제거(첫 등장 유지) |
| `{{reverseList::list}}` | — | 역순 항목 |
| `{{shuffle::list}}` | — | 무작위 순서 항목 |

**예시:**

```
{{count::{{players}}}}                        — how many players
{{if::{{includes::{{group}}::Bob}}}}…{{/if}}   — gate on membership
{{first::{{sort::10,2,30}}}}                   — "2" (numeric sort → smallest)
{{slice::{{players}}::-2}}                      — the last two players
{{unique::{{sort::b,a,b,c}}}}                   — "a, b, c"
```

!!! note "구분자"
    목록 매크로는 목록 생성 매크로가 출력하는 **쉼표 구분** 목록을 처리합니다. 다른 구분자의 데이터를 사용하려면 `{{foreach}}`의 구분자 인수로 해석하거나 먼저 `{{replace}}`로 정규화하세요.

### 숫자 집계

숫자 목록을 단일 값으로 집계합니다(숫자가 아닌 항목은 무시).

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{sum::list}}` | — | 합계(빈 목록이면 `0`) |
| `{{avg::list}}` | `{{mean}}`, `{{average}}` | 평균(숫자가 없으면 빈 값) |
| `{{listMax::list}}` | `{{list_max}}` | 가장 큰 숫자 |
| `{{listMin::list}}` | `{{list_min}}` | 가장 작은 숫자 |

```
{{sum::{{range::1::10}}}}                                            — "55"
{{avg::{{foreachChatVar::hp_::p}}{{.p_value}},{{/foreachChatVar}}}}   — average party HP
```

---

## <a id="identity-names"></a>정체성과 이름

캐릭터와 사용자 정체성을 위한 매크로입니다.

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{user}}` | — | 페르소나 이름(페르소나가 없으면 사용자 이름) |
| `{{char}}` | `{{charName}}` | 현재 캐릭터 이름 |
| `{{group}}` | — | 모든 그룹 구성원 이름의 쉼표 구분 목록 |
| `{{groupNotMuted}}` | `{{group_not_muted}}` | 음소거되지 않은 그룹 구성원 이름 |
| `{{notChar}}` | `{{not_char}}` | 캐릭터가 아닌 상대(보통 사용자) |
| `{{charGroupFocused}}` | `{{charFocused}}`, `{{char_group_focused}}` | 그룹 채팅에서 지정한 캐릭터 |
| `{{charGroupFocusedDescription}}` | `{{charFocusedDescription}}`, `{{char_group_focused_description}}` | 포커스된 그룹 캐릭터의 설명 |
| `{{charGroupFocusedPersonality}}` | `{{charFocusedPersonality}}`, `{{char_group_focused_personality}}` | 포커스된 그룹 캐릭터의 성격 |
| `{{isGroupChat}}` | `{{is_group_chat}}` | `"yes"` 또는 `"no"` — 조건 사용 가능 |
| `{{isNarrator}}` | `{{is_narrator}}` | `"yes"` 또는 `"no"` — 활성 페르소나가 자기 투영이 아닌 서술자인지 여부 |
| `{{groupOthers}}` | `{{group_others}}` | 포커스된 캐릭터를 제외한 그룹 구성원 |
| `{{groupMemberCount}}` | `{{group_member_count}}` | 그룹 내 캐릭터 수 |
| `{{groupLastSpeaker}}` | `{{group_last_speaker}}` | 마지막으로 말한 캐릭터 |
| `{{groupCardMode}}` | `{{group_card_mode}}` | 카드 구성 모드: `"solo"`, `"swap"`, `"merge"`, `"merge_ignore_muted"` |

---

## 멀티플레이어

현재 멀티플레이어 방의 상태입니다. 방 밖에서는 모든 매크로가 안전한 “멀티플레이어 아님” 값을 반환하므로(`{{isMultiplayer}}` → `"no"`, 개수 → `0`, 이름 → 빈 값) 프리셋에서 조건 없이 참조할 수 있습니다. 이름은 메시지에 표시되는 것과 같습니다. 플레이어가 페르소나 이름을 설정했으면 그 이름, 아니면 표시 이름입니다.

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{isMultiplayer}}` | `{{is_multiplayer}}`, `{{is_multiplayer_room}}` | `"yes"` 또는 `"no"` — 조건 사용 가능 |
| `{{playerCount}}` | `{{player_count}}`, `{{players_count}}` | 활성 플레이어 수(호스트 + 참가자) |
| `{{players}}` | `{{player_names}}` | 모든 활성 플레이어의 쉼표 구분 이름(호스트 먼저) |
| `{{hostName}}` | `{{host_name}}` | 방 호스트의 표시 이름 |
| `{{currentPlayer}}` | `{{current_player}}`, `{{current_turn}}` | 현재 차례인 플레이어 이름(순환식 방, 자유 형식에서는 빈 값) |

**방 전용 내용에 조건을 걸면** 개인 채팅에서 비용이 들지 않습니다.

```
{{if::{{isMultiplayer}}}}
This is a group session with {{playerCount}} players: {{players}}.
It is currently {{currentPlayer}}'s turn.
{{/if}}
```

`{{foreach}}`로 **참가자 명단을 열거**하세요.

```
{{if::{{isMultiplayer}}}}
Players in the room:
{{foreach::{{players}}::player}}{{.player_number}}. {{.player}}{{newline}}{{/foreach}}
{{/if}}
```

---

## <a id="character-data"></a>캐릭터 데이터

캐릭터 카드 필드에서 값을 가져오는 매크로입니다. [대체 필드](../characters/alternate-fields.md) 선택을 반영합니다.

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{description}}` | `{{charDescription}}` | 캐릭터 설명 |
| `{{personality}}` | `{{charPersonality}}` | 캐릭터 성격 |
| `{{scenario}}` | `{{charScenario}}` | 캐릭터 시나리오 |
| `{{persona}}` | `{{userPersona}}` | 페르소나 설명(페르소나 삽입 지점이 없는 활성 추가 기능 포함) |
| `{{sub}}` | `{{subjectivePronoun}}`, `{{personaSubjectivePronoun}}` | 페르소나의 주격 대명사 |
| `{{obj}}` | `{{objectivePronoun}}`, `{{personaObjectivePronoun}}` | 페르소나의 목적격 대명사 |
| `{{poss}}` | `{{possessivePronoun}}`, `{{personaPossessivePronoun}}` | 페르소나의 소유격 한정사(예: `their`) |
| `{{ref}}` | `{{reflexivePronoun}}`, `{{personaReflexivePronoun}}` | 페르소나의 재귀대명사 |
| `{{poss_p}}` | `{{possessivePronounStandalone}}`, `{{personaPossessivePronounStandalone}}` | 페르소나의 독립 소유대명사 |
| `{{mesExamples}}` | `{{mes_examples}}`, `{{exampleMessages}}` | 캐릭터의 대화 예시 |
| `{{mesExamplesRaw}}` | — | 처리되지 않은 원본 대화 예시 |
| `{{system}}` | `{{charPrompt}}`, `{{charSystem}}` | 캐릭터 시스템 프롬프트 |
| `{{charPostHistoryInstructions}}` | `{{charInstruction}}`, `{{jailbreak}}`, `{{charJailbreak}}` | 기록 뒤 지침 |
| `{{charDepthPrompt}}` | `{{depth_prompt}}` | 캐릭터 깊이 프롬프트(확장 데이터에서 가져옴) |
| `{{charCreatorNotes}}` | `{{creatorNotes}}` | 제작자 메모(정보 제공용) |
| `{{charVersion}}` | — | 캐릭터 카드 버전 |
| `{{charCreator}}` | — | 캐릭터 제작자 이름 |
| `{{firstMessage}}` | `{{firstMes}}`, `{{first_message}}` | 캐릭터의 첫 메시지/인사말 |
| `{{original}}` | — | 캐릭터 설명(원본 카드 텍스트) |

### <a id="character-tags"></a>캐릭터 태그

현재 캐릭터 카드의 태그를 읽는 매크로입니다. 태그는 `Fantasy`, `Warrior`, `OC`, `Female` 같은 분류 라벨입니다.

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{charTags}}` | `{{characterTags}}`, `{{char_tags}}`, `{{tags}}` | 캐릭터의 모든 태그를 쉼표로 구분한 목록 |
| `{{tag::index}}` | `{{tagAt}}`, `{{tag_at}}`, `{{charTagAt}}`, `{{nthTag}}` | 0부터 시작하는 인덱스의 태그 하나(음수는 끝에서 셈); 범위 밖이면 빈 값 |
| `{{tagCount}}` | `{{tag_count}}`, `{{tags_count}}`, `{{numTags}}`, `{{charTagCount}}` | 태그 수 |
| `{{randomTag}}` | `{{random_tag}}`, `{{randomCharTag}}` | 무작위 태그 하나(태그가 없으면 빈 값) |
| `{{hasTag::name}}` | `{{charTag}}`, `{{char_tag}}`, `{{has_tag}}`, `{{tagged}}` | 태그가 있으면 `"true"`(대소문자 구분 없음), 아니면 빈 값 — 조건 사용 가능 |

```
{{charTags}}                         — "Fantasy, Warrior, Male"
{{tagCount}}                         — "3"
{{tag::0}}                           — "Fantasy" (first tag)
{{tag::-1}}                          — "Male" (last tag)
{{hasTag::warrior}}                  — "true" (case-insensitive)
{{randomTag}}                        — one of the tags at random

{{if::{{hasTag::villain}}}}The character is a villain.{{/if}}
{{foreach::{{charTags}}::t}}- {{.t}}{{newline}}{{/foreach}}
{{count::{{charTags}}}}              — same as {{tagCount}}
{{includes::{{charTags}}::Warrior}}  — "true"
```

!!! tip "목록과 조합하기"
    `{{charTags}}`는 [목록](#lists) 매크로와 같은 정리된 쉼표 구분 목록을 반환하므로 `{{count}}`, `{{first}}`, `{{includes}}`, `{{foreach}}`, `{{slice}}` 등 목록/반복 매크로에 바로 넣을 수 있습니다. 태그별 내용에 조건을 걸려면 `{{hasTag}}`를 사용하세요. 다른 목록 매크로처럼 쉼표로 나누므로 태그 이름 자체에 쉼표가 있으면 두 항목으로 취급됩니다.

---

## <a id="chat-conversation"></a>채팅과 대화

현재 채팅 상태를 위한 매크로입니다.

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{lastMessage}}` | `{{last_message}}` | 가장 최근 메시지 내용 |
| `{{lastMessageId}}` | `{{last_message_id}}` | 마지막 메시지 인덱스 |
| `{{lastUserMessage}}` | `{{last_user_message}}` | 마지막 사용자 메시지 내용 |
| `{{userInput}}` | `{{user_input}}` | 생성 시작 시 캡처한 입력 표시줄의 정확한 초안; 입력 표시줄에서 시작하지 않은 생성에서는 빈 값 |
| `{{lastCharMessage}}` | `{{last_char_message}}`, `{{lastBotMessage}}` | 마지막 캐릭터 메시지 내용 |
| `{{lastMessageName}}` | — | 마지막 메시지를 보낸 사람의 이름 |
| `{{lastPreset}}` | — | 선택된 어시스턴트 스와이프에서 확인 가능한 가장 최근 프리셋 이름 |
| `{{lastPresets::5}}` | — | 최근 프리셋 이름 최대 5개, 최신순, 줄바꿈 구분 |
| `{{messageCount}}` | `{{message_count}}`, `{{messagecount}}` | 채팅의 전체 메시지 수 |
| `{{chatId}}` | `{{chat_id}}` | 현재 채팅의 고유 ID |
| `{{firstIncludedMessageId}}` | — | 프롬프트에 포함된 첫 메시지 인덱스 |
| `{{firstDisplayedMessageId}}` | — | 화면에 표시된 첫 메시지 인덱스 |
| `{{lastSwipeId}}` | — | 마지막 메시지의 마지막 스와이프 인덱스 |
| `{{currentSwipeId}}` | — | 활성 스와이프 인덱스 |
| `{{rejectedSwipe}}` | `{{rejectedGeneration}}`, `{{regeneratedMessage}}` | 새 스와이프를 준비하기 전 재생성/스와이프 대상의 내용; 그 외에는 빈 값 |

### 프리셋 기록

`{{lastPreset}}`는 기록된 프리셋이 이후 삭제되었어도 이름을 반환합니다. `{{lastPresets::5::, }}`는 사용자 지정 구분자로 최근 이름을 연결합니다. 개수 기본값은 1이며 0~100의 정수를 받고 최대 100으로 제한합니다. 음수, 소수, 숫자가 아닌 값은 진단과 함께 빈 값을 반환합니다. 결과가 65,536자를 넘는 경우에도 진단과 함께 빈 값을 반환합니다.

기록은 대화 순서와 **각 어시스턴트 메시지에서 현재 선택된 스와이프**를 따릅니다. 반복된 프리셋은 반복된 채로 유지됩니다. 사용자/시스템 메시지, 인사말, 숨긴 메시지, 합성 삽입 내용, 비어 있는 생성 대기 응답은 건너뜁니다. 출처 정보가 있는 응답을 최대 100개 검사합니다. 메타데이터가 없거나 이름을 복구할 수 없으면 요청한 개수보다 적을 수 있습니다. 사용 가능한 기록이 없으면 빈 문자열을 반환합니다.

재생성 중에는 교체되는 응답이 새 스와이프 준비 전 선택 상태를 제공합니다. 이어쓰기 중에는 기존 응답의 이전 출처 정보를 사용합니다. 한 번의 생성에 속한 모든 블록은 기록 잘라내기나 기억 대체 전에 캡처한 동일한 스냅샷을 공유합니다. 편집 후 전송은 이후 메시지를 제외합니다. 한 스와이프를 다른 프리셋으로 이어 쓰면 출처 정보가 바뀌며 이전의 각 구간까지 복원하지는 않습니다.

기록된 이름은 당시의 표기를 유지합니다. ID만 기록된 경우 사용자가 소유한 프리셋의 현재 이름을 사용합니다. 이름이 기록되지 않은 삭제된 프리셋은 건너뜁니다. 매크로 문법이 들어 있는 이름은 문자 그대로 반환합니다. 미리보기/표시 해석에서는 해당 요청이 시작할 때 채팅에서 선택된 기록을 사용합니다.

가능하면 변경되는 프리셋 기록 컨텍스트를 프롬프트 뒤쪽의 작은 블록에 배치하세요. 앞쪽에 쓰면 제공자의 프롬프트 접두사 캐시 재사용이 줄어들 수 있습니다. Lumiverse는 기록 의존성을 영구 저장 변수와 별도로 추적하여 일반 매크로와 표시 캐시를 계속 재사용할 수 있게 합니다.

---

## 시간과 날짜

현재 시간 정보를 위한 매크로입니다.

| 매크로 | 별칭 | 반환값 | 인수 |
|-------|---------|---------|------|
| `{{time}}` | — | 현재 시간(`HH:MM`) | 선택 사항: UTC 오프셋(예: `{{time::UTC+2}}`) |
| `{{date}}` | — | 현재 날짜(`Month Day, Year`) | — |
| `{{weekday}}` | — | 요일 | — |
| `{{isotime}}` | — | ISO 8601 날짜와 시간 | — |
| `{{isodate}}` | — | ISO 날짜(`YYYY-MM-DD`) | — |
| `{{datetimeformat::...}}` | — | 사용자 지정 서식의 날짜/시간 | `key=value` 형식의 Intl.DateTimeFormat 옵션 |
| `{{idleDuration}}` | `{{idle_duration}}` | 마지막 어시스턴트 메시지 이후 시간을 읽기 쉬운 형태로 표시 | — |
| `{{timeDiff::date1::date2}}` | `{{time_diff}}` | 두 날짜의 차이를 읽기 쉬운 형태로 표시 | ISO 날짜 문자열 두 개(두 번째 기본값은 현재) |

**예시:**

```
It is currently {{time}} on {{weekday}}, {{date}}.
The user has been idle for {{idleDuration}}.
```

---

## <a id="random-entropy"></a>무작위성과 엔트로피

무작위 선택과 주사위 굴리기를 위한 매크로입니다.

| 매크로 | 반환값 | 인수 |
|-------|---------|------|
| `{{random::min::max}}` | min~max 사이의 무작위 정수 또는 무작위 항목 하나 | `::`로 구분한 두 숫자 또는 `::`나 쉼표로 구분한 선택지 |
| `{{pick::item1::item2::...}}` | 무작위 항목 하나 | `::`나 쉼표로 구분한 선택지 |
| `{{roll::NdS}}` | 주사위 결과 합계 | 주사위 표기(예: `2d6`, `1d20`, `3d8`) |

**예시:**

```
{{char}} rolls a {{roll::1d20}} on their perception check.
The weather today is {{pick::sunny::cloudy::rainy::stormy}}.
A random choice: {{random::thing1, thing2, thing3}}
A comma-separated pick: {{pick::sunny, cloudy, rainy, stormy}}
A random number: {{random::1::100}}
```

`random`과 `pick` 모두 SillyTavern 형식의 쉼표 구분 선택지를 받습니다. 각 항목 주변의 공백은 제거됩니다. 항목 안에 쉼표 자체를 넣으려면 `\,`를 쓰세요. 예: `{{random::hello\, world, goodbye}}`. 빈 항목도 선택지가 될 수 있습니다.

여러 인수를 `::`로 구분하면 각 인수 안의 쉼표는 그대로 유지됩니다: `{{pick::hello, world::goodbye, world}}`. 숫자 범위도 `::`를 사용합니다. `{{random::1::100}}`은 1~100 사이에서 고르고, `{{random::1, 100}}`은 1 또는 100을 고릅니다. 선택지는 텍스트이므로 객체 텍스트 안의 쉼표도 이스케이프하거나 `::`로 구분한 인수 안에 두어야 합니다.

---

## <a id="string-manipulation"></a>문자열 조작

텍스트를 변환하고 길이를 측정하며 일부를 추출합니다.

| 매크로 | 별칭 | 반환값 | 인수 |
|-------|---------|---------|------|
| `{{len::text}}` | `{{length}}` | 글자 수 | 텍스트(또는 범위 형식: `{{len}}text{{/len}}`) |
| `{{upper::text}}` | `{{uppercase}}`, `{{toUpper}}` | 대문자로 바꾼 텍스트 | 텍스트(또는 범위 형식) |
| `{{lower::text}}` | `{{lowercase}}`, `{{toLower}}` | 소문자로 바꾼 텍스트 | 텍스트(또는 범위 형식) |
| `{{capitalize::text}}` | `{{titlecase}}` | 첫 글자를 대문자로 변환 | 텍스트(또는 범위 형식) |
| `{{replace::find::with::text}}` | — | 치환한 텍스트 | 찾을 내용, 대체 내용, 원문(또는 범위 본문) |
| `{{substr::text::start::end}}` | `{{substring}}` | 부분 문자열 | 원문, 시작 인덱스, 선택적 끝 인덱스 |
| `{{split::text::delimiter::index}}` | — | 분리된 목록의 N번째 항목 | 원문, 구분자, 0부터 시작하는 인덱스(음수는 끝에서 셈) |
| `{{join::sep::a::b::...}}` | — | 연결한 문자열 | 구분자, 이어서 항목들 |
| `{{repeat::N::text}}` | — | 반복한 텍스트 | 횟수(최대 1000), 텍스트(또는 범위 형식) |
| `{{wrap::prefix::suffix::text}}` | — | 감싼 텍스트(텍스트가 비면 빈 값) | 접두사, 접미사, 텍스트(또는 범위 형식) |
| `{{regex::pattern::replacement::text}}` | — | 정규식으로 치환한 텍스트 | 패턴, 대체 내용, 텍스트(또는 범위 형식), 선택적 플래그 |
| `{{tokenCount::text}}` | `{{token_count}}`, `{{tokens}}` | 대략적인 토큰 수 | 텍스트(또는 범위 형식) |
| `{{truncate::text::maxTokens}}` | — | 잘린 텍스트(단어 경계에서 자르고 `...` 추가) | 텍스트, 최대 토큰 |

**예시:**

```
{{upper::{{char}}}}                     — "BOB"
{{len::{{description}}}}                — "234" (character count)
{{replace::they::she::{{persona}}}}     — pronoun swap
{{split::{{charTags}}::,::0}}           — first tag
{{join::, ::{{char}}::{{user}}}}        — "Bob, Alice"
{{repeat::3}}---{{newline}}{{/repeat}}  — three separator lines
{{wrap::(**::**)::{{.note}}}}           — "(**important**)" or "" if empty
{{regex::\b(he|him)\b::she/her::{{description}}}}
```

---

## <a id="math"></a>수학

중간 변수를 번거롭게 다루지 않고 산술 연산을 합니다.

| 매크로 | 별칭 | 반환값 | 인수 |
|-------|---------|---------|------|
| `{{calc::expression}}` | `{{math}}`, `{{evaluate}}` | `+ - * / % ()` 연산 결과 | 수식 문자열 |
| `{{min::a::b::...}}` | — | 가장 작은 숫자 | 두 개 이상의 숫자 |
| `{{max::a::b::...}}` | — | 가장 큰 숫자 | 두 개 이상의 숫자 |
| `{{clamp::value::min::max}}` | — | 범위 안으로 제한한 값 | 값, 최솟값, 최댓값 |
| `{{abs::value}}` | — | 절댓값 | 숫자 |
| `{{floor::value}}` | — | 내림 | 숫자 |
| `{{ceil::value}}` | — | 올림 | 숫자 |
| `{{round::value::decimals}}` | — | 소수점 N자리로 반올림 | 숫자, 선택적 소수 자릿수(기본값 0) |
| `{{mod::a::b}}` | — | a / b의 나머지 | 피제수, 제수 |

**예시:**

```
{{calc::{{messageCount}} * 2 + 1}}      — arithmetic with macros
{{calc::({{.hp}} / {{.maxHp}}) * 100}}   — health percentage
{{clamp::{{.score}}::0::100}}            — keep score in bounds
{{max::{{.str}}::{{.dex}}}}              — highest stat
{{round::3.14159::2}}                    — "3.14"
```

!!! note "안전한 평가기"
    `{{calc}}`는 `eval()` 없이 격리된 산술 파서를 사용합니다. `+`, `-`, `*`, `/`, `%`, 괄호, 단항 음수, 소수를 지원합니다. 0으로 나누면 `0`을 반환합니다.

---

## <a id="logic-comparisons"></a>논리와 비교

조합 가능한 불리언 논리와 여러 분기의 조건문입니다.

### 분기

| 매크로 | 별칭 | 반환값 | 인수 |
|-------|---------|---------|------|
| `{{switch::value::c1::r1::c2::r2::default}}` | — | 일치하는 결과 또는 기본값 | 값, 조건/결과 쌍들, 선택적 기본값 |
| `{{default::value::fallback}}` | `{{fallback}}`, `{{coalesce}}` | 처음으로 참인 값 | 기본 값, 폴백 |

`{{switch}}`는 긴 분기를 위한 범위 블록 형식도 지원합니다.

```
{{switch::{{groupCardMode}}}}
{{case::solo}}
Solo chat instructions.
{{/case}}
{{case::swap}}
Focused group-member instructions.
{{/case}}
{{case::merge::merge_ignore_muted}}
Merged group instructions.
{{/case}}
{{default}}
Fallback instructions.
{{/default}}
{{/switch}}
```

일치한 `{{case}}` 본문 또는 `{{default}}` 본문만 해석합니다.

### 불리언 연산자

| 매크로 | 반환값 | 인수 |
|-------|---------|------|
| `{{and::a::b::...}}` | 모든 인수가 참이면 `"true"`, 아니면 `""` | 두 개 이상의 값 |
| `{{or::a::b::...}}` | 인수 하나라도 참이면 `"true"`, 아니면 `""` | 두 개 이상의 값 |
| `{{not::value}}` | 값이 거짓이면 `"true"`, 아니면 `""` | 값 하나 |

### 비교 연산자

| 매크로 | 반환값 |
|-------|---------|
| `{{eq::a::b}}` | 같으면 `"true"`(숫자 인식) |
| `{{ne::a::b}}` | 다르면 `"true"` |
| `{{gt::a::b}}` | a > b이면 `"true"` |
| `{{lt::a::b}}` | a < b이면 `"true"` |
| `{{gte::a::b}}` | a >= b이면 `"true"` |
| `{{lte::a::b}}` | a <= b이면 `"true"` |

### 조건 판정 도우미

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{empty::value}}` | `{{isEmpty}}` | 값이 정확히 비어 있으면 `"true"` |
| `{{blank::value}}` | `{{isBlank}}` | 값이 비었거나 공백만 있으면 `"true"` |
| `{{number::value}}` | `{{isNumber}}`, `{{numeric}}` | 유한한 숫자이면 `"true"` |
| `{{integer::value}}` | `{{isInteger}}`, `{{int}}` | 정수 문자열이면 `"true"` |
| `{{matches::text::pattern::flags}}` | — | `"true"`: `text`가 정규식 패턴에 일치할 때 |
| `{{startsWith::text::prefix}}` | `{{starts_with}}` | `"true"`: `text`가 `prefix`로 시작할 때 |
| `{{endsWith::text::suffix}}` | `{{ends_with}}` | `"true"`: `text`가 `suffix`로 끝날 때 |

**예시:**

```
{{switch::{{.mood}}::happy::😊::sad::😢::neutral}}

{{default::{{.title}}::Stranger}}

{{if::{{and::{{isGroupChat}}::{{lumiaCouncilModeActive}}}}}}
  Group council is active.
{{/if}}

{{if::{{gt::{{messageCount}}::50}}}}
  This is a long conversation.
{{/if}}

{{if::{{blank::{{.optional_note}}}}}}
  No note was provided.
{{/if}}

{{if::{{matches::{{lastUserMessage}}::\\bhelp\\b::i}}}}
  The user asked for help.
{{/if}}
```

!!! tip "`switch`와 중첩 `if`"
    여러 경우를 처리하려고 `{{if}}...{{else}}{{if}}...`를 연결하는 대신 `{{switch}}`를 사용하세요. 더 간결하고 읽기 쉽습니다.

---

## <a id="formatting"></a>서식

목록 서식을 빠르게 만듭니다.

| 매크로 | 별칭 | 반환값 | 인수 |
|-------|---------|---------|------|
| `{{bullets::item1::item2::...}}` | — | `- item1\n- item2\n...` | 인수로 항목 전달, 범위 형식이면 본문을 줄바꿈으로 분리 |
| `{{numbered::item1::item2::...}}` | `{{ol}}`, `{{enumerate}}` | `1. item1\n2. item2\n...` | 인수로 항목 전달, 범위 형식이면 본문을 줄바꿈으로 분리 |

**예시:**

```
{{bullets::{{char}}::{{user}}::{{group}}}}
{{numbered}}
Establish the scene
Describe the character's action
Include internal thoughts
{{/numbered}}
```

---

## 채팅 유틸리티

개별 메시지에 접근하고 상태를 추적하며 채팅 메타데이터를 조회합니다.

| 매크로 | 별칭 | 반환값 | 인수 |
|-------|---------|---------|------|
| `{{messageAt::index}}` | `{{message_at}}`, `{{msgAt}}` | 해당 인덱스의 메시지 내용 | 0부터 시작하는 인덱스(음수는 끝에서 셈) |
| `{{messagesBy::name::count}}` | `{{messages_by}}`, `{{msgBy}}` | 화자의 최근 N개 메시지 | 화자 이름, 선택적 개수(기본값 3) |
| `{{chatAge}}` | `{{chat_age}}` | 채팅 생성 이후 시간을 읽기 쉬운 형태로 표시 | — |
| `{{counter::name}}` | — | 증가한 값(1, 2, 3...) | 카운터 이름(로컬 변수로 저장) |
| `{{toggle::name}}` | — | 반전한 불리언(`"true"` ↔ `"false"`) | 스위치 이름(로컬 변수로 저장) |
| `{{rcounter::name}}` | — | 렌더링 범위 카운터(프롬프트를 만들 때마다 초기화, 영구 저장 안 함) | 카운터 이름; 선택적 두 번째 인수 `reset`으로 0으로 초기화 |

**예시:**

```
{{messageAt::0}}                  — the first message (greeting)
{{messageAt::-1}}                 — the most recent message
{{messagesBy::{{char}}::3}}       — last 3 things the character said

{{counter::scene_count}}          — auto-incrementing scene counter
{{toggle::narrator_mode}}         — flip between narrator on/off

This chat started {{chatAge}} ago.
```

---

## 정규식 스크립트 참조

설치된 정규식 스크립트를 **스크립트 ID**로 호출합니다. 각 정규식 스크립트에 설정하는 안정적인 사용자 지정 식별자입니다.

스크립트 ID는 자동 정규화됩니다. 소문자로 바꾸고 공백/하이픈은 밑줄로 바꾸며 문장부호는 제거합니다. `"My Cool-Script!"`는 `my_cool_script`가 됩니다.

| 매크로 | 별칭 | 반환값 | 인수 |
|-------|---------|---------|------|
| `{{regexInstalled::scriptId}}` | `{{regex_installed}}`, `{{hasRegex}}`, `{{has_regex}}` | `"true"` / `"false"` — 스크립트가 존재하고 켜져 있는지 여부 | 스크립트 ID만 |
| `{{regexInstalled::scriptId::text}}` | — | 정규식을 적용한 텍스트(스크립트가 없으면 그대로) | 스크립트 ID + 텍스트(또는 범위 본문) |

**예시:**

```
{{!-- Check if a script is installed --}}
{{if::{{regexInstalled::censor}}}}
  Content filtering is active.
{{/if}}

{{!-- Apply a regex script inline --}}
{{regexInstalled::fix_pronouns::{{description}}}}

{{!-- Scoped form --}}
{{regexInstalled::format_dialogue}}
  "Hello," she said. "How are you?"
{{/regexInstalled}}
```

!!! tip "스크립트 ID 설정"
    정규식 스크립트 패널에서 스크립트를 열고 **스크립트 ID** 필드를 입력하세요. `{{regexInstalled}}`에서 사용하는 식별자입니다. `censor`, `fix_pronouns`, `format_dialogue`처럼 짧고 의미가 분명하게 정하세요.

---

## <a id="variables"></a>변수

**로컬**(평가마다 임시 유지), **채팅**(채팅별 영구 저장), **전역**(채팅 간 공유)의 세 범위에서 값을 읽고 씁니다.

### 로컬 변수(임시)

로컬 변수는 한 번의 평가가 진행되는 동안 유지됩니다. 프리셋 블록 안의 중간 계산, 반복 카운터, 임시 값에 유용합니다. 생성 사이에는 저장되지 **않습니다**.

| 매크로 | 설명 | 인수 |
|-------|-------------|------|
| `{{getvar::key}}` | 변수 값 읽기 | 변수 이름 |
| `{{setvar::key::value}}` | 변수 설정(반환값 없음) | 이름과 값 |
| `{{addvar::key::value}}` | 변수에 숫자 더하기 | 이름과 숫자 |
| `{{incvar::key}}` | 1 증가(새 값 반환) | 변수 이름 |
| `{{decvar::key}}` | 1 감소(새 값 반환) | 변수 이름 |
| `{{hasvar::key}}` | 변수 존재 여부 확인(`"true"` / `"false"`) | 변수 이름 |
| `{{deletevar::key}}` | 변수 삭제 | 변수 이름 |
| `{{getvarkey::key::path}}` | JSON 변수 안의 값 읽기(변수나 경로가 없으면 빈 값) | 변수 이름, 선택적 [경로](#json-paths) |
| `{{setvarkey::key::path::value}}` | JSON 변수 안의 값 쓰기(반환값 없음). 범위 형식: `{{setvarkey::key::path}}value{{/setvarkey}}` | 이름, 경로, 값 |
| `{{addvarkey::key::path::value}}` | JSON 변수 안의 값에 숫자 더하기(새 값 반환) | 이름, 경로, 숫자 |
| `{{hasvarkey::key::path}}` | 경로 존재 여부 확인(`"true"` / `"false"`) | 이름과 경로 |
| `{{deletevarkey::key::path}}` | 경로의 값 제거 | 이름과 경로 |
| `{{let::key::value}}...{{/let}}` | 범위 본문에서 로컬 변수를 임시 바인딩하고 이전 값 복원 | 이름/값 인수 쌍 |

별칭: `{{varexists}}`는 `{{hasvar}}`, `{{flushvar}}`는 `{{deletevar}}`, `{{withVar}}` / `{{scope}}`는 `{{let}}`, `{{getvarindex}}`는 `{{getvarkey}}`, `{{setvarindex}}`는 `{{setvarkey}}`

**축약 표기:** `.` 접두사 — `{{.myVar}}`, `{{.score = 100}}`, `{{.counter++}}`

**범위 내 임시 변수:**

```
{{let::speaker::{{char}}::tone::quiet}}
Write {{.speaker}} with a {{.tone}} voice.
{{/let}}
```

`{{let}}`는 변수 범위를 안전하게 관리합니다. 로컬 변수가 이미 있었으면 블록 뒤에 이전 값을 복원하고, 없었다면 블록 뒤에 제거합니다.

### 채팅 영구 저장 변수

채팅 영구 저장 변수는 생성이 끝날 때마다 채팅에 **자동 저장**됩니다. 메시지, 재생성, 페이지 새로고침을 거쳐도 유지되므로 체력, 퀘스트 진행, 관계 점수, 턴 수 같은 이야기 상태 추적에 적합합니다.

| 매크로 | 설명 | 인수 |
|-------|-------------|------|
| `{{getchatvar::key}}` | 영구 저장 변수의 값 읽기 | 변수 이름 |
| `{{setchatvar::key::value}}` | 영구 저장 변수 설정(반환값 없음) | 이름과 값 |
| `{{addchatvar::key::value}}` | 영구 저장 변수에 숫자 더하기(새 값 반환) | 이름과 숫자 |
| `{{incchatvar::key}}` | 1 증가(새 값 반환) | 변수 이름 |
| `{{decchatvar::key}}` | 1 감소(새 값 반환) | 변수 이름 |
| `{{haschatvar::key}}` | 존재 여부 확인(`"true"` / `"false"`) | 변수 이름 |
| `{{deletechatvar::key}}` | 영구 저장 변수 삭제 | 변수 이름 |
| `{{getchatvarkey::key::path}}` | JSON 변수 안의 값 읽기(변수나 경로가 없으면 빈 값) | 변수 이름, 선택적 [경로](#json-paths) |
| `{{setchatvarkey::key::path::value}}` | JSON 변수 안의 값 쓰기(반환값 없음). 범위 형식: `{{setchatvarkey::key::path}}value{{/setchatvarkey}}` | 이름, 경로, 값 |
| `{{addchatvarkey::key::path::value}}` | JSON 변수 안의 값에 숫자 더하기(새 값 반환) | 이름, 경로, 숫자 |
| `{{haschatvarkey::key::path}}` | 경로 존재 여부 확인(`"true"` / `"false"`) | 이름과 경로 |
| `{{deletechatvarkey::key::path}}` | 경로의 값 제거 | 이름과 경로 |

별칭: `{{flushchatvar}}`는 `{{deletechatvar}}`

**축약 표기:** `@` 접두사 — `{{@hp}}`, `{{@hp = 100}}`, `{{@turn++}}`, `{{@hp -= 25}}`

!!! tip "`@`와 `.`의 사용 시점"
    HP, 퀘스트 단계, 관계 점수, 턴 수, 발견한 비밀처럼 메시지 사이에 유지할 값에는 **`@`(채팅 영구 저장)**를 쓰세요.

    반복 카운터, 중간 계산, 임시 서식 상태처럼 한 번의 평가 안에서만 쓸 임시 값에는 **`.`(로컬)**을 쓰세요.

**예시 — RPG 상태 추적:**

```
{{@turn++}}
{{@hp -= {{roll::1d6}}}}

{{if::{{gt::{{@hp}}::0}}}}
Turn {{@turn}}: {{char}} takes damage. HP: {{@hp}}/{{@maxHp}}
{{else}}
Turn {{@turn}}: {{char}} has fallen!
{{/if}}
```

**예시 — 관계 추적:**

```
{{setchatvar::affection::50}}

{{if::{{gt::{{@affection}}::80}}}}
{{char}} looks at you warmly.
{{else}}
{{char}} gives you a polite nod.
{{/if}}
```

`setchatvar`는 범위 문법도 지원합니다. 감싼 내용이 값이 됩니다.

```
{{setchatvar::last_scene}}The group arrived at the ancient temple...{{/setchatvar}}
```

### 전역 변수(채팅 간 공유)

전역 변수는 현재 사용자의 모든 채팅에서 유지됩니다. 환경설정, 테마, 캐릭터 간 공유 상태에 유용합니다.

| 매크로 | 설명 | 인수 |
|-------|-------------|------|
| `{{getgvar::key}}` | 전역 변수 읽기 | 변수 이름 |
| `{{setgvar::key::value}}` | 전역 변수 설정 | 이름과 값 |
| `{{addgvar::key::value}}` | 전역 변수에 숫자 더하기 | 이름과 숫자 |
| `{{incgvar::key}}` | 1 증가(새 값 반환) | 변수 이름 |
| `{{decgvar::key}}` | 1 감소(새 값 반환) | 변수 이름 |
| `{{hasgvar::key}}` | 존재 여부 확인(`"true"` / `"false"`) | 변수 이름 |
| `{{deletegvar::key}}` | 전역 변수 삭제 | 변수 이름 |
| `{{getgvarkey::key::path}}` | JSON 변수 안의 값 읽기(변수나 경로가 없으면 빈 값) | 변수 이름, 선택적 [경로](#json-paths) |
| `{{setgvarkey::key::path::value}}` | JSON 변수 안의 값 쓰기(반환값 없음). 범위 형식: `{{setgvarkey::key::path}}value{{/setgvarkey}}` | 이름, 경로, 값 |
| `{{addgvarkey::key::path::value}}` | JSON 변수 안의 값에 숫자 더하기(새 값 반환) | 이름, 경로, 숫자 |
| `{{hasgvarkey::key::path}}` | 경로 존재 여부 확인(`"true"` / `"false"`) | 이름과 경로 |
| `{{deletegvarkey::key::path}}` | 경로의 값 제거 | 이름과 경로 |

별칭: `{{getglobalvar}}`, `{{setglobalvar}}`, `{{addglobalvar}}`, `{{incglobalvar}}`, `{{decglobalvar}}`, `{{hasglobalvar}}`, `{{gvarexists}}`, `{{flushgvar}}`, `{{flushglobalvar}}`, `{{deleteglobalvar}}`

경로 별칭: `{{getglobalvarkey}}` / `{{getglobalvarindex}}`는 `{{getgvarkey}}`, `{{setglobalvarkey}}` / `{{setglobalvarindex}}`는 `{{setgvarkey}}`, `{{addglobalvarkey}}`는 `{{addgvarkey}}`, `{{hasglobalvarkey}}`는 `{{hasgvarkey}}`, `{{deleteglobalvarkey}}`는 `{{deletegvarkey}}`

**축약 표기:** `$` 접두사 — `{{$theme}}`, `{{$theme = dark}}`

### <a id="variable-paths"></a>변수 경로

위의 `…varkey` 매크로는 [JSON](#json)이 들어 있는 변수 내부를 다루므로 여러 변수를 따로 만들지 않고 하나의 변수에 인벤토리, 파티 명단, 퀘스트 플래그 같은 전체 구조를 담을 수 있습니다. JSON 매크로와 같은 [경로 문법](#json-paths)을 사용합니다.

```
{{setchatvar::party}}{"leader": "Aria", "members": [{"name": "Aria", "hp": 30}]}{{/setchatvar}}
{{getchatvarkey::party::members[0].name}}        — "Aria"
{{addchatvarkey::party::members[0].hp::-5}}      — "25"
{{setchatvarkey::party::members[]}}{"name": "Bram", "hp": 24}{{/setchatvarkey}}
{{haschatvarkey::party::members[1]}}             — "true"
{{deletechatvarkey::party::members[0]}}          — removes Aria; Bram becomes members[0]
```

- 없거나 비어 있는 변수에는 아직 문서가 없습니다. 처음 쓰면 경로의 객체와 배열도 함께 만듭니다. 설정되지 않은 변수에 `{{setchatvarkey::stats::str::12}}`를 쓰면 `{"str":12}`가 저장됩니다.
- 유효한 JSON이 아닌 텍스트가 있는 변수는 절대 덮어쓰지 않습니다. 매크로는 자신의 이름이 포함된 진단을 보고하고 변수를 그대로 둡니다. 변수 이름이 비어 있어도 같습니다.
- 쓸 때는 압축 JSON을 저장하고 값의 유형을 자동 지정합니다. `12`는 숫자, `rope`는 문자열로 저장됩니다. [값 쓰기](#writing-values)를 참고하세요.
- `add…varkey`는 없거나 `null`인 대상을 `0`으로 취급합니다. 대상이 숫자가 아니거나(예: 문자열, 객체) 더할 양이 유한한 숫자가 아니면 진단을 보고하고 변수는 그대로 둔 채 아무것도 반환하지 않습니다.
- 축약 표기(`{{.x}}`, `{{@x}}`, `{{$x}}`, 조건 안의 같은 표기)는 항상 변수 전체를 읽거나 씁니다. 경로로 값 하나를 읽으려면 `get…varkey`를 사용하세요.

!!! note "SillyTavern에서 옮겨 온 경우"
    - `getvarkey` / `getvarindex` / `getglobalvarkey` / `getglobalvarindex` 이름과 대응하는 `set…`를 지원합니다. 다만 Lumiverse 경로는 중첩 값(`party.members[0].hp`)까지 접근할 수 있고 저장하는 값의 유형을 자동 지정합니다.
    - Lumiverse 로컬 변수(`.`)는 한 번의 생성 동안 유지됩니다. 채팅 범위(`@`)가 SillyTavern 로컬 변수의 영구 저장 동작에 대응하므로, SillyTavern 프리셋이 로컬 값의 유지를 기대했다면 `getchatvarkey` / `setchatvarkey`를 쓰세요.
    - 채팅 범위 경로 매크로(`getchatvarkey`, `setchatvarkey`, `addchatvarkey`, `haschatvarkey`, `deletechatvarkey`)는 Lumiverse가 추가한 기능입니다.
    - `{{addvar}}`, `{{addchatvar}}`, `{{addgvar}}`는 숫자 연산만 하며 텍스트나 배열에 덧붙이지 않습니다. 덧붙이려면 `[]` 경로에 쓰세요: `{{setchatvarkey::log::[]::arrived at the temple}}`.

### 변수 범위 요약

| 범위 | 접두사 | 영구 저장 여부 | 저장 위치 | 활용 사례 |
|-------|--------|-----------|---------|----------|
| 로컬 | `.` | 아니요 — 한 번의 평가만 | 메모리 | 임시 계산, 반복 카운터 |
| 채팅 | `@` | 예 — 생성 사이에 유지 | `chat.metadata` | HP, 퀘스트, 턴, 이야기 상태 |
| 전역 | `$` | 예 — 모든 채팅에서 유지 | 사용자 설정 | 환경설정, 캐릭터 간 공유 상태 |

**예시 — 조합 사용:**

```
{{.roll = {{roll::1d20}}}}
{{@hp -= {{.roll}}}}
Rolled {{.roll}} damage. {{char}}'s HP: {{@hp}}/{{@maxHp}}
```

여기서 `.roll`은 현재 평가에만 쓰는 임시 로컬 변수이고, `@hp`와 `@maxHp`는 채팅에 영구 저장되어 다음 생성으로 이어집니다.

### <a id="prompt-variables-preset-inputs"></a>프롬프트 변수(프리셋 입력)

프롬프트 변수는 프리셋에서 정의한 입력으로, 블록 평가 전에 로컬 범위에 초기값으로 들어갑니다. 따라서 `{{var::tone}}`, `{{getvar::tone}}`, `{{.tone}}`는 모두 같은 실행 시 값으로 해석될 수 있습니다.

변수에는 **텍스트**, **텍스트 영역**, **숫자**, **슬라이더**, **드롭다운**, **켜기/끄기**, **다중 선택**의 일곱 유형이 있으며 읽을 때 각각 **렌더링된 값**으로 해석됩니다.

- **드롭다운** → 선택한 옵션의 값 문자열(제작자가 작성한 길고 확장된 텍스트).
- **켜기/끄기** → 켜졌으면 `1`, 꺼졌으면 `0`. `{{if::...}}` 조건에 바로 사용합니다.
- **다중 선택** → 선택한 옵션의 값들을 변수의 구분자로 연결(기본값 `\n\n`).

| 매크로 | 별칭 | 설명 | 인수 |
|-------|---------|-------------|------|
| `{{var::name}}` | `{{promptVar}}`, `{{presetVar}}` | 실행 시 프롬프트 변수 값, 사용자 재정의, 제작자 기본값 순서로 읽기 | 변수 이름 |
| `{{var::name::ison::keyA,keyB,...}}` | — | **다중 선택 전용.** 나열한 옵션 키가 모두 선택되어 있으면 `"true"`(AND 일치), 아니면 `"false"`. 키 목록이 비면 공허하게 참인 `"true"`. | 변수 이름, 리터럴 `ison`, 쉼표로 구분한 옵션 키 |
| `{{hasVar::name}}` | `{{hasPromptVar}}`, `{{hasPresetVar}}` | 프롬프트 변수를 해석할 수 있는지 확인 | 변수 이름 |
| `{{varDefault::name}}` | `{{promptVarDefault}}`, `{{presetVarDefault}}` | 제작자가 선언한 기본값만 읽기 | 변수 이름 |

**예시:**

```
Tone: {{default::{{var::tone}}::neutral}}

{{if::{{hasPromptVar::violence}}}}
Violence level: {{var::violence}}
{{/if}}

// On/Off switches resolve to 1 or 0 — drop them straight into {{if::...}}.
{{if::{{var::strict_canon}}}}
Strictly adhere to established canon.
{{/if}}

// Multi-select: the rendered value is the joined block of selected option values.
Style guidelines:
{{var::style_guides}}

// Multi-select: branch on WHICH options are selected with the ison sub-syntax.
{{if::{{var::style_guides::ison::concise,polite}}}}
Stay tight and respectful — no throat-clearing.
{{/if}}
```

---

## JSON

객체(`{"hp": 30}`), 배열(`["torch", "rope"]`) 같은 구조화된 데이터인 JSON을 읽고 편집합니다. 변수에 저장하거나 다른 매크로가 생성하거나 모델이 채팅 메시지에 작성한 JSON을 다룹니다. 모든 JSON 매크로는 JSON 텍스트를 받아 텍스트를 반환하므로 변수, 목록, 반복과 조합할 수 있습니다. 변수를 직접 다루려면 [변수 경로 매크로](#variable-paths)를 사용하세요.

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{jsonGet::json::path}}` | `{{json_get}}` | `path`의 값, `path`를 생략하면 전체 값([값 읽기](#reading-values) 참고). 경로가 없으면 빈 값 |
| `{{jsonSet::json::path::value}}` | `{{json_set}}` | `value`를 `path`에 쓴 JSON. 범위 형식: `{{jsonSet::json::path}}value{{/jsonSet}}`. 어떤 실패든 원래 JSON을 그대로 반환 |
| `{{jsonDelete::json::path}}` | `{{json_delete}}` | `path`의 값을 제거한 JSON(뒤쪽 배열 항목이 앞으로 이동). 경로가 없으면 원래 JSON |
| `{{jsonHas::json::path}}` | `{{json_has}}` | `"true"` / `"false"` — 경로 존재 여부. 값이 `null`, `false`, `0`, `""`여도 존재함(조건 사용 가능) |
| `{{jsonKeys::json::path}}` | `{{json_keys}}` | 객체 키 또는 배열 인덱스(`0, 1, 2`)의 쉼표 구분 목록. 그 외 값이면 빈 값 |
| `{{jsonLength::json::path}}` | `{{json_length}}` | 배열 항목 수, 객체 키 수, 문자열 글자 수. 그 외 값이나 없는 경로는 `0` |
| `{{jsonEscape::text}}` | `{{json_escape}}` | JSON 문자열 안에서 쓰도록 이스케이프한 `text`(감싸는 따옴표 제외). 범위 형식: `{{jsonEscape}}text{{/jsonEscape}}` |
| `{{jsonPretty::json}}` | `{{json_pretty}}` | 표시용으로 공백 두 칸씩 들여쓴 JSON |
| `{{jsonBlock::text::index}}` | `{{json_block}}` | `index`번째 유효한 `<json>…</json>` 블록에서 추출한 JSON. 대상은 `text`이며 0부터 시작, 기본값 `0`, 음수는 끝에서 셈. 해당 블록이 없으면 빈 값 |

**예시:**

```
{{jsonGet::{{getchatvar::tracker}}::gold}}                    — "10"
{{jsonSet::{{getchatvar::tracker}}::gold::25}}                — the tracker with gold set to 25 (not stored)
{{jsonHas::{{getchatvar::tracker}}::flags.met_guard}}         — "true" / "false"
{{jsonLength::{{getchatvar::tracker}}::inventory}}            — number of items
{{jsonPretty::{{getchatvar::tracker}}}}                       — readable, indented copy
{{jsonBlock::{{lastCharMessage}}}}                            — the JSON block in the last reply
```

JSON 입력이 잘못되면 매크로가 진단을 보고합니다. 이때 `jsonGet`, `jsonKeys`, `jsonLength`는 아무것도 반환하지 않고, `jsonHas`는 `"false"`를 반환하며, `jsonSet`, `jsonDelete`, `jsonPretty`는 입력을 그대로 반환합니다.

### <a id="json-paths"></a>JSON 경로

경로는 JSON 안의 값 하나를 선택합니다. 객체 키는 `.`, 배열 위치는 `[n]`으로 연결합니다.

| 경로 | 선택 대상 |
|------|---------|
| `gold` | `gold` 키 |
| `party[0].name` | `name`: `party` 배열의 첫 항목에서 선택 |
| `items[-1]` | 마지막 항목(음수 위치는 끝에서 셈) |
| `items.0` | `items[0]`과 같음 |
| `["key.with.dots"]` 또는 `['key']` | 따옴표로 쓴 키. `.`, `[`, `]`를 포함할 수 있음. 따옴표 안에서 `\"`, `\'`, `\\`로 따옴표나 백슬래시 자체를 표현 |
| `items[]` | `items` 끝에 추가할 새 항목 — 쓰기 전용이며 경로 끝에서만 사용 |
| *(비어 있음)* | 전체 값 |

정수 구간(`0`, `-1`)은 배열 위치를 선택합니다. 객체에서는 일반 키이므로 `scores.2024`는 `"2024"` 키를 읽습니다. 따옴표로 감싼 키는 항상 객체 키입니다. 배열은 위치에만 응답하므로 배열의 `items.name`은 없는 것으로 취급합니다. 경로는 최대 64개 구간을 가질 수 있습니다. 규칙을 어기면 잘못된 경로라고 보고하고 아무것도 바꾸지 않습니다.

### <a id="reading-values"></a>값 읽기

| 경로의 값 | 결과 |
|-------------------|--------|
| 문자열 | 따옴표 없는 텍스트 |
| 숫자 또는 불리언 | 텍스트로 된 값(`42`, `true`) |
| `null` 또는 없는 경로 | 빈 값 |
| 객체 또는 배열 | 압축 JSON |

### <a id="writing-values"></a>값 쓰기

`jsonSet`과 `set…varkey` 매크로로 쓴 값은 유형이 자동 지정됩니다. JSON인지 판정할 때 주변 공백은 무시하며 텍스트로 저장하는 값은 공백을 유지합니다.

| 입력 | 저장 형태 |
|-----------|-----------|
| `10`, `-2.5` | 숫자 |
| `true`, `false` | 불리언 |
| `null` | `null` |
| `{"stage": 1}`, `["a", "b"]` | 객체 또는 배열 |
| `"10"` | 문자열 `10`(숫자처럼 보이는 텍스트를 문자열로 유지하려면 따옴표 사용) |
| *(비어 있음)* | 빈 문자열 |
| `rope` 같은 그 외의 값 | 문자열 |

값이 `{`나 `[`로 시작하지만 유효한 JSON이 아니면 문자열로 저장하고 JSON처럼 보이지만 해석에 실패했다는 진단을 표시합니다. 흔한 원인은 인라인 인수가 중간에 잘리는 것입니다. [JSON 전달](#supplying-json)을 보세요.

- 경로에 없는 객체와 배열은 만듭니다. 다음 구간이 숫자나 `[]`이면 배열, 아니면 객체입니다. 경로의 `null`도 없는 것으로 취급하며 없거나 비어 있는 문서도 마찬가지입니다.
- 문자열, 숫자, 불리언을 통과하여 쓰지는 않습니다. `gold.copper`는 `gold`가 `10`일 때 실패하고 JSON은 그대로 유지됩니다.
- 배열의 마지막 바로 다음 위치에 쓰면 항목을 추가합니다. 더 먼 위치는 실패하며(배열에 빈칸을 만들지 않음) 음수 위치는 기존 항목을 가리켜야 합니다.
- 배열 항목을 삭제하면 뒤쪽 항목이 앞으로 이동합니다. 없는 경로를 삭제해도 바뀌지 않습니다.

### <a id="supplying-json"></a>JSON 전달

`::`로 구분한 인수는 첫 `}}`에서 끝나며 JSON 따옴표 안에서도 `::`는 항상 새 인수를 시작합니다. 따라서 인수에 직접 입력한 JSON은 `}}`(끝의 중첩 객체)나 `::`를 포함하는 순간 깨집니다. 다른 방법으로 JSON을 전달하세요.

- **범위 본문** — 여는 태그와 닫는 태그 사이의 텍스트는 일반 텍스트이므로 중괄호가 안전합니다. 본문 안의 매크로는 값을 사용하기 전에 실행됩니다.

    ```
    {{setchatvar::tracker}}{"gold": 10, "quests": {"temple": {"stage": 1}}}{{/setchatvar}}
    {{setchatvarkey::tracker::quests.temple}}{"stage": 2, "done": false}{{/setchatvarkey}}
    ```

- **중첩 매크로로 전달한 변수** — 중첩 매크로가 만든 텍스트는 내용과 관계없이 하나의 인수로 전달됩니다: `{{jsonGet::{{getchatvar::tracker}}::quests.temple.stage}}`.
- **간단한 인라인 값** — 숫자, `true`, 일반 단어, `}}`나 `::`가 없는 평면 JSON은 인라인으로 써도 됩니다: `{{setchatvarkey::tracker::tags::["calm","wary"]}}`.

예를 들어 `{{setchatvarkey::tracker::quests.temple::{"stage": {"n": 1}}}}`는 첫 `}}`에서 끝나므로 값이 잘려 텍스트로 저장되고 JSON 실패로 보고됩니다. 대신 범위 형식을 쓰세요.

JSON 원본과 쓸 값은 하나의 `<json>…</json>` 블록으로 감싸도 됩니다(태그 대소문자 무관, 주변 공백 허용). 해석 전에 래퍼를 제거하므로 메시지에서 복사한 블록도 그대로 작동합니다.

### JSON은 데이터입니다

JSON 문자열 안의 텍스트는 데이터이며 매크로가 아닙니다. JSON 매크로가 문자열 값을 읽을 때 그 안의 `{{…}}` 매크로 텍스트는 작성된 그대로 나타나며 그때나 이후 평가에서도 실행되지 않습니다. 예를 들어 `{{char}}`를 모델이 `<json>` 블록에 써도 마찬가지입니다.

JSON이 변수 읽기 매크로(`{{getvar::x}}`, `{{getchatvar::x}}`, `{{getgvar::x}}`, 또는 `.x`, `@x`, `$x` 축약 표기)나 메시지 매크로(`{{lastMessage}}`, `{{lastUserMessage}}`, `{{lastCharMessage}}`, `{{rejectedSwipe}}`, `{{input}}`, `{{messageAt::n}}` 및 Loom 대응 매크로)에서 직접 오면, JSON 매크로는 평가하지 않고 저장된 텍스트를 바로 읽습니다. 따라서 그 데이터 안의 매크로 텍스트는 어디에 있든 실행되지 않습니다. 다른 중첩 매크로는 평소처럼 먼저 평가합니다.

Lumiverse가 JSON을 쓸 때 문자열 값 안의 `{`, `}`, `<`는 `\u007b`, `\u007d`, `\u003c`로 기록됩니다. 여전히 표준 JSON이므로 어떤 JSON 읽기 도구든 원래 문자로 되돌리며, 이후 매크로 평가를 통과해도 내부 내용이 실행되지 않습니다. `{{jsonEscape}}`도 같은 인코딩을 사용하므로 직접 만드는 JSON 문자열에 임의의 텍스트를 안전하게 넣을 수 있습니다.

```
{{setchatvarkey::tracker::last_words}}"{{jsonEscape::{{input}}}}"{{/setchatvarkey}}
```

값이 따옴표로 감싸져 있으므로 사용자 메시지가 숫자이거나 `{`로 시작해도 항상 문자열로 저장됩니다. 여기 나온 인라인 형식을 사용하세요. 범위 형식인 `{{jsonEscape}}…{{/jsonEscape}}`의 본문은 다른 템플릿처럼 먼저 평가됩니다.

JSON에서 읽은 일반 텍스트의 중괄호는 이후에도 문자 그대로 유지됩니다. 해석된 채팅 메시지를 저장하여 나중의 기록에 사용할 때도 같습니다. `upper`, `lower`, `len`, `substr` 같은 문자열 연산은 실제 텍스트에 적용하면서 매크로처럼 보이는 데이터를 비활성 상태로 유지합니다. 일반 텍스트의 기존 `<user>`, `<char>` 태그는 다른 곳과 마찬가지로 치환됩니다.

### 제한

- JSON 텍스트와 기록할 값은 1,000,000자로 제한되며 더 큰 입력은 진단과 함께 거부됩니다.
- 경로는 64개 구간으로 제한됩니다.
- `{{jsonKeys}}`는 다른 목록 매크로처럼 최대 1000개 키를 나열하며 목록을 잘랐으면 진단을 보고합니다.
- 쓸 때마다 전체 문서를 압축 JSON으로 다시 직렬화하므로 원래 공백과 들여쓰기는 유지되지 않습니다. 읽기 쉬운 사본이 필요하면 `{{jsonPretty}}`를 사용하세요.
- 숫자는 표준 배정밀도 규칙을 따릅니다. `1.0`은 `1`로 저장되며 9,007,199,254,740,991보다 큰 정수는 정밀도가 떨어질 수 있습니다. `1e999`처럼 범위를 벗어난 숫자는 조용히 `null`로 바꾸지 않고 거부합니다.
- 객체 키는 추가한 순서를 유지합니다. 다만 음수가 아닌 정수처럼 보이는 키(`"2"`, `"10"`)는 항상 오름차순으로 먼저 나옵니다.
- `<json>` 블록 검색은 유효한 블록을 시작하지 않는 `<json>` 태그를 256개 만나면 중단됩니다. `{{jsonBlock}}`는 그 이후를 찾지 않으며, 한도에 도달한 채팅 메시지는 매크로를 하나도 평가하지 않고 작성한 그대로 유지합니다.

### 채팅 메시지의 `<json>` 블록

채팅 메시지에서 `<json>…</json>` 안에 있는 유효한 JSON은 작성한 그대로 유지됩니다. 안의 매크로는 실행하지 않고 `<user>`/`<char>` 자리 표시자도 치환하지 않으며 서식 정리도 건너뜁니다. 정규식 스크립트가 바꾸지 않는 한 모델에 그대로 전달됩니다. 정규식 스크립트와 범위 정규식 매크로는 실제 텍스트를 계속 볼 수 있으므로 평소처럼 블록을 숨기거나 제거할 수 있습니다.

`<json>{{getchatvar::state}}</json>`처럼 아직 유효한 JSON이 아닌 블록은 정상적으로 값을 채웁니다. 프리셋과 로어북 텍스트는 이전처럼 동작하며 이 보호는 채팅 메시지 내용에만 적용됩니다. 블록 앞의 잘못된 변수 축약 표기 때문에 매크로 경계가 불확실하면 매크로를 실행하지 않고 메시지 전체를 그대로 유지합니다. 여는 태그는 정확히 `<json>`이어야 합니다(대소문자 무관, 속성 없음). 블록은 JSON 문자열 밖의 첫 `</json>`에서 끝나므로 JSON 안의 문자열에는 `<json>`이나 `</json>`을 자유롭게 쓸 수 있습니다.

보호 대상은 메시지 자체의 텍스트에 있는 블록입니다. `{{setchatvar::state::<json>…</json>}}`처럼 매크로 인수 안에 쓴 블록은 해당 매크로에 속하므로 일반 매크로 규칙을 따르며, 내부의 `}}`가 매크로를 일찍 끝냅니다. 메시지의 블록을 저장하려면 범위 setter를 쓰세요: `{{setchatvar::state}}<json>{"hp": 3}</json>{{/setchatvar}}`. 변수는 JSON 매크로와 같은 이스케이프를 적용한 블록을 보관하므로 나중에 읽어도 내부 매크로 텍스트를 실행하지 않습니다.

`{{lastCharMessage}}`나 비슷한 매크로로 메시지를 인용하면 이전처럼 동작합니다. 인용한 텍스트는 템플릿이므로 안의 매크로가 실행됩니다. 블록의 JSON을 데이터로 읽으려면 저장된 메시지를 직접 읽는 `{{jsonBlock}}`를 사용하세요.

```
{{jsonBlock::{{lastCharMessage}}}}            — first valid block in the last reply
{{jsonBlock::{{lastCharMessage}}::-1}}        — last valid block
```

### 예시: 이야기 추적기

채팅 변수 하나에 전체 상태를 담습니다.

프리셋 블록 맨 위에서 **한 번 만듭니다.**

```
{{unless::{{haschatvar::tracker}}}}{{setchatvar::tracker}}{"gold": 10, "inventory": ["torch"], "quests": {}, "flags": {}}{{/setchatvar}}{{/unless}}
```

**값 읽기:**

```
Gold: {{getchatvarkey::tracker::gold}}
Carrying {{jsonLength::{{getchatvar::tracker}}::inventory}} items; the newest is {{getchatvarkey::tracker::inventory[-1]}}.
```

**업데이트:**

```
{{setchatvarkey::tracker::inventory[]::rope}}
{{setchatvarkey::tracker::quests.temple}}{"stage": 1, "done": false}{{/setchatvarkey}}
{{setchatvarkey::tracker::flags.met_guard::true}}
Gold after the toll: {{addchatvarkey::tracker::gold::-3}}
```

`rope`는 문자열로 추가되고 퀘스트는 객체로 저장되며 `true`는 불리언이 됩니다. `addchatvarkey`는 새 합계(`7`)를 출력합니다.

**퀘스트 나열:**

```
{{foreach::{{jsonKeys::{{getchatvar::tracker}}::quests}}::q}}
- {{.q}}: stage {{getchatvarkey::tracker::quests.{{.q}}.stage}}
{{/foreach}}
```

**상태에 따른 분기:**

```
{{if::{{haschatvarkey::tracker::quests.temple}}}}The temple quest is underway.{{/if}}
{{if::{{getchatvarkey::tracker::flags.met_guard}}}}The guard recognizes {{user}}.{{/if}}
```

`haschatvarkey`는 값이 존재하는지 확인하고, 값을 읽으면 그 내용으로 조건을 판단하므로 저장된 `false`는 거짓입니다.

**모델 응답에서 동기화.** 각 응답 끝에 갱신한 추적기를 붙이도록 모델에 요청하세요.

```
End every reply with the updated tracker inside <json></json> tags. Current tracker:
<json>{{getchatvar::tracker}}</json>
```

그런 다음 추적기를 읽는 블록보다 앞에서 응답의 블록을 변수로 다시 복사합니다.

```
{{setvar::synced}}{{jsonBlock::{{lastCharMessage}}}}{{/setvar}}
{{if::{{len::{{.synced}}}}}}{{setchatvar::tracker::{{.synced}}}}{{/if}}
```

`{{if}}`는 응답에 유효한 블록이 없으면 현재 추적기를 유지합니다. 채팅 화면에서 블록을 숨기려면 정규식 스크립트를 추가하세요.

---

## 런타임과 상태

현재 시스템 상태에 관한 정보입니다.

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{model}}` | — | 현재 LLM 모델 이름 |
| `{{isMobile}}` | `{{is_mobile}}` | 클라이언트가 모바일인지 여부 |
| `{{maxPrompt}}` | `{{maxPromptTokens}}`, `{{max_prompt}}` | 최대 프롬프트 토큰 수 |
| `{{maxContext}}` | `{{maxContextTokens}}`, `{{max_context}}` | 최대 컨텍스트 창 토큰 수 |
| `{{maxResponse}}` | `{{maxResponseTokens}}`, `{{max_response}}` | 최대 응답 토큰 수 |
| `{{lastGenerationType}}` | `{{last_generation_type}}` | 마지막 생성 유형(`normal`, `continue`, `regenerate` 등) |
| `{{hasExtension::name}}` | `{{has_extension}}` | `"true"` / `"false"` — 해당 이름의 확장 기능이 활성화되어 있는지 여부 |
| `{{userColorMode}}` | `{{user_color_mode}}`, `{{colorMode}}`, `{{color_mode}}` | 사용자의 색상 구성(`dark`, `light`, `system`) |

### 프롬프트 블록 배치

이 읽기 전용 매크로는 현재 렌더링 중인 프리셋 블록의 **실제 적용 배치**를 보고합니다. 블록이 [배치 선택기](prompt-variables.md#placement-selector)를 사용하면 사용자가 저장한 드롭다운 선택을 반영하며, 아니면 블록의 일반 설정을 반영합니다.

| 매크로 | 별칭 | 반환값 |
|-------|---------|---------|
| `{{promptBlockRole}}` | `{{blockRole}}`, `{{prompt_block_role}}` | 현재 블록 역할: `system`, `user`, `assistant`, `user_append`, `assistant_append` |
| `{{promptBlockPosition}}` | `{{blockPosition}}`, `{{prompt_block_position}}` | 현재 블록 위치: `pre_history`, `post_history`, `in_history` |
| `{{promptBlockDepth}}` | `{{blockDepth}}`, `{{prompt_block_depth}}` | 현재 블록 깊이를 숫자로 반환(`0` 포함) |

자유 형식 매크로 미리보기처럼 프리셋 블록 렌더링 밖에서는 빈 문자열로 해석됩니다. 배치만 보고하며 블록을 이동하거나 수정할 수는 없습니다.

**예시 — 배치에 맞게 문구 조정:**

```
{{if::{{promptBlockPosition}} == in_history}}
This is an in-history reminder. Treat it as context attached near the conversation.
{{else}}
This is a top-level instruction block.
{{/if}}

{{if::{{promptBlockRole}} == system}}
Follow these instructions at the system level.
{{/if}}
```

---

## 추론 / 사고 과정

확장 사고를 지원하는 모델(DeepSeek, Claude, o1)을 위한 매크로입니다.

| 매크로 | 설명 | 인수 |
|-------|-------------|------|
| `{{reasoningPrefix}}` | 추론 블록의 여는 태그 | 선택 사항: `{{reasoningPrefix::raw}}`로 주변 줄바꿈 제거 |
| `{{reasoningSuffix}}` | 추론 블록의 닫는 태그 | 선택 사항: `{{reasoningSuffix::raw}}`로 주변 줄바꿈 제거 |

**예시:**

```
{{reasoningPrefix}}
Think step by step about what {{char}} would do next.
{{reasoningSuffix}}
```

---

## <a id="memory"></a>기억

Lumiverse의 기억 시스템에서 제공하는 장기 기억 및 검색 매크로입니다.

### 장기 기억

| 매크로 | 별칭 | 반환값 | 인수 |
|-------|---------|---------|------|
| `{{memories}}` | `{{longTermMemory}}`, `{{chatMemory}}`, `{{ltm}}` | 헤더와 서식이 적용된 기억 청크 | 선택 사항: `{{memories::count}}`로 청크 수 재정의 |
| `{{memoriesActive}}` | — | `"yes"` / `"no"` — 기억 검색 여부(조건 사용 가능) | — |
| `{{memoriesCount}}` | — | 검색된 기억 청크 수 | — |
| `{{memoriesRaw}}` | — | 헤더 템플릿 없이 청크 템플릿과 청크 구분자를 적용한 청크 | 선택 사항: `{{memoriesRaw::count}}`로 청크 수 제한 |

**설정 → 고급 → 장기 채팅 기억**에서 채팅 기억을 구성하고 **설정 → 임베딩**에서 **채팅 메시지 벡터화**를 켜세요. Cortex는 선택 사항입니다. 사용 가능하면 `{{memories}}`는 통합 Cortex 컨텍스트를 반환할 수 있으며, 그래프 컨텍스트가 있어도 `{{memoriesCount}}`는 0일 수 있습니다. 개수 인수는 이미 검색된 청크를 제한하며 새 검색을 실행하지 않습니다. 주입 전략과 서식은 [장기 기억](../chatting/memory.md)을 보세요.

### 자료 저장소 검색

| 매크로 | 별칭 | 반환값 | 인수 |
|-------|---------|---------|------|
| `{{databank}}` | `{{databankMemory}}`, `{{documents}}`, `{{knowledgeBank}}` | 출처 헤더와 서식이 적용된 자료 저장소 청크 | 선택 사항: `{{databank::count}}`로 청크 수 재정의 |
| `{{databankActive}}` | — | `"yes"` / `"no"` — 자료 저장소 검색이 청크를 반환했는지 여부 | — |
| `{{databankCount}}` | — | 검색된 자료 저장소 청크 수 | — |
| `{{databankRaw}}` | — | 바깥 헤더가 없는 원시 자료 저장소 청크 | 선택 사항: `{{databankRaw::count}}`로 청크 수 재정의 |

### Memory Cortex

| 매크로 | 반환값 | 인수 |
|-------|---------|------|
| `{{entities}}` | 개체 이름, 유형, 상태, 설명, 사실 | 선택 사항: `{{entities::count}}`로 개체 수 제한 |
| `{{entityFacts::name}}` | 지정한 이름의 개체 하나에 대한 사실 | 개체 이름 |
| `{{relationships}}` | 현재 장면의 활성 관계 연결, 개체 설명과 사실 제외 | — |
| `{{arc}}` | 현재 서사 아크 요약 | — |
| `{{memorySalience}}` | 검색된 기억 중 중요도이 가장 높은 것 | — |
| `{{cortexActive}}` | `"yes"` / `"no"` — Memory Cortex가 결과를 반환했는지 여부 | — |
| `{{entityCount}}` | 컨텍스트의 활성 개체 수 | — |
| `{{characterColors}}` | 캐릭터의 대사 / 생각 / 서술 색상 지침 | — |

Cortex 매크로는 저장된 모든 기록이 아니라 이 프롬프트에서 사용 가능한 Cortex 컨텍스트를 읽습니다. `{{cortexActive}}`는 전체 스위치가 아닌 내용 사용 가능 여부를 보고하며, `{{entityFacts::name}}`는 검색된 개체 안에서 찾습니다. 기억 내용 매크로는 배치 위치를 지정하고 통합 자동 폴백을 억제합니다. 감싼 조건이 거짓으로 해석되어도 같습니다. 통합 회상에는 `{{memories}}`를, 사용자 지정 구성에는 개별 매크로를 쓰세요. 둘을 함께 쓰면 내용이 반복될 수 있습니다. [Memory Cortex](../chatting/memory-cortex.md#put-cortex-in-the-prompt)를 참고하세요.

---

## <a id="lumia-council"></a>Lumia와 협의회

협의회 숙의 시스템과 Lumia 페르소나를 위한 매크로입니다. 관련 시스템이 켜져 있을 때만 내용으로 해석됩니다.

### Lumia 정체성

| 매크로 | 설명 | 인수 |
|-------|-------------|------|
| `{{randomLumia}}` | 모든 팩에서 무작위 Lumia 선택(생성마다 캐시) | 선택 사항: `{{randomLumia::name}}`, `::phys`, `::pers`, `::behav` |
| `{{lumiaDef}}` | 선택한 Lumia 정의 — 협의회(여러 구성원)와 키메라(융합) 모드에 맞게 조정 | 선택 사항: `{{lumiaDef::len}}`으로 개수 조회 |
| `{{lumiaBehavior}}` | 선택한 모든 행동 특성 | 선택 사항: `{{lumiaBehavior::len}}`으로 개수 조회 |
| `{{lumiaPersonality}}` | 선택한 모든 성격 특성 | 선택 사항: `{{lumiaPersonality::len}}`으로 개수 조회 |
| `{{lumiaQuirks}}` | 모드에 맞춘 헤더가 붙은 행동 특징 | — |
| `{{lumiaSelf::N}}` | 자기 지칭 대명사: `1`=my/our, `2`=mine/ours, `3`=me/us, `4`=I/we | 필수: `1`, `2`, `3`, `4` 중 하나 |

별칭: `{{lumiaCouncilQuirks}}`는 `{{lumiaQuirks}}`

### 협의회 상태(조건 사용 가능)

| 매크로 | 반환값 |
|-------|---------|
| `{{lumiaCouncilModeActive}}` | `"yes"` / `"no"` — 협의회 모드가 켜져 있는지 여부 |
| `{{lumiaCouncilToolsActive}}` | `"yes"` / `"no"` — 이번 생성에서 협의회 도구를 실행했는지 여부 |

### 협의회 내용

| 매크로 | 설명 | 인수 |
|-------|-------------|------|
| `{{lumiaCouncilInst}}` | 구성원 이름이 포함된 협의회 상호작용 방식 프롬프트 | — |
| `{{lumiaCouncilDeliberation}}` | 전체 도구 결과와 숙의 지침 | — |
| `{{loomCouncilResult::var}}` | 이름으로 지정한 특정 도구 결과 변수 | 필수: 변수 이름 |
| `{{lumiaCouncilToolsList}}` | 담당 구성원이 표시된 도구 이름 | — |
| `{{lumiaStateSynthesis}}` | 협의회 의견 표명 / 상태 종합 프롬프트 | — |
| `{{lumiaMessageCount}}` | 채팅 메시지 수(`messageCount`의 별칭) | — |

### OOC(캐릭터 밖 발언)

| 매크로 | 설명 |
|-------|-------------|
| `{{lumiaOOC}}` | OOC 논평 프롬프트 — 일반, 협의회, IRC 모드에 맞게 조정 |
| `{{lumiaOOCErotic}}` | Mirror & Synapse 성애적 OOC 프롬프트 |
| `{{lumiaOOCEroticBleed}}` | Narrative Rupture 서사 도중 OOC 프롬프트 |
| `{{lumiaOOCTrigger}}` | OOC 트리거 카운트다운 또는 활성화 메시지 |

---

## MCP

| 매크로 | 설명 |
|-------|-------------|
| `{{mcpTools}}` | 이번 생성에서 호출 가능한 MCP 함수 이름과 설명 |
| `{{mcpToolsActive}}` | `"yes"` / `"no"` — MCP 도구 사용 가능 여부 |

프리셋 블록에 `{{mcpTools}}`를 넣어 역할, 위치, 깊이를 선택하세요. 네이티브 함수 정의는 모델 요청과 함께 자동 전송됩니다. **설정 → MCP 서버**에서 서버를 연결하고 활성 프리셋에서 **함수 호출 활성화**를 켜세요. 함수 호출이 꺼져 있거나 대리 작성 생성이면 이 매크로는 빈 텍스트 / `"no"`를 반환합니다.

---

## Loom

Loom 서사 시스템을 위한 매크로입니다.

### Loom 콘텐츠

| 매크로 | 설명 | 인수 |
|-------|-------------|------|
| `{{loomStyle}}` | 선택한 Loom 서사 스타일 내용 | 선택 사항: `{{loomStyle::len}}`으로 개수 조회 |
| `{{loomUtils}}` | 선택한 Loom 유틸리티 프롬프트 | 선택 사항: `{{loomUtils::len}}`으로 개수 조회 |
| `{{loomRetrofits}}` | 선택한 Loom 개조 프롬프트 | 선택 사항: `{{loomRetrofits::len}}`으로 개수 조회 |
| `{{loomSummary}}` | Loom 요약으로 저장한 채팅 요약 | — |
| `{{loomSummaryPrompt}}` | 요약 지시 프롬프트(5개 영역 구조) | — |

### Loom 대화 별칭

| 매크로 | 같은 매크로 |
|-------|---------|
| `{{loomLastUserMessage}}` | `{{lastUserMessage}}` |
| `{{loomLastMessageName}}` | `{{lastMessageName}}` |
| `{{loomLastCharMessage}}` | `{{lastCharMessage}}` |

### Sovereign Hand

| 매크로 | 설명 |
|-------|-------------|
| `{{loomSovHandActive}}` | `"yes"` / `"no"` — 조건 사용 가능 |
| `{{loomSovHand}}` | Sovereign Hand 공동 창작 프롬프트 전체 |
| `{{loomContinuePrompt}}` | Sovereign Hand 활성 시 이어쓰기 지침 |

---

## 조건에 사용할 수 있는 매크로

다음 매크로는 `"yes"` / `"no"` 또는 `"true"` / 빈 값처럼 조건에 적합한 참/거짓 값을 반환하며 `{{if}}`와 함께 사용하도록 설계되었습니다.

| 매크로 | 참인 경우 |
|-------|-----------|
| `{{isGroupChat}}` | 채팅에 캐릭터가 여러 명 있음 |
| `{{isNarrator}}` | 활성 페르소나가 서술자로 지정됨 |
| `{{isMultiplayer}}` | 채팅이 멀티플레이어 방임 |
| `{{lumiaCouncilModeActive}}` | 협의회 모드가 켜짐 |
| `{{lumiaCouncilToolsActive}}` | 이번 생성에서 협의회 도구가 실행됨 |
| `{{loomSovHandActive}}` | Sovereign Hand 모드가 켜짐 |
| `{{memoriesActive}}` | 기억이 검색됨 |
| `{{databankActive}}` | 자료 저장소 검색이 청크를 반환함 |
| `{{cortexActive}}` | Memory Cortex가 결과를 반환함 |
| `{{hasvar::key}}` | 로컬 변수가 존재함 |
| `{{haschatvar::key}}` | 채팅 영구 저장 변수가 존재함 |
| `{{hasgvar::key}}` | 전역 변수가 존재함 |
| `{{hasvarkey::key::path}}` | 로컬 JSON 변수에 경로가 존재함 |
| `{{haschatvarkey::key::path}}` | 채팅 영구 저장 JSON 변수에 경로가 존재함 |
| `{{hasgvarkey::key::path}}` | 전역 JSON 변수에 경로가 존재함 |
| `{{jsonHas::json::path}}` | JSON에 경로가 존재함 |
| `{{hasPromptVar::name}}` | 프롬프트 변수를 사용할 수 있음 |
| `{{hasTag::name}}` | 캐릭터에 해당 태그가 있음(대소문자 구분 없음) |
| `{{var::name::ison::keyA,keyB}}` | 다중 선택 프롬프트 변수에서 나열한 모든 옵션 키가 선택됨 |
| `{{regexInstalled::id}}` | 해당 ID의 정규식 스크립트가 설치되고 켜져 있음 |
| `{{and::a::b}}` | 모든 인수가 참 |
| `{{or::a::b}}` | 인수 하나라도 참 |
| `{{not::value}}` | 값이 거짓 |
| `{{eq::a::b}}` / `{{gt}}` / `{{lt}}` / 등 | 비교 결과가 참 |
| `{{includes::list::item}}` | 목록에 항목이 포함됨 |
| `{{some::list::var}}…{{/some}}` | 목록 항목 중 하나라도 조건을 만족함 |
| `{{every::list::var}}…{{/every}}` | 모든 목록 항목이 조건을 만족함 |

**사용법:**

```
{{if::{{lumiaCouncilModeActive}}}}
Council deliberation results:
{{lumiaCouncilDeliberation}}
{{/if}}

{{if::{{and::{{hasTag::fantasy}}::{{gt::{{messageCount}}::5}}}}}}
The adventure is well underway.
{{/if}}
```

---

## 프리셋 제작자를 위한 팁

!!! tip "모의 실행을 꾸준히 사용하세요"
    블록에 매크로를 추가한 뒤에는 항상 모의 실행으로 올바르게 해석되는지 확인하세요. 모든 매크로가 확장된 완전한 프롬프트를 볼 수 있습니다.

!!! tip "중복을 피하세요"
    `char_description` 블록 같은 구조 마커를 쓰면 `{{description}}` 매크로는 이미 처리됩니다. 둘 다 넣으면 같은 내용이 두 번 나오므로 중복 삽입하지 마세요.

!!! tip "조건부 블록으로 토큰을 절약하세요"
    협의회 전용 내용을 `{{if::{{lumiaCouncilModeActive}}}}`로 감싸면 협의회가 켜졌을 때만 나타납니다. 그룹 채팅 내용도 `{{if::{{isGroupChat}}}}`로 감싸세요. 프롬프트를 간결하게 유지할 수 있습니다.

!!! tip "변수로 상태 추적하기"
    메시지 사이에 유지할 이야기 상태에는 **`@` 변수**를 쓰세요: `{{@hp = 100}}`, `{{@turn++}}`, `{{@quest_stage = 2}}`. 생성 뒤 자동 저장됩니다. 한 번의 평가 안에서 임시 계산을 하려면 `.` 변수를 쓰세요. 전역 변수(`{{$var}}`)는 모든 채팅에서 유지됩니다.

!!! tip "`{{default}}`로 흔한 if/else 패턴 대체"
    `{{if::{{hasvar::title}}}}{{.title}}{{else}}Stranger{{/if}}` 대신 `{{default::{{.title}}::Stranger}}`라고만 쓰세요. 더 간결하고 짧습니다.

!!! tip "여러 분기에는 `{{switch}}`"
    if/else를 중첩하는 대신 `{{switch::{{.mood}}::happy::cheerful tone::sad::somber tone::neutral tone}}`를 사용하세요.

!!! tip "목록에 `{{foreach}}` 적용"
    `{{players}}`, `{{group}}`, 직접 만든 `{{.var}}`처럼 쉼표 구분 목록을 반환하는 매크로는 `{{foreach}}`에 바로 넣을 수 있습니다: `{{foreach::{{players}}::p}}{{.p_number}}. {{.p}}{{newline}}{{/foreach}}`. 멀티플레이어 전용 내용은 `{{if::{{isMultiplayer}}}}`로 감싸 개인 채팅에서 제외하세요.

!!! tip "반복 전에 목록을 정리하세요"
    `{{sort}}`, `{{unique}}`, `{{filter}}`, `{{slice}}`, `{{take}}`는 모두 목록을 반환하므로 연결할 수 있습니다. `{{foreach::{{unique::{{sort::{{group}}}}}}::name}}…{{/foreach}}`는 정렬하고 중복을 제거한 명단을 순회합니다. 반복 없이 목록에 조건을 걸려면 `{{count}}` / `{{includes}}` / `{{some}}` / `{{every}}`를 쓰세요.

!!! tip "동적 상태 표"
    접두사가 있는 채팅 변수로 개체별 상태를 추적하세요: `{{@hp_Alice = 100}}`, `{{@hp_Bob = 80}}`. 이름을 하드코딩하지 않고도 표 전체를 표시하거나 집계할 수 있습니다. `{{foreachChatVar::hp_::p}}{{.p}}: {{.p_value}}{{newline}}{{/foreachChatVar}}`는 목록을, `{{sum::{{foreachChatVar::hp_::p}}{{.p_value}},{{/foreachChatVar}}}}`는 합계를 만듭니다. `{{foreachMessage}}`와 조합하면 대화에서 상태를 갱신할 수 있습니다.

!!! tip "조건부 서식에는 `{{wrap}}`"
    `{{wrap}}`는 내용이 비어 있지 않을 때만 출력합니다. `{{wrap::(**::**)::{{.note}}}}`는 메모가 설정되지 않으면 아무것도 출력하지 않아 불필요한 구분자가 남지 않습니다.

!!! tip "동적 계산에는 `{{calc}}`"
    `{{calc::({{.hp}} / {{.maxHp}}) * 100}}`로 `setvar`/`addvar`를 복잡하게 연결하지 않고 체력 백분율을 구할 수 있습니다.

!!! tip "무작위성으로 변화를 주세요"
    프리셋에 `{{pick}}`를 적절히 넣으면 자연스러운 변화를 만들 수 있습니다: `"Write in a {{pick::vivid::poetic::visceral::atmospheric}} style."` 생성마다 다른 단어를 고릅니다.

!!! tip "SillyTavern에서 옮겨 왔나요?"
    Lumiverse는 SillyTavern 형식 문법인 `{{.var}}` 축약 표기, 공백 구분 인수, `{{if .var}}` 조건, `!` 부정을 지원합니다. 기존 프리셋도 최소한의 수정으로 작동할 것입니다. 차이점은 [실행 순서](execution-order.md) 안내서를 보세요.

!!! tip "평가 순서를 고려하세요"
    매크로는 주로 한 번의 깊이 우선 AST 순회로 해석되며 중첩 매크로 출력을 인라인으로 확장하고 예외 상황에는 작은 바깥 재시도 반복을 사용합니다. 상태는 여전히 왼쪽에서 오른쪽으로 흐르므로 뒤쪽 setter가 같은 블록의 앞선 읽기를 소급해서 바꾸지는 못합니다. 전체 설명은 [실행 순서](execution-order.md) 안내서를 보세요.
