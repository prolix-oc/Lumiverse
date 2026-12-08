---
title: 항목 만들기
---

# 항목 만들기

월드북의 각 항목은 조건이 충족될 때 프롬프트에 삽입할 수 있는 정보입니다.

---

## 월드북 만들기

1. **월드북** 패널을 엽니다.
2. **새 월드북**을 클릭합니다.
3. 이름을 지정합니다(예: "손필드 배경", "마법 체계", "NPC 명단").
4. 필요하면 설명을 추가합니다.

---

## 항목 추가

1. 월드북을 엽니다.
2. **새 항목**을 클릭합니다.
3. 주요 필드를 입력합니다.

### 필수 필드

| 필드 | 설명 |
|-------|-------------|
| **키워드** | 이 항목을 활성화하는 단어나 구문(쉼표로 구분) |
| **내용** | 프롬프트에 삽입할 정보 |
| **주석 / 라벨** | 자신을 위한 메모(AI에게 전송되지 않음) |

### 항목 예시

**키워드:** `Thornfield, castle, the keep`

**내용:**
```
Thornfield Castle is a crumbling medieval fortress perched on a cliff
overlooking the Ashenmere. Its east tower collapsed decades ago and is
now overgrown with ivy. The great hall still stands but the roof leaks.
Lord Maren rules from here with his small household guard of twelve.
The castle's dungeons are rumored to connect to natural caves beneath
the cliff.
```

**설명:** `Main setting - introduced in Chapter 1`

---

## 좋은 항목 내용 작성하기

### 간결하게 쓰기

활성화된 항목마다 컨텍스트 공간을 차지합니다. 불필요한 문장 없이 중요한 사실을 담아 밀도 있게 작성하세요.

**너무 긴 예:**
> 손필드 성은 정말 웅장한 건축물이지만, 전성기가 지났음이 분명합니다. 서쪽 길에서 다가간다면 가장 먼저 하늘을 배경으로 한 위압적인 윤곽을 보게 될 것입니다...

**더 나은 예:**
> 손필드 성: 애셴미어 위 절벽에 세워진 허물어져 가는 중세 요새. 동쪽 탑 붕괴(현재 담쟁이덩굴로 덮임). 대강당은 온전하나 지붕에 물이 샘. 마렌 영주와 가신 경비병 12명이 다스림. 지하 감옥은 절벽 동굴과 연결됨.

### 구조화된 형식 사용

AI는 구조화된 정보를 잘 처리합니다.

```
[Aria Blackwood]
Race: Half-elf
Role: Court mage of Thornfield
Personality: Brilliant but absent-minded, speaks in riddles
Secret: Knows the castle dungeons lead to an ancient shrine
Relationship to {{char}}: Rival and reluctant ally
```

### 다른 캐릭터 참조

매크로를 사용하면 항목이 상황에 맞게 바뀝니다.

```
{{char}} knows that the Silver Compass always points toward
the nearest ley line. {{user}} has not been told about this artifact yet.
```

---

## 항목 상태

각 항목은 다음 상태 중 하나입니다.

| 상태 | 동작 |
|-------|----------|
| **활성(조건부)** | 키워드가 일치할 때 활성화 |
| **항시 활성** | 키워드와 관계없이 항상 포함 |
| **비활성화** | 포함하지 않음 |

항상 포함해야 하는 중요한 세계 규칙에는 **항시 활성**을 사용하세요. 항목을 삭제하지 않고 잠시 제외하려면 **비활성화**를 사용하세요.

---

## 팁

!!! tip "항목마다 하나의 개념"
    각 항목을 하나의 주제(캐릭터 하나, 장소 하나, 규칙 하나)에 집중하세요. 정확하게 활성화되고 토큰도 효율적으로 사용합니다.

!!! tip "설명 필드를 활용하세요"
    설명은 몇 달 뒤 다시 편집할 때 항목의 용도를 떠올리는 데 도움이 됩니다. 프롬프트에 포함되지 않아 비용도 들지 않습니다.

!!! tip "드라이 런으로 시험하세요"
    드라이 런으로 어떤 항목이 활성화되고 프롬프트의 어디에 나타나는지 확인하세요. 월드북이 의도대로 작동하는지 확인하는 가장 좋은 방법입니다.
