---
title: 데이터 내보내기
---

# 데이터 내보내기

계정 전체를 하나의 `.lvbak` 아카이브로 묶어 다운로드하거나 보관하거나 다른 Lumiverse 인스턴스로 옮길 수 있습니다.

---

## 빠른 내보내기(API 키 제외)

1. **설정 → 데이터 이전**을 엽니다.
2. **데이터 내보내기** 카드에서 **벡터 임베딩 포함** 여부를 정합니다.
3. **아카이브 다운로드**를 클릭합니다.

브라우저는 `lumiverse-{your-username}-{YYYY-MM-DD}-{HHMMSS}.lvbak`라는 파일을 저장합니다. 타임스탬프 덕분에 연속된 백업을 시간순으로 정렬할 수 있습니다.

서버가 아카이브를 만드는 동안 다운로드 폴더로 직접 스트리밍됩니다. 전체 파일이 완성될 때까지 기다릴 필요가 없습니다. 패널에는 `Exporting messages…`, `Bundling files…` 등의 진행 상태가 표시됩니다.

---

## 포함할 항목 선택

### 벡터 임베딩

| 선택 | 효과 |
|--------|--------|
| **켜짐**(기본값) | 아카이브에 사용자의 LanceDB 벡터 저장소 부분집합이 포함됩니다. 가져올 인스턴스의 **임베딩 프로바이더 + 모델 + 차원**이 같으면 벡터가 즉시 복원됩니다. 일치하지 않으면 다시 벡터화합니다. |
| **꺼짐** | 아카이브가 작아집니다. 가져올 때 모든 청크에 재벡터화 표시가 붙고, 임베딩 프로바이더를 구성하면 백그라운드에서 다시 임베딩합니다. |

대부분의 아카이브는 벡터를 제외하면 100~500MB입니다. 벡터를 추가하면 보통 두 배가 됩니다.

### API 키와 비밀 정보

별도의 복호화 티켓 파일을 사용하는 별도 절차입니다. 자세한 내용은 [API 키와 티켓](api-keys-and-tickets.md)을 보세요.

이 확인란을 선택하지 않으면 **암호화된 비밀 정보는 전송되지 않습니다**. 가져온 뒤 API 키를 다시 입력해야 합니다.

---

## 아카이브에 포함되는 내용

`.lvbak`의 내부 구조입니다(ZIP 파일이므로 ZIP 유틸리티로 열어 살펴볼 수 있습니다).

```
manifest.json              Producer + version + embedding config + archive id
database/                  One NDJSON per user-owned table
settings-values/           Large settings, including saved themes with embedded assets
files/
  images/                  Original uploaded images
  thumbnails/              Pre-generated 300px and 700px WebP thumbnails
  avatars/                 Character + persona avatar files
  databank/                Databank documents (PDFs, txt, md, etc.)
  theme-assets/            Theme bundle files (fonts, images, CSS)
  notification-sounds/     Your custom completion sound
  extension-storage/       Persistent extension files (only when selected)
lancedb/                   Vector embeddings (only when "Include vectors" was on)
secrets/                   Encrypted API keys (only with the ticket flow)
manifest-stats.json        Trailing row counts and skipped-file report
```

썸네일은 **그대로** 포함되므로 대상 인스턴스에서 Sharp가 다시 만들기를 기다리지 않고 캐릭터 갤러리가 즉시 표시됩니다.

대규모 저장 테마 라이브러리도 자동으로 포함됩니다. 새 백업은 최신 Lumiverse 인스턴스로 가져오세요. 이전 버전은 백업 스키마가 지원하는 버전보다 새롭다는 오류를 표시할 수 있습니다. 기존 백업은 계속 가져올 수 있습니다.

**확장 기능 파일 및 영구 데이터 포함**은 기본적으로 꺼져 있습니다. 켜면 공유 확장 기능의 사용자별 데이터와 직접 설치한 확장 기능의 저장소 등 계정 소유 파일을 백업합니다. 계정 설정에 있는 기존 확장 기능 환경설정은 항상 포함됩니다. 공유 운영자 저장소와 임시 `.ephemeral` 디렉터리는 제외됩니다.

가져올 때 확장 기능 파일은 대상 계정 아래에 배치되며 기존 파일은 보존됩니다. 확장 기능 코드와 권한 부여 정보는 포함되지 않으므로 필요하면 해당 확장 기능을 다시 설치하세요. Secure Enclave 자격 증명은 확장 기능 파일 선택 여부와 관계없이 **API 키 및 비밀값 포함**에서 별도로 포함합니다.

---

## 스트리밍과 성능

내보내기는 디스크에서 다운로드로 직접 스트리밍됩니다. 서버가 아카이브 전체를 메모리에 담지 않으므로 수 GB 규모의 내보내기(1만 개 이상 메시지, 대규모 갤러리, 벡터)도 다른 Lumiverse 사용을 느리게 만들지 않고 완료됩니다.

nginx / NPMPlus / 리버스 프록시를 통과할 때 회선 속도에 비해 다운로드가 느리다면(약 30~40Mbps) 프록시가 응답을 버퍼링하고 있을 가능성이 높습니다. 아래 [문제 해결 안내](#slow-downloads-through-a-reverse-proxy)를 보세요.

### <a id="slow-downloads-through-a-reverse-proxy"></a>리버스 프록시를 통한 다운로드가 느린 경우

Lumiverse는 내보내기 응답에 `X-Accel-Buffering: no` 헤더를 설정하며 nginx 계열 프록시는 이를 자동으로 따릅니다. 사용자 지정 구성이나 아주 오래된 버전 때문에 프록시가 이를 무시한다면 프록시 호스트의 Advanced 탭에 다음을 추가하세요.

```nginx
proxy_buffering off;
proxy_request_buffering off;
proxy_max_temp_file_size 0;
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_set_header Accept-Encoding "";
gzip off;
proxy_read_timeout 600s;
proxy_send_timeout 600s;
client_max_body_size 0;
```

---

## 팁과 주의 사항

!!! tip "다시 내보내도 부담이 적습니다"
    내보낼 때마다 고유 UUID를 가진 새 아카이브가 만들어집니다. 매주 내보내도 불이익이 없습니다. 이전 아카이브는 계속 유효하며 새 아카이브와 함께 복원할 수 있습니다(가져오기 병합 정책이 중복을 처리합니다).

!!! tip "타임스탬프로 최근 백업을 찾으세요"
    파일 이름에 `YYYY-MM-DD-HHMMSS`가 포함되어 있으므로 `ls -lt`나 Finder의 이름순 정렬로 시간순으로 나열할 수 있습니다.

!!! warning "같은 계정으로 다시 가져와도 기존 항목을 교체하지 않습니다"
    가져오기는 ID로 병합하고 충돌을 건너뜁니다. 백업을 **같은** 계정에 복원해도 계정이 해당 스냅샷으로 되돌아가지 않습니다. 이후 삭제한 항목은 복구되지만 남아 있는 행의 수정은 취소되지 않습니다. 완전히 되돌리려면 새 계정으로 복원하세요.

!!! warning "일부 비밀 정보는 건너뛸 수 있습니다"
    `secrets` 테이블의 행을 복호화할 수 없다면(이전 데이터, 신원 키 변경, 수동 삽입) 내보내기 패널에 해당 키 이름과 함께 “비밀 정보를 복호화할 수 없음”이라는 노란 안내가 표시됩니다. 내보내기는 완료되며 해당 비밀 정보만 제외됩니다.
