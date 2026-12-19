---
title: 프리셋 이해하기
---

# 프리셋 이해하기

이 안내서는 프리셋이 동작하는 원리를 설명합니다. 이를 바탕으로 프리셋을 자신 있게 만들고 조정할 수 있습니다.

---

## 프롬프트 조립 과정

메시지를 보내면 Lumiverse는 채팅 기록만 AI에 전달하지 않습니다. 여러 출처에서 구조화된 **프롬프트**를 조립합니다.

```
┌─────────────────────────────┐
│  Preset Blocks (in order)   │
│  ├── System Prompt          │
│  ├── Character Description  │
│  ├── Personality            │
│  ├── Scenario               │
│  ├── Persona                │
│  ├── World Info (before)    │
│  ├── Chat History           │
│  ├── World Info (after)     │
│  ├── Author's Note          │
│  └── Custom Blocks...       │
├─────────────────────────────┤
│  Sampler Parameters         │
│  (temperature, top_p, etc.) │
└─────────────────────────────┘
```

프리셋의 각 블록은 켜거나 끄고, 순서를 바꾸고, 내용을 조정할 수 있습니다. 따라서 프롬프트의 모든 부분을 세밀하게 제어할 수 있습니다.

---

## 프리셋 구성 요소

### 프롬프트 순서(블록)

`prompt_order`는 프롬프트에 넣을 내용과 순서를 정하는 블록 목록입니다. 각 블록에는 다음 항목이 있습니다.

- **이름** — 블록의 이름
- **내용** — 삽입할 텍스트나 매크로
- **역할** — `system`, `user`, `assistant` 중 메시지 역할
- **활성화됨** — 블록의 활성 여부
- **위치** — 채팅 기록을 기준으로 한 배치 위치

### 프롬프트(이름이 있는 텍스트 블록)

`prompts` 맵에는 기본 시스템 프롬프트, 이어쓰기 지시, 대리 작성 지침 등 프리셋에서 사용하는 이름 있는 텍스트가 저장됩니다.

### 매개변수

AI가 *어떻게* 생성할지(창의성, 무작위성, 길이) 제어하는 샘플러 설정입니다.

### 메타데이터

완성 설정, 샘플러 재정의, 동작 플래그 등의 추가 구성입니다.

---

## 블록이 프롬프트가 되는 과정

조립 중 Lumiverse는 블록 목록을 순서대로 처리합니다.

1. **마커 블록**(`char_description`, `scenario`, `persona` 등)을 해당 캐릭터/페르소나 데이터로 바꿉니다.
2. **내용 블록**의 텍스트에 매크로 해석기를 적용합니다(`{{char}}`, `{{user}}` 등을 치환).
3. **월드 정보 블록**에 활성화된 로어북 항목을 채웁니다.
4. **채팅 기록**에 모든 대화 메시지를 삽입합니다.
5. **특수 블록**(작가 노트, 이어쓰기 지시)을 설정한 깊이에 삽입합니다.

이렇게 완성된 메시지 목록이 정해진 순서대로 AI에 전송됩니다.

---

## 프리셋의 매크로

블록에는 동적 내용으로 바뀌는 템플릿 변수인 **매크로**를 넣을 수 있습니다. 예를 들면 다음과 같습니다.

```
You are {{char}}, a {{personality}} character in the following scenario:
{{scenario}}

The user's name is {{user}}.
{{persona}}
```

이 내용은 다음과 같이 바뀝니다.

```
You are Aria, a curious and adventurous character in the following scenario:
A bustling market square in a medieval fantasy city...

The user's name is Alex.
Alex is a 28-year-old freelance photographer...
```

전체 참고 자료는 [매크로 안내서](../customization/macros.md)를 보세요.

---

## 폴백 동작

연결에 프리셋이 지정되지 않았거나 프리셋에 블록이 없으면 Lumiverse는 단순 모드로 폴백합니다. 채팅 메시지를 `{role, content}` 쌍으로 직접 변환하여 그대로 전송합니다. 대화는 가능하지만 월드 정보, 매크로, 작가 노트 같은 고급 기능은 모두 사용할 수 없습니다.

---

## 연결에 프리셋 지정하기

각 연결에는 필요에 따라 프리셋을 지정할 수 있습니다. 그 연결로 생성하면 지정된 프리셋을 사용해 조립합니다. 연결과 별개로 프리셋만 바꿀 수도 있습니다.
