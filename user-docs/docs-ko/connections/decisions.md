# 의사결정 모델

의사결정 모델은 텍스트나 JSON에 관한 구조화된 질문에 답합니다. 선택지를 고르거나, 순서가 있는 평가 기준에 따라 점수를 매기거나, “예”일 확률을 추정합니다. Spindle 확장 기능은 이 답을 라우팅, 장면 전환 등 여러 기능에 사용할 수 있습니다.

## 연결 추가하기

1. **연결 → 의사결정 모델**을 엽니다.
2. **새 연결**을 선택하고 이름을 붙입니다.
3. **OpenRouter**, **NanoGPT**, **TypeSafe**, **Inception**, **NVIDIA NIM**, **Google Gemini**, **OpenAI** 중 하나를 선택합니다. 제공자의 API 키를 입력하거나, 제공자의 기본 API URL에서 **OpenRouter로 로그인** / **NanoGPT로 로그인**을 사용할 수 있습니다.
4. 모델 선택기에서 모델을 고르거나 정확한 ID를 입력합니다. OpenRouter는 `~typesafe/jev-latest`, NanoGPT는 `typesafe/jev-latest`, TypeSafe는 `jev-latest`, Inception은 `mercury-decide`, NVIDIA NIM은 `nvidia/nemotron-3.5-decision-8b`를 제안합니다. Gemini와 OpenAI의 기본 모델은 아래에서 확인할 수 있습니다.
5. 확장 기능이 연결을 명시적으로 선택하지 않을 때 이 연결을 사용하게 하려면 **기본값으로 설정**을 켠 뒤 저장하거나 로그인합니다. 로그인은 사용자가 승인한 뒤 연결을 만들고 키를 안전하게 저장합니다. 승인 전에 취소하면 연결을 만들지 않습니다.

기존 OpenRouter 또는 NanoGPT 연결의 키를 바꾸려면 연결을 편집하고 **로그인**을 사용하세요. 제공자나 API URL 변경 사항을 먼저 저장하세요. 로그인한 뒤에는 연결의 다른 편집 내용도 저장하세요.

API URL을 비워 두면 제공자의 기본값을 사용합니다. 사용자 지정 URL은 `https://proxy.example/v1`처럼 버전이 포함된 기본 URL이어야 합니다. 제공자나 엔드포인트를 바꾸면 대체 키를 입력하지 않는 한 이전 자격 증명이 지워집니다. **저장된 API 키 제거**로 저장된 키를 명시적으로 지울 수 있습니다.

저장된 모델 ID는 제공자의 모델 선택기에 더 이상 나타나지 않아도 사용할 수 있습니다. 채팅 모델 연결과 별개로 연결을 복제하거나 순서를 바꾸고, 편집하거나 삭제할 수 있습니다.

Inception은 Inception API 키와 자체 `/v1/decisions` 엔드포인트를 사용합니다. 모델 선택기에는 `decisions` 엔드포인트 지원을 선언한 카탈로그 항목이 표시되며 Mercury 채팅 모델은 제외됩니다. Lumiverse는 Choice, Score, Noul 질문을 지원합니다. image-assets와 Box API는 TypeSafe 전용입니다.

NVIDIA NIM은 `/v1/systemone`을 사용하며, 카탈로그에서 이 엔드포인트를 지원하는 모델을 표시합니다. 무료 Nemotron 3.5 Decision 8B 개발자 프리뷰를 사용하려면 API URL을 비워 두세요. 프리뷰 접근 권한이 있는 키가 필요하며 NVIDIA의 요청 빈도 제한이 적용됩니다. API 키는 [NVIDIA Build 모델 페이지](https://build.nvidia.com/nvidia/nemotron-3.5-decision-8b)에서 발급받을 수 있습니다.

**Google Gemini**는 Google AI Studio API 키와 Gemini Decisions API를 사용합니다. Lumiverse는 `gemini-decision-2`를 추천하며 `gemini-decision-1`도 지원합니다. Gemini 엔드포인트를 제공하는 사용자 지정 프록시를 쓰는 경우 `https://proxy.example/v1beta`처럼 기본 URL을 입력하세요. [Gemini Decisions API 가이드](https://aistudio.google.com/docs/decisions-api)를 참고하세요.

**OpenAI**는 OpenAI API 키를 사용하며 Decisions API의 추천 모델은 `gpt-6-luna`입니다. [OpenAI Decisions API 가이드](https://developers.openai.com/api/docs/guides/decisions)를 참고하세요.

## 연결 확인하기

**연결 테스트**는 제공자의 모델 카탈로그에 접근할 수 있는지 확인합니다. NanoGPT와 NVIDIA NIM처럼 공개 카탈로그를 제공하는 경우, API 키로 선택한 모델을 사용할 수 있는지 확인하려면 **샘플 의사결정 실행**을 사용하세요.

**샘플 의사결정 실행(제공자 크레딧 사용)**은 저장된 모델에 작은 평가를 보냅니다. 선택한 모델이 Decision 프로토콜을 받는지 확인하는 과정입니다. Together의 Tev1처럼 다른 프로토콜이 필요한 모델은 선택기에서 제외됩니다.

## Memory Cortex 후보 검토

후보 검토는 선택 기능이며 기본적으로 꺼져 있습니다. 사용하려면 **Memory Cortex → 후보 검토 → 메모리 후보 검토**를 켜고 **의사결정 모델**을 선택한 뒤 의사결정 연결을 지정하세요.

**검토자 입력 한도(토큰)**를 배포한 서버의 실제 한도에 맞추세요. 별도의 질문 토큰 한도도 고려해야 합니다. 기본값은 16,384입니다. Cortex는 토크나이저 차이를 위한 여유를 남기고 후보를 작은 배치로 나눕니다. 서버가 계속 컨텍스트 초과를 보고하면 더 작은 그룹으로 재시도합니다. 각 그룹은 전체 구절과 후보의 근거 및 정규 대상을 유지합니다. 후보 하나도 들어가지 못하면 해당 청크를 대기 상태로 남기고, 메모리 청크 크기를 줄이거나 서버의 컨텍스트 창과 검토자 입력 한도를 늘리도록 안내합니다.

Jev 호환 엔드포인트는 호스팅된 모델이나 모델 카탈로그와 다른 컨텍스트 한도를 적용할 수 있습니다. 양자화, 모델 이름, 광고된 컨텍스트 창이 모든 요청의 한도를 결정한다고 가정하지 말고 실제 엔드포인트를 확인하세요.

## 확장 기능에서 사용하기

확장 기능이 이 연결을 조회하거나 사용하게 하려면 확장 기능 패널에서 **Decisions** 권한을 부여하세요. 확장 기능은 API 키를 받지 않고 결과만 받습니다. 이 릴리스는 텍스트와 JSON 입력을 지원합니다. 확률과 신뢰도를 동작에 어떻게 반영할지는 각 확장 기능이 결정합니다.
