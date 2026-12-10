---
title: 설정과 프로바이더
---

# 설정과 프로바이더

이미지 생성은 LLM 연결과 별개인 자체 연결 프로필을 사용합니다. 원하는 만큼 만들어 채팅별로 전환할 수 있습니다.

---

## 이미지 생성 연결 만들기

1. **설정 → 연결**을 엽니다(또는 **이미지 생성** 패널에서 연결 선택기를 클릭합니다).
2. 새 연결을 추가하고 **프로바이더**를 선택합니다.
3. 해당 프로바이더의 필수 필드(URL, API 키 등)를 입력합니다.
4. **테스트**로 연결을 검증합니다.
5. **모델** 또는 모델 선택기의 새로고침 버튼으로 사용 가능한 모델 목록을 채웁니다. 프로바이더가 지원하면 실시간 조회하고, 아니면 준비된 정적 목록을 사용합니다.
6. 필요하면 **기본 매개변수**(해상도, 스텝 수, CFG, 샘플러 등)를 설정합니다. 연결에 저장되며 이 연결을 사용하는 모든 생성에 적용됩니다.
7. 저장합니다.

연결을 복제해 다른 프리셋을 유지할 수 있습니다. 예를 들어 같은 서버를 가리키되 기본 매개변수가 다른 SwarmUI 연결 두 개를 만들 수 있습니다.

!!! tip "API 키는 저장 시 암호화됩니다"
    키는 Lumiverse 신원 보관소에 AES-256-GCM으로 저장됩니다. 데이터 내보내기 시 [API 키 복호화 티켓](../data-portability/api-keys-and-tickets.md)을 선택하지 않는 한 인스턴스 밖으로 나가지 않습니다.

---

## 생성 설정

연결은 **이미지 생성** 서랍에서 선택합니다. 자세한 제어는 **생성 구성…**을 여세요.

- **생성**에는 프로바이더의 주요 매개변수, 접힌 **모델 재정의**, ComfyUI 워크플로 상태와 사용자 지정 매핑 필드가 있습니다. 개별 모델 구성 요소를 바꾸려면 **모델 재정의**를 펼치세요.
- **소스**는 연결이 참조 이미지, 원본 이미지 또는 소스 관련 스키마 매개변수를 지원하면 나타납니다. 최대 14개의 참조 이미지를 업로드하거나 제거하고, 지원되는 경우 캐릭터/페르소나 아바타를 포함할 수 있습니다. 참조는 선택한 연결에 저장됩니다.
- **자동화**에는 장면 민감도, 컨텍스트 제한, 이미지 재활용, 갤러리 동작과 출력이 배경으로 설정인 경우 배경 표시가 있습니다.
- **고급**에는 고급 매개변수, 추가 프로바이더 그룹, 두 가지 생성 제한 시간이 있습니다.

필드는 선택한 프로바이더의 기능 스키마를 따릅니다. 연결을 바꾸면 사용 가능한 제어 항목이 갱신됩니다. 파서 설정은 **프롬프트 스튜디오**, LoRA 레이어는 **LoRA 스튜디오**에 있습니다.

## 프로바이더별 설정

### ComfyUI(로컬)

1. Lumiverse에서 접근할 수 있는 ComfyUI 서버를 실행합니다(기본값 `http://localhost:8188`).
2. Lumiverse에 ComfyUI 연결을 만들고 해당 URL을 지정합니다.
3. 워크플로를 가져옵니다. 아래 [ComfyUI 워크플로](#comfyui-workflows)를 보세요.

생성 시 **노출되는 매개변수**: 포지티브 프롬프트, 네거티브 프롬프트, 스텝 수, CFG, 샘플러, 스케줄러, 너비, 높이, 체크포인트 및 매핑한 사용자 지정 필드.

**진행 상황 스트리밍.** ComfyUI는 단계별 진행 상황과 실시간 미리보기를 패널에 보냅니다.

### SwarmUI(로컬)

1. SwarmUI를 실행합니다(기본값 `http://localhost:7801`).
2. SwarmUI 연결을 만듭니다. 세션 토큰은 선택 사항이며 클라이언트가 세션을 자동 갱신합니다(30분마다 만료).
3. 체크포인트를 고릅니다. 모델은 폴더 깊이 10까지 검색하므로 중첩 구조도 지원합니다.

**매개변수:** 너비/높이(64~4096), 스텝 수(1~150), CFG(1~30), 시드(-1은 무작위), 샘플러, 스케줄러, 네거티브 프롬프트 및 VAE와 텍스트 인코더(CLIP-L, CLIP-G, T5-XXL, Qwen, Mistral, Gemma, Llama)의 **구성 요소 재정의**. Lumiverse는 명시한 너비/높이를 항상 따르도록 SwarmUI 화면 비율을 **사용자 지정**으로 강제합니다.

**진행 상황 스트리밍.** ComfyUI처럼 SwarmUI도 진행 상황과 미리보기를 패널로 스트리밍합니다.

### Google Gemini

1. Google AI Studio API 키를 추가합니다.
2. Google에서 모델 목록을 가져와 이미지 지원 모델로 필터링합니다(API를 사용할 수 없으면 정적 목록 사용).
3. **화면 비율**(1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9)과 **이미지 크기**(1K / 2K / 4K)를 고릅니다.

### NovelAI

1. NovelAI API 키를 추가합니다.
2. 6개의 내장 옵션(V4.5 Full / Curated, V4 Full / Curated, Anime V3, Furry V3)에서 모델을 고릅니다. NovelAI에는 모델 목록 엔드포인트가 없습니다.
3. 샘플러(`k_euler_ancestral`, `k_euler`, `k_dpmpp_2m`, `k_dpmpp_2s_ancestral`, `k_dpmpp_sde`, `ddim_v3`), 해상도, 스텝 수(1~50, 기본값 28), 가이던스(1~20, 기본값 5), SMEA / SMEA-DYN 토글을 구성합니다.
4. NovelAI는 서술형 프롬프트 대신 **Danbooru 스타일 태그**를 사용합니다. Lumiverse는 장면 모드에서 태그 프롬프트를 자동 구성하고 **캐릭터와 페르소나 포함**이 켜져 있으면 캐릭터 태그를 포함합니다.

**API URL.** 비워 두면 `https://image.novelai.net`을 사용하며, 프록시의 기본 URL(예: `https://proxy.example`)을 입력할 수도 있습니다. 기존 기본 URL도 계속 작동합니다. 생성 엔드포인트 접미사 없이 기본 URL을 입력하세요.

**비스트리밍 생성.** 프록시가 `/ai/generate-image`만 지원한다면 NovelAI 연결 프로필에서 **비스트리밍 생성 사용**을 켜세요. 확인란이 꺼진 기본 상태에서는 `/ai/generate-image-stream`을 사용합니다. 저장된 프로필에 따라 단일 요청 전에 경로와 페이로드가 정해집니다. 오류가 나도 다른 엔드포인트로 재시도하지 않으며, 확인란을 바꿔도 저장한 기본 URL은 유지됩니다. 이 설정은 채팅, Weaver, Spindle 이미지 생성에 적용됩니다. 두 모드 모두 PNG와 ZIP 이미지 응답을 지원합니다.

**연결 테스트.** **테스트** 버튼은 생성 모드에 관계없이 설정된 기본 URL의 `/user/information`을 확인하며 이미지를 생성하지 않습니다. 테스트가 성공하려면 프록시가 이 경로를 제공해야 합니다.

**디렉터 참조.** NovelAI는 생성당 최대 14개 참조 이미지를 받을 수 있습니다. 현재 캐릭터 및/또는 페르소나 아바타를 자동 포함하거나 직접 이미지를 업로드할 수 있습니다. 각 참조에는 강도, 추출된 정보, 충실도 슬라이더와 참조 유형이 있습니다. 참조는 가장 가까운 지원 캔버스 크기(1024×1536, 1536×1024, 1472×1472)에 맞춰 패딩됩니다.

### NanoGPT

1. NanoGPT API 키를 추가합니다.
2. 모델 목록을 실시간으로 가져오며 정적 폴백도 있습니다(Flux 변형, HiDream, DALL·E 3, Imagen 4, Midjourney, Recraft, SDXL, SD 3.5, Reve 등).
3. 크기(256², 512², 1024²), `numInferenceSteps`, `guidanceScale`, 선택적 `strength`(지원되는 이미지 대 이미지 변환용), `seed`를 구성합니다.

**사용량 표시.** NanoGPT는 OpenRouter처럼 연결 패널에 남은 크레딧/구독 사용량을 표시합니다.

### Pollinations

1. Pollinations API 키를 추가합니다.
2. 모델 목록을 실시간으로 가져오며 정적 폴백도 있습니다(`zimage`, `flux`, `gptimage`, `gptimage-large`, `kontext`, `nanobanana`, `seedream` 변형, `qwen-image`).
3. 너비/높이(256~2048), `quality`(auto / low / medium / high), `enhance`와 `transparent` 토글을 구성합니다. Pollinations는 base-64나 URL을 반환할 수 있으며 Lumiverse는 받은 형태에 맞게 가져옵니다.

### OpenAI

1. OpenAI API 키를 추가합니다.
2. 모델 목록을 실시간으로 가져오며 정적 폴백도 있습니다(`gpt-image-1.5`, `gpt-image-1`, `gpt-image-1-mini`, `chatgpt-image-latest`, `dall-e-3`, `dall-e-2`).
3. 원본이나 참조 이미지가 있으면 `/images/edits`로 요청하고, 없으면 `/images/generations`를 사용합니다.

### 사용자 지정(OpenAI 호환 이미지)

OpenAI Images 요청/응답 형식으로 `POST {base}/images/generations`를 제공하는 호스트를 지정하세요. Together AI, xAI, Venice 호환 엔드포인트, Recraft, DeepInfra, LiteLLM, 리버스 프록시, 자체 호스팅 게이트웨이 등이 가능합니다.

1. **API URL**을 프로바이더의 OpenAI 호환 기본 주소(예: `https://api.together.xyz/v1`)로 설정합니다.
2. API 키를 추가합니다.
3. 모델 ID를 고르거나 입력합니다. `{base}/models`에서 목록을 실시간 조회해 이미지 모델로 추정되는 항목을 필터링하며 정적 폴백은 없습니다.
4. `size`, 선택적 `steps`, `seed`, `negative_prompt`를 설정합니다. 호스트가 이해하지 못하는 필드는 해당 호스트가 무시합니다.

프로바이더가 `data[].url`이나 `data[].b64_json` 중 어느 형식을 반환해도 처리합니다. URL 결과는 즉시 다운로드해 저장하므로 링크가 짧게 유지되어도 이미지가 남습니다.

### Together AI

1. API URL 기본값은 `https://api.together.xyz/v1`입니다. 모델 목록을 실시간으로 가져와 이미지 계열로 필터링하며 정적 FLUX 폴백이 있습니다.
2. `size`(`width`/`height`로 전송) **또는** `aspectRatio`(Schnell / Kontext 모델), `steps`, `seed`를 구성합니다. Together의 인라인 응답 형식은 `response_format: "base64"`이며 네거티브 프롬프트를 허용합니다.
3. 원본 이미지는 `image_url`(FLUX.1 Kontext) 또는 `reference_images`(FLUX.2, Gemini)에 데이터 URL로 보냅니다.

### xAI(Grok Imagine)

1. API URL 기본값은 `https://api.x.ai/v1`입니다.
2. 모델: `grok-imagine-image-2.0`, `grok-imagine-image`.
3. `aspectRatio`와 선택적 `resolution` 등급을 구성하고, `grok-imagine-image-2.0` 생성에서는 `quality`도 지정합니다. 원본 이미지가 있으면 `/images/edits`에 이미지를 base64 데이터 URL로 담은 **JSON**을 전송합니다. 하나면 `image`, 여러 개면 `images[]`를 사용합니다(최대 5개). xAI는 OpenAI SDK의 multipart 편집 호출을 지원하지 않습니다.

### Venice AI

두 가지 연결이 있습니다.

- **Venice AI**는 네이티브 `/image/generate` API를 사용합니다. `negative_prompt`, 명시적 너비/높이 **또는** `aspect_ratio`와 `resolution` 등급(1K / 2K / 4K), `style_preset`(유효한 이름은 `GET /image/styles`에서 조회), `format`, `seed`를 지원합니다. 결과는 base64로 반환됩니다.
- **Venice AI (OpenAI 호환)**는 더 단순한 OpenAI 형식 인터페이스인 `/images/generations`를 사용합니다.

둘 다 기본값은 `https://api.venice.ai/api/v1`입니다.

### Recraft

1. API URL 기본값은 `https://external.api.recraft.ai/v1`입니다.
2. 모델: `recraftv4_1`, `recraftv4`, `recraftv4_pro`, `recraftv3`, `recraftv2`.
3. `size`, 선택적 `style` ID, `seed`를 구성합니다. 결과를 오래 보존하도록 `b64_json`을 요청합니다. 원시 요청 재정의로 벡터(SVG) 및 래스터 하위 엔드포인트를 사용할 수 있습니다.

### DeepInfra

1. API URL 기본값은 `https://api.deepinfra.com/v1/openai`입니다.
2. DeepInfra는 `b64_json`만 반환하므로 `response_format: "b64_json"`을 요청합니다. `size`와 `seed`를 구성하세요. 원시 요청 재정의로 LoRA 어댑터를 사용할 수 있습니다.

### Ideogram

1. API URL 기본값은 `https://api.ideogram.ai`이며 인증에는 `Api-Key` 헤더를 사용합니다.
2. 모델: `ideogram-4-5`, `ideogram-4`, `ideogram-3`, `ideogram-2a`.
3. 콘텐츠 유형은 모델마다 다릅니다. 4.5 / 3.0은 `multipart/form-data`, 4.0 / 2.x는 JSON을 받습니다. Ideogram 4.5는 `size`로 크기를 정하며 `quality`도 받습니다. 4.0은 `resolution`, 3.0 / 2.x는 `aspectRatio`와 `renderingSpeed`를 사용합니다. Ideogram 3.0은 네거티브 프롬프트를 받지만 4.x와 2a는 받지 않습니다.
4. 원본 이미지가 있으면 모델의 편집 동작으로 보냅니다. 4.5 → `precise-edit`(추가 이미지는 `reference_images`), 4.0 → `remix`, 3.0 → `remix`(추가 이미지는 `style_reference_images`). Ideogram 2a는 편집 경로가 없어 원본 이미지를 거부합니다. 결과 URL이 만료되므로 이미지는 즉시 다운로드합니다.

### Fireworks AI

1. API URL 기본값은 `https://api.fireworks.ai/inference/v1`입니다.
2. Fireworks는 이미지 생성을 사용 중단 대상으로 지정했고(2026-06-10 발표) FLUX 서버리스 모델을 종료하여, 현재 해석되는 것은 SDXL 계열인 `stable-diffusion-xl-1024-v1-0`과 `playground-v2-1024px-aesthetic`뿐입니다. 새 구성에는 다른 프로바이더를 우선 사용하세요.
3. `aspectRatio`, `guidanceScale`, `numInferenceSteps`, `seed`를 구성합니다. `finishReason`과 `seed`를 이미지와 함께 받기 위해 JSON을 요청합니다. 콘텐츠 필터에 걸린 결과는 오류로 표시합니다.

### Stability AI

1. API URL 기본값은 `https://api.stability.ai`입니다.
2. 모델: `core`, `ultra`, `sd3`.
3. 이 엔드포인트는 `multipart/form-data`를 받습니다. `aspectRatio`, `outputFormat`, `stylePreset`, `cfgScale`(sd3), `seed`, `negativePrompt`를 구성하세요.
4. `ultra`와 `sd3`는 원본 이미지를 `image` 파트로 받습니다. `sd3`는 `mode: image-to-image`와 `strength`도 설정하며 이미지 대 이미지에서는 `aspect_ratio`를 생략합니다. `core`는 이미지 대 이미지 모드가 없으므로 원본 이미지를 명확한 오류로 거부합니다.

### Black Forest Labs

1. API URL 기본값은 `https://api.bfl.ai/v1`이며 인증에는 `x-key` 헤더를 사용합니다.
2. 모델에는 `flux-2-pro-preview`, `flux-2-pro`, `flux-2-flex`, `flux-2-max`, `flux-2-klein-9b`, `flux-2-klein-4b`, `flux-3-image`, `flux-3-image-klein`, `flux-kontext-pro`, `flux-kontext-max`, `flux-pro-1.1`, `flux-pro-1.1-ultra`, `flux-dev`가 있습니다.
3. 지원하지 않는 필드가 전송되지 않도록 FLUX 계열별로 매개변수를 제한합니다. `guidance`는 FLUX.2 Flex와 FLUX Dev, `steps`는 FLUX.2 Flex와 FLUX 3 Klein 및 FLUX Dev, `seed`는 `flux-3-image`를 제외한 모든 모델, `output_format`도 `flux-3-image`를 제외한 모든 모델, `resolution`(768sq / 1k / 1.5k / 2k / 4k / match_input)은 FLUX 3에서 지원합니다. 프롬프트 업샘플링은 FLUX.2 Pro/Max의 `disable_pup`, Flex, Ultra, Kontext, Dev, 1.1 Pro의 `prompt_upsampling`으로 지정합니다.
4. 원본 이미지는 `images[]`(FLUX 3), `input_image` / `input_image_2..8`(FLUX.2, 최대 8개), `input_image` / `input_image_2..4`(Kontext, 최대 4개), `image_prompt`(FLUX 1.x)로 보냅니다. 제출 시 폴링 URL을 반환하며 작업이 준비될 때까지 조회합니다. 결과 URL은 약 10분 뒤 만료되므로 이미지를 즉시 다운로드합니다.

### fal.ai

1. API URL 기본값은 `https://queue.fal.run`이며 인증에는 `Key <key>` 방식을 사용합니다.
2. 모델에는 `fal-ai/flux/schnell`, `fal-ai/flux/dev`, `fal-ai/flux-pro/v1.1`, `fal-ai/stable-diffusion-v35-large`가 있습니다. 이 프리셋은 텍스트 대 이미지 엔드포인트입니다. 원본 이미지 기반 생성에는 `fal-ai/flux/dev/image-to-image` 같은 이미지 대 이미지 엔드포인트를 입력하세요.
3. `imageSize` 프리셋, `numInferenceSteps`, `guidanceScale`, `seed`를 구성합니다. Lumiverse가 대기열에 제출하고 상태를 조회한 뒤 결과를 가져옵니다.

### Replicate

1. API URL 기본값은 `https://api.replicate.com/v1`입니다.
2. 공식 모델(예: `black-forest-labs/flux-schnell`)은 `/models/{owner}/{name}/predictions` 경로를 사용합니다. 커뮤니티 모델은 `owner/name:hash`를 사용하고 `/predictions`로 `version` 필드를 담아 전송합니다.
3. `aspectRatio`, `numOutputs`, `outputFormat`, `seed`를 구성합니다. Lumiverse는 `Prefer: wait`를 보내고 예측이 아직 실행 중이면 폴링합니다. 원시 요청 재정의로 모델별 입력을 사용할 수 있습니다.

### Leonardo.Ai

1. API URL 기본값은 `https://cloud.leonardo.ai/api/rest/v1`입니다.
2. 모델 필드에는 모델 UUID를 넣습니다. 이름은 모델 엔드포인트로 해석합니다.
3. 너비/높이, `numImages`, `contrast`, `alchemy`, `ultra`, `enhancePrompt`, `seed`를 구성합니다. 생성은 비동기이며 작업이 완료될 때까지 조회합니다.

### Runware

1. API URL 기본값은 `https://api.runware.ai/v1`입니다.
2. 모델 ID는 Civitai 체크포인트를 직접 참조할 수 있습니다(예: `civitai:112902@126688`).
3. 너비/높이, `numberResults`, `steps`, `CFGScale`, `seed`를 구성합니다. 작업 배열을 전송하고 응답의 `data[]`에서 이미지 URL을 읽습니다.
4. 원본 이미지는 데이터 URL인 `inputs.seedImage`로 보내며 이미지 대 이미지용 선택적 `strength`를 지정합니다. 이미지 대 이미지 모드가 없는 모델은 입력을 거부하며 오류로 표시됩니다.

### Civitai

두 가지 연결이 있습니다.

- **Civitai**는 네이티브 워크플로 API(`/v2/consumer/workflows`)를 사용합니다. 생태계(`anima`, `sdxl`, `sd1`, `flux1`)와 엔진을 고르고 `cfgScale`, `steps`, `seed`, `quantity`, LoRA 맵(`{ "urn:air:...": strength }`), 대기열 `tier`, 비용 미리보기용 `whatif`를 구성합니다. Anima는 내장 모델을 사용합니다. SD 생태계에서는 체크포인트 AIR URN과 일치하는 생태계를 선택하세요.
- **Civitai (Chat)**는 `modalities: ["image", "text"]`로 채팅 완성 이미지 경로를 사용합니다. `aspectRatio`, `imageSize`(0.5K~4K), `tier`를 구성하세요. 호스팅된 타사 이미지 모델과 Civitai AIR URN을 지원하며 이 경로에는 LoRA나 샘플러가 없습니다.

둘 다 기본값은 `https://orchestration.civitai.com`입니다.

### Hugging Face

1. API URL 기본값은 `https://router.huggingface.co`입니다.
2. 모델 필드는 `{org}/{model}` 형식입니다(예: `black-forest-labs/FLUX.1-schnell`).
3. `negativePrompt`, `numInferenceSteps`, `guidanceScale`, `seed`를 구성합니다. 토큰에는 **Make calls to Inference Providers** 권한이 필요합니다.

---

## <a id="comfyui-workflows"></a>ComfyUI 워크플로

ComfyUI에는 고정된 매개변수가 없습니다. 무엇을 조정할지는 워크플로가 정의합니다. Lumiverse는 **워크플로 가져오기** 단계로 이를 처리합니다.

### 가져오기

1. **생성 구성… → 생성**에서 **워크플로 가져오기**(기존 워크플로는 **워크플로 편집**)를 선택하고 워크플로 JSON을 업로드합니다. 편집기의 “graph” 형식과 “API” 형식을 모두 지원합니다.
2. 그래프를 분석해 표준 매개변수(포지티브/네거티브 프롬프트, 샘플러, 스텝 수, CFG, 시드, 너비, 높이, 체크포인트)를 받을 노드를 자동 감지합니다.
3. 감지된 **필드 매핑**을 검토하세요. 모든 매개변수 옆에 전달할 노드와 필드가 표시됩니다. 잘못된 노드를 선택했다면 매핑을 조정하세요.
4. 저장합니다. 워크플로 JSON과 매핑은 연결에 보관됩니다.

### 사용자 지정 필드

워크플로에 표준 집합에 없는 매개변수(예: LoRA 강도나 사용자 지정 샘플러 선택)가 있다면 **사용자 지정 필드**로 노출하세요. **생성 설정 → 생성**의 워크플로 아래에 나타나며 생성할 때 대응하는 노드 값을 재정의합니다.

### 기능 검색

연결의 **기능** 버튼은 실행 중인 ComfyUI 서버에서 사용 가능한 샘플러, 스케줄러, 체크포인트를 조회합니다. ComfyUI에 새 모델을 추가할 때 사용해 패널 선택기를 동기화하세요.

---

## 연결 매개변수 유지

**생성 설정**의 프로바이더 제어는 활성 연결의 **기본 매개변수**를 즉시 갱신합니다. 다른 채팅을 포함해 해당 연결을 선택할 때마다 재사용합니다. 지원되는 경우 재정의를 지우면 프로바이더/스키마 기본값이 적용됩니다.

**완료**는 모달을 닫으며 임시 트랜잭션을 저장하거나 취소하지 않습니다. 매개변수 구성을 따로 유지하려면 연결을 복제하고 서랍에서 프로필을 전환하세요.

---

## 이전 설정에서 마이그레이션

이전 Lumiverse가 Gemini / NanoGPT / NovelAI 키를 전역 설정 데이터에 저장했다면, 처음 이미지 생성 패널을 열 때 암호화된 연결 프로필로 옮깁니다. 사용자가 할 일은 없습니다. 기존 키는 설정에서 사라지고 선택기에 새 연결이 나타납니다.

---

## 팁

!!! tip "실험은 별도 연결에서 하세요"
    다른 매개변수를 시험하기 전에 연결을 복제하세요. 생성 설정은 활성 프로필에 변경을 즉시 저장합니다.

!!! tip "느린 연결은 미리 준비하세요"
    큰 모델을 쓰는 ComfyUI / SwarmUI는 서버 재시작 후 첫 생성에서 체크포인트를 불러오느라 느릴 수 있습니다. **이미지 생성 제한 시간**을 늘리거나([장면, 출력, 제한 시간](scene-and-output.md) 참고) 먼저 서버 UI에서 간단한 테스트를 실행하세요.

!!! warning "로컬 프로바이더에는 네트워크 접근이 필요합니다"
    Lumiverse가 컨테이너나 VM 안에서 실행된다면 브라우저뿐 아니라 Lumiverse 프로세스에서도 ComfyUI / SwarmUI URL에 접근할 수 있는지 확인하세요.
