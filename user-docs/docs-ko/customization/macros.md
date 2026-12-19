---
title: 매크로
---

# 매크로

매크로는 `{{macro_name}}` 형태로 작성하며 프롬프트 조립 중 동적인 내용으로 바뀌는 템플릿 변수입니다. 프리셋 블록, 프롬프트 텍스트 필드, 채팅 메시지, 포함된 월드북 내용에서 사용할 수 있습니다.

**전체 매크로 참고 문서는 [프리셋 > 매크로 참고](../presets/macros-reference.md)를 보세요.**

**매크로 평가 방식과 실행 순서는 [프리셋 > 실행 순서](../presets/execution-order.md)를 보세요.**

---

## 간단한 예시

```
You are {{char}}, a character described as: {{description}}
You are speaking with {{user}}.
Current time: {{time}} on {{weekday}}.
```

프롬프트 조립 중 각 매크로가 현재 값으로 바뀝니다.

```
You are Aria, a character described as: A curious adventurer...
You are speaking with Alex.
Current time: 14:30 on Wednesday.
```

---

## 매크로를 사용할 수 있는 곳

- **프리셋 블록** — 주된 사용처입니다. 매크로로 프리셋을 동적으로 만듭니다.
- **월드북 항목** — 활성 항목의 내용과 아웃렛을 프롬프트에 삽입할 때 매크로를 평가합니다.
- **가이드 생성** 내용
- **작가 메모** 내용
- **채팅 메시지** — 조립 중 각 메시지의 매크로를 평가합니다.

---

## 주요 범주

| 범주 | 예시 | 전체 목록 |
|------|------|-----------|
| **이름** | `{{user}}`, `{{char}}`, `{{group}}` | [정체성 매크로](../presets/macros-reference.md#identity-names) |
| **캐릭터 데이터** | `{{description}}`, `{{personality}}`, `{{scenario}}`, `{{charTags}}`, `{{hasTag}}` | [캐릭터 매크로](../presets/macros-reference.md#character-data) |
| **채팅 상태** | `{{lastMessage}}`, `{{messageCount}}`, `{{messageAt::0}}` | [채팅 매크로](../presets/macros-reference.md#chat-conversation) |
| **문자열** | `{{upper}}`, `{{replace}}`, `{{len}}`, `{{split}}` | [문자열 매크로](../presets/macros-reference.md#string-manipulation) |
| **수학** | `{{calc::2+3}}`, `{{clamp}}`, `{{min}}`, `{{max}}` | [수학 매크로](../presets/macros-reference.md#math) |
| **논리** | `{{switch}}`, `{{case}}`, `{{default}}`, `{{and}}`, `{{not}}`, `{{matches}}` | [논리 매크로](../presets/macros-reference.md#logic-comparisons) |
| **무작위** | `{{random::1::100}}`, `{{random::a, b, c}}`, `{{pick::a, b, c}}`, `{{roll::2d6}}` | [무작위 매크로](../presets/macros-reference.md#random-entropy) |
| **변수** | `{{.var}}` (로컬), `{{@var}}` (채팅에 영구 저장), `{{$var}}` (전역) | [변수 매크로](../presets/macros-reference.md#variables) |
| **JSON** | `{{jsonGet}}`, `{{jsonSet}}`, `{{jsonBlock}}`, `{{getchatvarkey::state::party[0].hp}}` | [JSON 매크로](../presets/macros-reference.md#json) |
| **프롬프트 변수** | `{{var::tone}}`, `{{varDefault::tone}}` | [프롬프트 변수 매크로](../presets/macros-reference.md#prompt-variables-preset-inputs) |
| **조건문** | `{{if .var == 5}}...{{elseif::...}}...{{else}}...{{/if}}`, `{{unless}}` | [핵심 매크로](../presets/macros-reference.md#core-macros) |
| **메모리와 검색** | `{{memories}}`, `{{databank}}`, `{{entities}}` | [메모리 매크로](../presets/macros-reference.md#memory) |
| **서식** | `{{bullets}}`, `{{numbered}}` | [서식 매크로](../presets/macros-reference.md#formatting) |
| **협의회와 Lumia** | `{{lumiaCouncilDeliberation}}`, `{{loomStyle}}` | [협의회 매크로](../presets/macros-reference.md#lumia-council) |

Lumiverse는 약 20개 범주에 걸쳐 **180개 이상의 내장 매크로**를 제공합니다. 전체 목록은 [전체 참고 문서](../presets/macros-reference.md)를 보세요.
