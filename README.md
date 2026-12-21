# 또라이 계모임

친구 계모임의 회비·잔액을 보여 주는 정적 사이트입니다. `public/` 아래 파일을 Cloudflare Worker가 제공합니다.

## 카카오뱅크 회비 대조 (총무용)

카카오뱅크에서 받은 거래내역 `.xlsx`와 `public/index.html`의 회원 명단을 비교합니다. **기본값은 보고만 하며 파일을 수정하지 않습니다.** 실제 통장 파일은 저장소에 올리지 마세요.

### 준비

```bash
pip install -r scripts/requirements.txt
```

### 실행

저장소 루트에서:

```bash
python3 scripts/reconcile_kakaobank.py /path/to/카카오뱅크_거래내역.xlsx
```

JSON으로 보려면:

```bash
python3 scripts/reconcile_kakaobank.py /path/to/카카오뱅크_거래내역.xlsx --json
```

보고서를 확인한 뒤에만 사이트에 반영합니다.

```bash
python3 scripts/reconcile_kakaobank.py /path/to/카카오뱅크_거래내역.xlsx --apply
```

`--apply`는 확인이 끝난 새 회비 입금의 회원 칸·상태와, 통장 마지막 잔액·기준일만 `public/index.html`에 반영합니다. 내용에 연도 표시가 있으면 그 연도를 우선합니다. 1월 입금 중 200,000원은 당해 연도 조기납부로 보고, 그 외 금액은 전년도 지연 납부일 수 있어 반영하지 않습니다.

다른 HTML을 쓰려면 `--html` 경로를 지정합니다.

### 테스트

테스트는 가짜 이름·금액으로 만든 합성 엑셀만 사용합니다.

```bash
python3 scripts/test_reconcile_kakaobank.py
```
