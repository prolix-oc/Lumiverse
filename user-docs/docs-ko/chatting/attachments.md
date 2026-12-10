---
title: 첨부 파일
---

# 첨부 파일

메시지와 함께 이미지, 오디오, 동영상 파일을 보낼 수 있습니다. 제공자와 모델이 첨부 파일의 입력 유형을 지원하면 AI가 그 내용을 바탕으로 응답할 수 있습니다.

---

## 첨부 파일 보내기

1. 입력 영역의 **첨부 파일** 버튼을 클릭합니다(또는 파일을 채팅으로 끌어놓습니다).
2. 이미지, 오디오 또는 동영상 파일을 선택합니다.
3. 입력 영역에 첨부 파일의 미리보기가 표시됩니다.
4. 필요하면 메시지를 입력한 뒤 전송합니다.

첨부 파일은 Lumiverse의 이미지 시스템에 업로드되어 메시지와 함께 저장됩니다.

---

## 지원 형식

| 유형 | 형식 |
|------|------|
| **이미지** | PNG, JPG, WebP, GIF |
| **오디오** | WAV, MP3, AIFF, AAC, OGG, FLAC |
| **동영상** | MP4, MPEG, MOV, WebM 및 제공자와 모델이 지원하는 기타 형식 |

---

## AI가 첨부 파일을 보는 방식

첨부 파일이 있는 메시지를 보내면 Lumiverse가 파일을 base64로 변환하여 프롬프트에 멀티파트 콘텐츠로 포함합니다. AI는 텍스트와 미디어를 함께 받습니다.

!!! note "모델 지원"
    모든 AI 모델이 이미지, 오디오, 동영상 입력을 지원하는 것은 아닙니다. 제공자의 모델 기능을 확인하세요. 지원되지 않는 첨부 파일은 요청 오류를 일으키거나 AI 응답에 반영되지 않을 수 있습니다.

**OpenRouter 이미지 첨부**에는 입력 모달리티에 **image**가 포함된 모델을 선택하세요. OpenRouter는 PNG, JPEG, WebP, GIF 입력을 안내합니다. 허용되는 이미지 수와 크기는 모델 및 상위 제공자에 따라 다를 수 있습니다. [OpenRouter 이미지 입력 가이드](https://openrouter.ai/docs/guides/overview/multimodal/image-understanding)를 참고하세요.

**OpenRouter 오디오 첨부**에는 입력 모달리티에 **audio**가 포함된 모델을 선택하세요. 선택한 모델과 상위 제공자가 업로드한 오디오 형식을 지원해야 합니다. 오디오를 처리하는 모델이라도 모든 형식을 받는 것은 아닙니다. [OpenRouter 오디오 입력 가이드](https://openrouter.ai/docs/guides/overview/multimodal/audio)를 참고하세요.

**OpenRouter 동영상 첨부**에는 입력 모달리티에 **video**가 포함된 모델을 선택하세요. OpenRouter는 MP4, MPEG, MOV, WebM 동영상 입력을 안내하지만, 개별 모델과 제공자는 형식, 크기, 길이에 추가 제한을 둘 수 있습니다. Lumiverse는 업로드한 동영상을 base64로 인코딩하여 요청에 직접 담아 보냅니다. [OpenRouter 동영상 입력 가이드](https://openrouter.ai/docs/guides/overview/multimodal/videos)를 참고하세요.

제공자별 형식은 자동으로 처리됩니다.

- **OpenAI** — `image_url`과 `input_audio` 콘텐츠 부분을 사용합니다.
- **OpenRouter** — `image_url`, `input_audio`, `video_url` 콘텐츠 부분을 사용합니다.
- **Anthropic** — `image` 소스 블록을 사용합니다.
- **Google** — `inlineData` 부분을 사용합니다.

---

## 첨부 파일 보기

첨부 파일은 메시지 안에 표시됩니다. 이미지 첨부 파일을 클릭하면 **이미지 라이트박스**에서 전체 크기로 볼 수 있습니다.
