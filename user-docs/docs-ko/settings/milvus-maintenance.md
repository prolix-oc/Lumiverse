---
title: Milvus 유지보수
---

# Milvus 유지보수

루미버스는 Node SDK를 통해 Milvus 3.0을 지원합니다. 컬렉션 마이그레이션과 BM25 백필은
직접 실행하는 유지보수 작업입니다. 아래 명령은 Bun과 의존성이 설치된 백엔드 체크아웃
폴더에서 실행하세요.

## 연결과 쓰기 정책

이 도구들은 `LUMIVERSE_MILVUS_ADDRESS`, `LUMIVERSE_MILVUS_DATABASE`,
`LUMIVERSE_MILVUS_USERNAME`, `LUMIVERSE_MILVUS_PASSWORD`,
`LUMIVERSE_MILVUS_SSL`을 읽습니다. 실행 중인 앱에 암호화되어 저장된 소유자 자격 증명은
읽지 않으므로, 자격 증명은 프로세스 환경 변수로 넘겨야 합니다. 믿을 수 있는 컴퓨터에서
실행하고, 체크포인트 파일과 복구 파일은 남이 볼 수 없게 보관하세요.

필터를 건 읽기, 개수 세기, 밀집 벡터 검색, BM25, 하이브리드 검색까지 모든 검색 경로는
Strong 일관성을 요청합니다. 컬렉션·인덱스 준비가 성공하면 그 결과는 초기화하거나 다시
연결할 때까지 캐시에 남고, 실패한 준비는 다시 시도할 수 있습니다.

기본 동작인 **쓰기 작업마다 플러시**는 계속 쓸 수 있습니다. 실제 환경에서 검증을 마친 뒤
운영자 패널의 Milvus 설정에서 **유지보수 중 플러시**를 고르고 **런타임 튜닝 적용**을
누르세요. 환경 변수로 관리하는 연결이라면 `LUMIVERSE_MILVUS_FLUSH_POLICY=manual`로도
처음 정책을 정할 수 있습니다. 운영자 패널에 저장한 정책이 있으면 그 환경 변수보다 우선합니다.
유지보수 정책을 쓰면 일반 임베딩 처리 과정이 곧바로 또 플러시를 요청하지도 않습니다.
직접 실행하는 유지보수 작업은 그래도 플러시합니다. Strong 읽기는 검색 지연을 늘릴 수 있으니,
이 정책을 쓰기 전에 전체 작업량으로 벤치마크해 보세요.

## 현황 조사와 서버 설정

```sh
bun run milvus:maintenance inventory
```

보고서에는 현재 쓰는 컬렉션, 스키마, 차원, 행 수, 인덱스, 통계, BM25 적용 가능 여부가
나옵니다. 필수 설정은 실행 중인 서버에서 확인한 값이 아니라 요구 사항으로 표시됩니다.
연결에 성공했다고 해서 이 기능들이 켜져 있다는 뜻은 아닙니다.

Text에는 StorageV3가 필요합니다.

```yaml
common:
  storage:
    useLoonFFI: true
```

이미 있는 데이터에 BM25를 더하려면 다음 설정도 필요합니다.

```yaml
dataCoord:
  compaction:
    bumpSchemaVersion:
      enabled: true
    storageVersion:
      enabled: true
```

이 값들은 쓰고 있는 Milvus 배포 환경의 설정 절차에 따라 적용하고 확인하세요. StorageV3는
저장 형식을 바꾸기 때문에 이전 버전으로 되돌리기가 어려워집니다.
[Milvus StorageV3 문서](https://milvus.io/docs/storage-v3.md)를 참고하세요.

## Text·BM25 마이그레이션

유지보수하는 동안에는 이 컬렉션에 쓰는 루미버스 인스턴스와 그 밖의 프로그램을 **모두**
멈추세요. 검증과 전환이 끝날 때까지 계속 멈춰 둬야 합니다. 도구는 원본이 바뀐 것을 알아챌 수는
있지만, 여러 앱에 걸쳐 쓰기 잠금을 걸 수는 없습니다. 논리 컬렉션마다 체크포인트를 따로 쓰고,
필요하면 `embeddings_world_books`와 `embeddings`에 같은 순서를 되풀이하세요.

```sh
bun run milvus:maintenance plan-text --collection embeddings_world_books --checkpoint data/milvus-world-books.json
bun run milvus:maintenance run --checkpoint data/milvus-world-books.json --writers-stopped
bun run milvus:maintenance cutover --checkpoint data/milvus-world-books.json --writers-stopped
```

계획 단계는 컬렉션 스키마를 건드리지 않고 체크포인트만 만듭니다. 실행 단계는 Text 콘텐츠와
BM25, 그리고 밀집·희소·스칼라 인덱스를 갖춘 대체 컬렉션을 겹치지 않는 이름으로 만듭니다.
복사는 크기가 정해진 기본 키 페이지 단위로 진행하므로 Milvus의 오프셋 결과 범위를 넘어서까지
훑을 수 있습니다. 바뀌지 않은 숫자 벡터는 그대로 다시 쓰며, 임베딩 모델이나 차원은 바꾸지
않습니다.

진행 상황은 업서트 묶음이 확인될 때마다 저장됩니다. 도중에 끊기면 같은 체크포인트와 복구
입력으로 `run`을 다시 실행하세요. 성공 여부가 불확실한 묶음을 다시 실행해도 결과는 같습니다.
프로세스가 강제로 종료되었다면, 그 프로세스가 더는 실행 중이 아닌지 확인한 뒤에 남아 있는
`<checkpoint>.lock` 파일을 지우세요. 원본이 바뀌면 계획을 새로 세워야 하며, 이전 컬렉션은
살펴볼 수 있게 그대로 남습니다.

대체 컬렉션을 준비 완료로 표시하기 전에 도구는 컬렉션을 봉인하고, 인덱스가 다 만들어지기를
기다린 다음, ID, 테넌트·원본 소유 정보, 콘텐츠, 메타데이터, 타임스탬프, float32 벡터 전체의
지문을 비교합니다. 전환 단계에서 이 비교를 한 번 더 하고
`lumiverse_active_embeddings_world_books` 또는 `lumiverse_active_embeddings`를 갱신합니다.
라우팅과 스키마 캐시는 연결마다 정해지므로 전환이 끝나면 루미버스를 다시 시작하세요.

벡터 저장소를 초기화하면 현재 쓰는 Text 컬렉션의 내용은 지워지지만 스키마와 라우팅 별칭은
남습니다. 다음에 쓸 임베딩 모델의 차원이 다르면 라우팅을 옮기기 전에 빈 대체 컬렉션을 먼저
만듭니다. 비어 있지 않은 컬렉션은 여전히 차원이 맞지 않는 데이터를 거부합니다. 되돌리기용으로
남겨 둔 사본은 운영자가 따로 정리해야 합니다.

### 이전에 잘린 콘텐츠

행 끝에 예전 방식의 `[content clipped]` 표시가 있으면 도구는 마이그레이션을 막습니다.
Milvus에서 빠진 글을 되살릴 수는 없습니다. 영향을 받은 행은 원본 SQLite·소스 기록에서
**같은 임베딩 모델, 차원, 리비전, 임베딩 입력 규칙**으로 다시 만든 다음, JSONL 복구 파일로
넘기세요.

```json
{"sourceHash":"SHA256_OF_OLD_ROW","row":{"id":"...","user_id":"...","source_type":"...","source_id":"...","owner_id":"...","chunk_index":0,"content":"full canonical content","metadata_json":"{}","updated_at":123,"vector":[0.1,0.2]}}
```

`sourceHash`는 내보내진 `milvusRowHash(oldRow)` 도우미 함수로 계산합니다. 이 함수는
`src/services/vector-store/providers/milvus-maintenance.ts`에 있습니다. 각 기록에는 다시 만든 VectorRow 전체가
들어갑니다. 바꿀 수 있는 것은 콘텐츠와 벡터뿐이며, 리비전·식별 정보·소유 정보·메타데이터가
바뀌었다면 일반적인 원본 재색인을 거쳐야 합니다. 도구는 이전 행의 해시와 벡터 차원을
확인하지만, 원본 기록과 임베딩 모델의 출처는 복구 파일을 만든 쪽이 보증해야 합니다. 이 명령은
임베딩을 만들지 않고, 그 출처를 따로 검증하지도 않습니다.

그 체크포인트에 쓰는 **모든** 명령에 `--canonical-rows FILE`을 넘기세요. 계획과 되돌리기도
마찬가지입니다. 복구 파일의 다이제스트가 체크포인트에 묶여 저장됩니다. 메타데이터가 너무 크면
여전히 VARCHAR 길이 제한에 걸리므로 일반적인 원본 재색인으로 고쳐야 합니다.

### 되돌리기

쓰기 프로그램을 계속 멈춘 채로 다음을 실행합니다.

```sh
bun run milvus:maintenance rollback --checkpoint data/milvus-world-books.json --writers-stopped
```

되돌린 뒤에는 루미버스를 다시 시작하세요. 검증 이후 두 컬렉션 중 하나라도 바뀌었다면 명령은
되돌리기를 거부하니, 새로 쓰인 내용을 먼저 맞춰 두세요. 실제 컬렉션 두 개는 모두 남습니다.
쓸모없어진 컬렉션을 지우는 일은 되돌리기 기간이 지난 뒤 운영자가 따로 해야 합니다.

## 제자리 BM25 백필

BM25가 이미 정의된 정상 컬렉션은 함수 백필이 필요 없습니다. 제자리 백필은 분석기가 켜진
VARCHAR 콘텐츠 필드가 이미 있어야 쓸 수 있습니다. 예전 방식의 밀집 벡터 전용 대체 경로에는
그 분석기가 없으므로 컬렉션을 교체해야 합니다. Text 컬렉션은 만들 때부터 BM25가 정의되어
있어야 합니다. [Milvus 스키마 변경 제한](https://milvus.io/docs/add-fields-to-an-existing-collection.md)을
참고하세요.

```sh
bun run milvus:maintenance plan-bm25 --collection embeddings --checkpoint data/milvus-bm25.json
bun run milvus:maintenance run --checkpoint data/milvus-bm25.json --writers-stopped
```

이 작업은 희소 출력 필드, 함수, 연결된 인덱스를 한꺼번에 추가한 다음, 세그먼트 카운터가
올바르게 나오고 인덱스가 Finished 상태가 되어 대기 중인 행이 없어질 때까지 기다립니다.
카운터가 없거나, 일부만 덮였거나, 스키마 변경이 받아들여졌을 뿐이라면 완료로 치지 않습니다.
비어 있지 않은 컬렉션은 세그먼트 합계가 0보다 커야 합니다. 인덱스가 실패하면 바로 멈추고,
시간이 초과되면 이어서 할 수 있게 체크포인트를 남깁니다. 기본 상태 확인 제한 시간은 10분이며
`--timeout-ms`로 바꿀 수 있습니다. 완료되면 스키마와 검색 대체 경로 캐시를 비우기 위해
루미버스를 다시 시작하세요. 이 작업은 원래 컬렉션을 그대로 두며, 실패해도 새로 추가한 함수를
자동으로 지우지 않습니다.

## 벤치마크와 실제 환경 검증

```sh
bun run bench:milvus --rows 10000 --queries 50 --flush-policy manual
bun run bench:milvus --rows 10000 --queries 50 --flush-policy per_write
bun run bench:milvus --rows 10000 --queries 50 --index-type HNSW --index-params '{"M":32,"efConstruction":200}' --search-params '{"ef":128}'
```

벤치마크는 크기가 정해진 말뭉치를 임시 컬렉션에 복사하고, 쓰기 클라이언트와 읽기 클라이언트를
따로 쓰며, 끝나면 자기가 만든 컬렉션을 지웁니다. 검사용 쓰기와 읽기 사이에 플러시하지 않은
상태에서 삽입·수정·삭제가 필터 읽기, 개수 세기, 밀집·어휘·하이브리드 검색에 바로 반영되는지,
그리고 테넌트가 서로 격리되는지 확인합니다. 검사 하나라도 실패하면 벤치마크를 중단합니다.

보고서에는 수집 처리량, 인덱스 빌드 시간, 정확한 코사인 결과와 비교한 필터 밀집 검색의 재현율,
밀집·BM25·하이브리드 검색의 p50/p95 지연 시간이 들어갑니다. 어휘 검색과 하이브리드 검색의
지연 시간은 검색어가 있는 경우에만 잽니다. 의미 검색 품질 점수가 아닙니다. 말뭉치 해시가 같고
서버 부하가 비슷한 결과끼리만 비교하세요. 이 말뭉치는 기본 키 순서로 잘라 오므로, 대표성
있는 컬렉션을 고르고 말뭉치 크기도 충분히 잡으세요. 실행할 때마다 서버 RSS와 인덱스 메모리는
바깥에서 따로 기록하세요. `--text`를 주면 Text 스키마를 시험하며, 이때는 StorageV3가
필요합니다.

봉인된 작은 세그먼트는 Milvus가 인덱스를 만드는 기준에 못 미칠 수 있습니다. 인덱스 알고리즘에
대해 결론을 내리기 전에 `denseIndexedRows`와 `indexCoverageAdequate`를 확인하세요. 그렇지
않으면 대부분 전수 탐색을 잰 결과일 수 있습니다. 플러시가 잦으면 이런 상황이 생기기 쉽습니다.

Milvus 3.0의 새 알고리즘을 쓰려면 서버 설정에서 대상 벡터 인덱스 버전 `10`과 스칼라 인덱스
버전 `4`를 직접 선택해야 합니다. 도구는 클러스터 전체에 적용되는 이 설정을 바꾸지도 않고, 앱이
이미 쓰는 인덱스를 다시 만들지도 않습니다. 운영자가 이 설정을 적용하기 전과 후에 새 임시
인덱스로 같은 조건의 벤치마크를 돌려 비교하세요.
[Milvus 릴리스 노트](https://milvus.io/docs/release_notes.md)를 참고하세요.

직접 켜야 하는 자동 실환경 테스트는 따로 지정한 테스트 엔드포인트를 씁니다.

```sh
LUMIVERSE_MILVUS_TEST_ADDRESS=localhost:19530 bun test src/services/vector-store/providers/milvus.live.test.ts
```

필요하면 이에 맞춰 `LUMIVERSE_MILVUS_TEST_DATABASE`, `_USERNAME`, `_PASSWORD`,
`_SSL` 변수도 설정하세요. Text를 시험하려면 `LUMIVERSE_MILVUS_TEST_TEXT=true`를 설정합니다.
일반 테스트 실행에서는 이 통합 테스트를 건너뛰며, 앱이 평소 쓰는 운영 연결을 자동으로 쓰는
일은 없습니다.
