#!/usr/bin/env python3
"""카카오뱅크 거래내역(.xlsx)과 사이트 회원 명단을 대조하는 총무용 스크립트.

기본 동작은 보고서만 출력하며 파일을 수정하지 않는다.
--apply 를 주면 제안된 회원 칸·잔액·기준일만 public/index.html 에 반영한다.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import asdict, dataclass, field
from datetime import date, datetime
from pathlib import Path
from typing import Any, Iterable

try:
    from openpyxl import load_workbook
except ImportError as exc:  # pragma: no cover - environment guard
    raise SystemExit(
        "openpyxl이 필요합니다. 설치: pip install -r scripts/requirements.txt"
    ) from exc


STANDARD_DUES = {200000, 210000, 220000, 230000, 240000}
PAID_THRESHOLD = 200000
JANUARY_EARLY_DUES = 200000
FULL_DUES = 240000
HEADER_MARK = "거래일시"
REQUIRED_HEADERS = ("거래일시", "구분", "거래금액", "거래 후 잔액", "거래구분", "내용")

YEAR_TAG_RE = re.compile(
    r"(?:(?P<full>20\d{2})\s*년|(?<!\d)(?P<short>\d{2})\s*년)"
)
MEMBERS_BLOCK_RE = re.compile(
    r"const members = (\[[\s\S]*?\]);",
    re.MULTILINE,
)
YEAR_HEADER_RE = re.compile(
    r'<th[^>]*>\s*(20\d{2})\s*</th>',
    re.IGNORECASE,
)
BALANCE_RE = re.compile(
    r'(현재 잔액</div>\s*<div[^>]*>)\s*([0-9,]+)원(\s*</div>)',
)
ASOF_RE = re.compile(r"기준일\s+(\d{4}-\d{2}-\d{2})")
DATE_TEXT_RE = re.compile(
    r"(?P<y>\d{4})[.\-/](?P<m>\d{1,2})[.\-/](?P<d>\d{1,2})"
    r"(?:\s+(?P<h>\d{1,2}):(?P<min>\d{2})(?::(?P<s>\d{2}))?)?"
)


@dataclass
class Member:
    name: str
    note: str
    years: dict[int, str]
    status: str
    raw: list[str]

    def cell(self, year: int) -> str:
        return self.years.get(year, "")

    def withdrawn(self) -> bool:
        return "탈퇴" in (self.note or "") or "탈퇴" in (self.status or "")

    def exempt(self) -> bool:
        return "면제" in (self.note or "")


@dataclass
class SiteState:
    members: list[Member]
    years: list[int]
    balance: int | None
    as_of: str | None
    html: str
    path: Path


@dataclass
class BankTx:
    row: int
    when: datetime
    direction: str
    amount: int
    balance: int | None
    tx_type: str
    content: str
    memo: str

    @property
    def date_iso(self) -> str:
        return self.when.date().isoformat()


@dataclass
class BankExport:
    path: Path
    header_row: int
    account_name: str | None
    period: str | None
    transactions: list[BankTx]
    latest_balance: int | None
    latest_date: str | None
    latest_when: str | None


@dataclass
class Finding:
    kind: str
    date: str
    amount: int
    content: str
    member: str | None = None
    year: int | None = None
    match: str | None = None
    reason: str = ""
    site_cell: str | None = None
    proposed_cell: str | None = None
    proposed_status: str | None = None
    row: int | None = None


@dataclass
class Report:
    already: list[Finding] = field(default_factory=list)
    new: list[Finding] = field(default_factory=list)
    review: list[Finding] = field(default_factory=list)
    ignored: list[Finding] = field(default_factory=list)
    bank_balance: int | None = None
    bank_date: str | None = None
    site_balance: int | None = None
    site_date: str | None = None
    balance_match: bool = False
    proposed_balance: int | None = None
    proposed_date: str | None = None


def repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def format_won(amount: int) -> str:
    return f"{amount:,}"


def parse_amount(value: Any) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(round(value))
    text = str(value).strip().replace(",", "").replace("원", "")
    if not text:
        return None
    try:
        return int(round(float(text)))
    except ValueError:
        return None


def parse_when(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, date):
        return datetime(value.year, value.month, value.day)
    text = str(value).strip()
    match = DATE_TEXT_RE.search(text)
    if not match:
        return None
    return datetime(
        int(match.group("y")),
        int(match.group("m")),
        int(match.group("d")),
        int(match.group("h") or 0),
        int(match.group("min") or 0),
        int(match.group("s") or 0),
    )


def cell_text(value: Any) -> str:
    if value is None:
        return ""
    return str(value).strip()


def given_name(full_name: str) -> str:
    name = (full_name or "").strip()
    if len(name) >= 3:
        return name[1:]
    if len(name) == 2:
        return name[1:]
    return name


def parse_year_tag(content: str) -> int | None:
    years: list[int] = []
    for match in YEAR_TAG_RE.finditer(content or ""):
        if match.group("full"):
            years.append(int(match.group("full")))
        else:
            years.append(2000 + int(match.group("short")))
    unique = sorted(set(years))
    if len(unique) == 1:
        return unique[0]
    return None


def strip_year_tags(content: str) -> str:
    text = YEAR_TAG_RE.sub(" ", content or "")
    text = re.sub(r"[()\[\]{}]", " ", text)
    text = text.replace("회비", " ")
    return re.sub(r"\s+", " ", text).strip()


def parse_due_cell(raw: str) -> tuple[str, int | None]:
    text = (raw or "").strip()
    if text == "":
        return "empty", None
    if text in {"-", "—"}:
        return "na", None
    if "탈퇴" in text:
        return "withdrawn", None
    amount = parse_amount(text)
    if amount is None:
        return "other", None
    return "amount", amount


def parse_site(html_path: Path) -> SiteState:
    html = html_path.read_text(encoding="utf-8")
    members_match = MEMBERS_BLOCK_RE.search(html)
    if not members_match:
        raise ValueError(f"members 배열을 찾지 못했습니다: {html_path}")
    try:
        rows = json.loads(members_match.group(1))
    except json.JSONDecodeError as exc:
        raise ValueError(f"members 배열을 해석하지 못했습니다: {exc}") from exc

    years = [int(y) for y in YEAR_HEADER_RE.findall(html)]
    # 회원 표 헤더의 연도만 사용한다. 차트 라벨 등과 겹치지 않게 표 구간을 우선한다.
    table_match = re.search(
        r'id="membersTable"[\s\S]*?</thead>',
        html,
    )
    if table_match:
        table_years = [int(y) for y in YEAR_HEADER_RE.findall(table_match.group(0))]
        if table_years:
            years = table_years
    if not years:
        # 헤더를 못 찾으면 행 길이로 추정: [성명, 비고, ...연도..., 상태]
        width = max((len(row) for row in rows), default=0)
        year_count = max(0, width - 3)
        years = list(range(2024, 2024 + year_count))

    members: list[Member] = []
    for row in rows:
        if not isinstance(row, list) or len(row) < 3:
            continue
        cells = ["" if c is None else str(c) for c in row]
        name = cells[0]
        note = cells[1] if len(cells) > 1 else ""
        status = cells[-1] if len(cells) > 2 else ""
        year_cells = cells[2 : 2 + len(years)]
        year_map = {
            year: year_cells[i] if i < len(year_cells) else ""
            for i, year in enumerate(years)
        }
        members.append(
            Member(name=name, note=note, years=year_map, status=status, raw=cells)
        )

    balance = None
    balance_match = BALANCE_RE.search(html)
    if balance_match:
        balance = parse_amount(balance_match.group(2))
    as_of = None
    asof_match = ASOF_RE.search(html)
    if asof_match:
        as_of = asof_match.group(1)

    return SiteState(
        members=members,
        years=years,
        balance=balance,
        as_of=as_of,
        html=html,
        path=html_path,
    )


def _header_map(values: Iterable[Any]) -> dict[str, int]:
    mapping: dict[str, int] = {}
    for idx, value in enumerate(values):
        text = cell_text(value).replace(" ", "")
        if not text:
            continue
        mapping[text] = idx
        mapping[cell_text(value)] = idx
    return mapping


def _find_header(rows: list[tuple[Any, ...]]) -> tuple[int, dict[str, int]]:
    for i, row in enumerate(rows):
        texts = [cell_text(v) for v in row]
        compact = [t.replace(" ", "") for t in texts]
        if HEADER_MARK in texts or HEADER_MARK in compact:
            mapping = _header_map(row)
            # 공백 제거 키도 허용
            normalized = {}
            for key, idx in mapping.items():
                normalized[key.replace(" ", "")] = idx
            missing = [h for h in REQUIRED_HEADERS if h.replace(" ", "") not in normalized]
            if missing:
                raise ValueError(
                    f"{i + 1}행에서 '{HEADER_MARK}'를 찾았지만 열이 부족합니다: {', '.join(missing)}"
                )
            return i, normalized
    raise ValueError("첫 시트에서 '거래일시' 헤더 행을 찾지 못했습니다.")


def _col(mapping: dict[str, int], name: str) -> int:
    return mapping[name.replace(" ", "")]


def parse_kakaobank_xlsx(path: Path) -> BankExport:
    workbook = load_workbook(path, data_only=True, read_only=True)
    try:
        sheet = workbook.worksheets[0]
        rows = [tuple(row) for row in sheet.iter_rows(values_only=True)]
    finally:
        workbook.close()

    header_idx, mapping = _find_header(rows)
    account_name = None
    period = None
    if rows:
        first = [cell_text(v) for v in rows[0]]
        if "성명" in first:
            name_at = first.index("성명")
            if name_at + 1 < len(first) and first[name_at + 1]:
                account_name = first[name_at + 1]
        if "조회기간" in first:
            period_at = first.index("조회기간")
            if period_at + 1 < len(first) and first[period_at + 1]:
                period = first[period_at + 1]

    transactions: list[BankTx] = []
    for offset, row in enumerate(rows[header_idx + 1 :], start=header_idx + 2):
        if not row or all(v is None or str(v).strip() == "" for v in row):
            continue
        when = parse_when(row[_col(mapping, "거래일시")] if _col(mapping, "거래일시") < len(row) else None)
        amount = parse_amount(row[_col(mapping, "거래금액")] if _col(mapping, "거래금액") < len(row) else None)
        if when is None or amount is None:
            continue
        direction = cell_text(row[_col(mapping, "구분")] if _col(mapping, "구분") < len(row) else "")
        balance = parse_amount(
            row[_col(mapping, "거래 후 잔액")] if _col(mapping, "거래 후 잔액") < len(row) else None
        )
        tx_type = cell_text(row[_col(mapping, "거래구분")] if _col(mapping, "거래구분") < len(row) else "")
        content = cell_text(row[_col(mapping, "내용")] if _col(mapping, "내용") < len(row) else "")
        memo_idx = mapping.get("메모")
        memo = ""
        if memo_idx is not None and memo_idx < len(row):
            memo = cell_text(row[memo_idx])
        transactions.append(
            BankTx(
                row=offset,
                when=when,
                direction=direction,
                amount=amount,
                balance=balance,
                tx_type=tx_type,
                content=content,
                memo=memo,
            )
        )

    latest_balance = None
    latest_date = None
    latest_when = None
    for tx in reversed(transactions):
        if tx.balance is not None:
            latest_balance = tx.balance
            latest_date = tx.date_iso
            latest_when = tx.when.strftime("%Y-%m-%d %H:%M:%S")
            break

    return BankExport(
        path=path,
        header_row=header_idx + 1,
        account_name=account_name,
        period=period,
        transactions=transactions,
        latest_balance=latest_balance,
        latest_date=latest_date,
        latest_when=latest_when,
    )


def is_interest(tx: BankTx) -> bool:
    blob = f"{tx.tx_type} {tx.content} {tx.memo}"
    return "예금이자" in blob or (tx.tx_type == "이자") or (
        "이자" in blob and tx.direction == "입금" and abs(tx.amount) < 10000
    )


def is_deposit(tx: BankTx) -> bool:
    if tx.amount <= 0:
        return False
    if tx.direction and tx.direction != "입금":
        return False
    return True


def match_member(content: str, members: list[Member]) -> tuple[Member | None, str]:
    text = content or ""
    stripped = strip_year_tags(text)
    haystacks = [text, stripped]

    full_hits = [
        m for m in members if m.name and any(m.name in h for h in haystacks)
    ]
    unique_full = list({m.name: m for m in full_hits}.values())
    if len(unique_full) == 1:
        return unique_full[0], "full"
    if len(unique_full) > 1:
        return None, "ambiguous_full"

    given_index: dict[str, list[Member]] = {}
    for member in members:
        given = given_name(member.name)
        if len(given) < 2:
            continue
        given_index.setdefault(given, []).append(member)

    given_hits: list[Member] = []
    for given, group in given_index.items():
        if any(given in h for h in haystacks):
            given_hits.extend(group)
    unique_given = list({m.name: m for m in given_hits}.values())
    if len(unique_given) == 1 and len(given_index.get(given_name(unique_given[0].name), [])) == 1:
        return unique_given[0], "given"
    if unique_given:
        return None, "ambiguous_given"
    return None, "none"


def infer_year(tx: BankTx, site_years: list[int]) -> tuple[int | None, str]:
    tagged = parse_year_tag(tx.content) or parse_year_tag(tx.memo)
    if tagged is not None:
        return tagged, "tag"
    if tx.when.month == 1:
        # 1월 조기납부 정액 200,000원은 당해 연도 회비로 본다.
        if abs(tx.amount) == JANUARY_EARLY_DUES:
            return tx.when.year, "january_early"
        return None, "january_ambiguous"
    return tx.when.year, "date"


def classify_deposit(tx: BankTx, matched: bool) -> str:
    if is_interest(tx):
        return "interest"
    amount = abs(tx.amount)
    if amount in STANDARD_DUES:
        return "dues"
    if 0 < amount <= FULL_DUES and (matched or "회비" in (tx.content or "")):
        return "partial"
    if 0 < amount < PAID_THRESHOLD:
        return "partial_unmatched"
    return "other"


def recorded_covers(cell: str, amount: int) -> bool:
    kind, value = parse_due_cell(cell)
    if kind != "amount" or value is None:
        return False
    return value == amount


def proposed_status(member: Member, year: int, amount: int, site_years: list[int]) -> str | None:
    if amount < PAID_THRESHOLD:
        return None
    # 표에 다음 해 열이 미리 있어도, 아직 시작하지 않은 연도는 당해로 보지 않는다.
    started = [y for y in site_years if y <= year]
    latest = max(started) if started else (max(site_years) if site_years else year)
    if year != latest:
        return None
    if "미납" in (member.status or ""):
        return "활동"
    return None


def reconcile(bank: BankExport, site: SiteState) -> Report:
    report = Report(
        bank_balance=bank.latest_balance,
        bank_date=bank.latest_date,
        site_balance=site.balance,
        site_date=site.as_of,
    )
    report.balance_match = (
        bank.latest_balance is not None
        and site.balance is not None
        and bank.latest_balance == site.balance
        and bank.latest_date == site.as_of
    )
    if not report.balance_match:
        report.proposed_balance = bank.latest_balance
        report.proposed_date = bank.latest_date

    pending_cells: dict[tuple[str, int], int] = {}

    for tx in bank.transactions:
        if not is_deposit(tx):
            report.ignored.append(
                Finding(
                    kind="withdrawal",
                    date=tx.date_iso,
                    amount=tx.amount,
                    content=tx.content,
                    reason="출금 또는 입금이 아닌 거래",
                    row=tx.row,
                )
            )
            continue
        if is_interest(tx):
            report.ignored.append(
                Finding(
                    kind="interest",
                    date=tx.date_iso,
                    amount=tx.amount,
                    content=tx.content,
                    reason="예금이자",
                    row=tx.row,
                )
            )
            continue

        member, match_how = match_member(tx.content, site.members)
        klass = classify_deposit(tx, matched=member is not None)
        if klass == "other":
            report.review.append(
                Finding(
                    kind="other",
                    date=tx.date_iso,
                    amount=tx.amount,
                    content=tx.content,
                    member=member.name if member else None,
                    match=match_how,
                    reason="회비로 보기 어려운 입금",
                    row=tx.row,
                )
            )
            continue
        if klass == "partial_unmatched" or member is None:
            reason = "회원 이름을 특정하지 못함"
            if match_how.startswith("ambiguous"):
                reason = "이름이 여러 회원과 겹침"
            report.review.append(
                Finding(
                    kind="unmatched",
                    date=tx.date_iso,
                    amount=tx.amount,
                    content=tx.content,
                    match=match_how,
                    reason=reason,
                    row=tx.row,
                )
            )
            continue
        if member.withdrawn() or member.exempt():
            report.review.append(
                Finding(
                    kind="special_member",
                    date=tx.date_iso,
                    amount=tx.amount,
                    content=tx.content,
                    member=member.name,
                    match=match_how,
                    reason="탈퇴 또는 면제 회원 입금",
                    row=tx.row,
                )
            )
            continue

        year, year_how = infer_year(tx, site.years)
        if year_how == "january_ambiguous":
            report.review.append(
                Finding(
                    kind="january_ambiguous",
                    date=tx.date_iso,
                    amount=tx.amount,
                    content=tx.content,
                    member=member.name,
                    match=match_how,
                    reason="1월 입금 중 200,000원이 아닌 금액은 전년도 지연 납부일 수 있어 연도를 추정하지 않음",
                    row=tx.row,
                )
            )
            continue
        if year is None:
            report.review.append(
                Finding(
                    kind="year_unknown",
                    date=tx.date_iso,
                    amount=tx.amount,
                    content=tx.content,
                    member=member.name,
                    match=match_how,
                    reason="회비 연도를 알 수 없음",
                    row=tx.row,
                )
            )
            continue
        if year not in site.years:
            report.already.append(
                Finding(
                    kind="out_of_range",
                    date=tx.date_iso,
                    amount=tx.amount,
                    content=tx.content,
                    member=member.name,
                    year=year,
                    match=match_how,
                    reason=f"사이트 연도 열({', '.join(str(y) for y in site.years)})에 없는 과거/범위 밖 연도",
                    row=tx.row,
                )
            )
            continue

        cell = member.cell(year)
        kind, recorded = parse_due_cell(cell)
        finding = Finding(
            kind=klass,
            date=tx.date_iso,
            amount=tx.amount,
            content=tx.content,
            member=member.name,
            year=year,
            match=match_how,
            site_cell=cell,
            row=tx.row,
        )
        key = (member.name, year)
        if recorded_covers(cell, tx.amount):
            finding.reason = "사이트에 이미 반영됨"
            report.already.append(finding)
            continue
        if kind == "amount" and recorded is not None and recorded != tx.amount:
            finding.reason = (
                f"사이트 칸은 {cell or '(빈칸)'} 인데 입금은 {format_won(tx.amount)}원"
            )
            report.review.append(finding)
            continue
        if key in pending_cells:
            finding.reason = "같은 회원·연도에 이미 반영 제안이 있음"
            report.review.append(finding)
            continue

        finding.proposed_cell = format_won(tx.amount)
        finding.proposed_status = proposed_status(member, year, tx.amount, site.years)
        finding.reason = "사이트에 아직 없는 회비 입금"
        pending_cells[key] = tx.amount
        report.new.append(finding)

    return report


def render_text(report: Report, bank: BankExport, site: SiteState) -> str:
    lines: list[str] = []
    lines.append("카카오뱅크 회비 대조 결과")
    lines.append(f"- 거래 파일: {bank.path}")
    lines.append(f"- 사이트: {site.path}")
    if bank.account_name:
        lines.append(f"- 예금주: {bank.account_name}")
    if bank.period:
        lines.append(f"- 조회기간: {bank.period}")
    lines.append(f"- 헤더 행: {bank.header_row}행 ('거래일시' 기준)")
    lines.append("")

    lines.append("1) 이미 사이트에 반영된 회비 입금")
    reflected = [f for f in report.already if f.kind != "out_of_range"]
    historical = [f for f in report.already if f.kind == "out_of_range"]
    if not reflected:
        lines.append("  (없음)")
    for item in reflected:
        lines.append(
            f"  - {item.date} {item.member} {format_won(item.amount)}원 "
            f"({item.year}년, 내용: {item.content or '-'}) "
            f"사이트 칸: {item.site_cell or '(빈칸)'}"
        )
    if historical:
        lines.append("  · 사이트 연도 열 범위 밖")
        for item in historical:
            lines.append(
                f"    - {item.date} {item.member} {format_won(item.amount)}원 "
                f"({item.year}년, 내용: {item.content or '-'})"
            )
    lines.append("")

    lines.append("2) 사이트에 아직 없는 회비 입금 (반영 제안)")
    if not report.new:
        lines.append("  (없음)")
    for item in report.new:
        status_bit = ""
        if item.proposed_status:
            status_bit = f", 상태 → {item.proposed_status}"
        lines.append(
            f"  - {item.date} {item.member} {item.year}년 칸 "
            f"'{item.site_cell or ''}' → '{item.proposed_cell}'"
            f"{status_bit} (내용: {item.content or '-'})"
        )
    lines.append("")

    lines.append("3) 확인이 필요한 입금")
    if not report.review:
        lines.append("  (없음)")
    for item in report.review:
        who = item.member or "회원 미상"
        year_bit = f", {item.year}년" if item.year else ""
        lines.append(
            f"  - {item.date} {format_won(item.amount)}원 {who}{year_bit} "
            f"/ 내용: {item.content or '-'} / {item.reason}"
        )
    lines.append("")

    lines.append("4) 잔액 대조")
    bank_bal = (
        f"{format_won(report.bank_balance)}원" if report.bank_balance is not None else "확인 불가"
    )
    site_bal = (
        f"{format_won(report.site_balance)}원" if report.site_balance is not None else "확인 불가"
    )
    lines.append(f"  - 통장 마지막 잔액: {bank_bal} ({report.bank_date or '날짜 없음'})")
    lines.append(f"  - 사이트 현재 잔액: {site_bal} (기준일 {report.site_date or '없음'})")
    if report.balance_match:
        lines.append("  - 잔액과 기준일이 사이트와 같습니다.")
    else:
        if report.proposed_balance is not None:
            lines.append(
                f"  - 제안: 현재 잔액 → {format_won(report.proposed_balance)}원, "
                f"기준일 → {report.proposed_date}"
            )
        else:
            lines.append("  - 통장 잔액을 읽지 못해 잔액 변경을 제안하지 않습니다.")
    lines.append("")

    interest_n = sum(1 for f in report.ignored if f.kind == "interest")
    withdrawal_n = sum(1 for f in report.ignored if f.kind == "withdrawal")
    lines.append(f"제외: 예금이자 {interest_n}건, 출금 {withdrawal_n}건")
    lines.append("기본값은 보고만 하며 파일을 수정하지 않습니다.")
    return "\n".join(lines) + "\n"


def report_to_json(report: Report, bank: BankExport, site: SiteState) -> dict[str, Any]:
    def dump(items: list[Finding]) -> list[dict[str, Any]]:
        return [asdict(item) for item in items]

    return {
        "source": str(bank.path),
        "site": str(site.path),
        "header_row": bank.header_row,
        "already_reflected": dump([f for f in report.already if f.kind != "out_of_range"]),
        "out_of_range": dump([f for f in report.already if f.kind == "out_of_range"]),
        "new_deposits": dump(report.new),
        "needs_review": dump(report.review),
        "ignored": dump(report.ignored),
        "balance": {
            "bank_balance": report.bank_balance,
            "bank_date": report.bank_date,
            "site_balance": report.site_balance,
            "site_date": report.site_date,
            "match": report.balance_match,
            "proposed_balance": report.proposed_balance,
            "proposed_date": report.proposed_date,
        },
    }


def _replace_member_row(html: str, member: Member, updates: dict[int, str], new_status: str | None, years: list[int]) -> str:
    old_row = json.dumps(member.raw, ensure_ascii=False, separators=(",", ":"))
    # 원본은 쉼표 뒤 공백이 있을 수 있다.
    pattern = re.compile(
        r"\[\s*" + r"\s*,\s*".join(re.escape(json.dumps(c, ensure_ascii=False)) for c in member.raw) + r"\s*\]"
    )
    match = pattern.search(html)
    if not match:
        raise ValueError(f"회원 행을 찾지 못했습니다: {member.name}")
    new_cells = list(member.raw)
    for year, value in updates.items():
        idx = 2 + years.index(year)
        if idx < len(new_cells) - 1:
            new_cells[idx] = value
    if new_status is not None:
        new_cells[-1] = new_status
    new_row = "[" + ",".join(json.dumps(c, ensure_ascii=False) for c in new_cells) + "]"
    return html[: match.start()] + new_row + html[match.end() :]


def apply_report(site: SiteState, report: Report) -> str:
    html = site.html
    by_member: dict[str, list[Finding]] = {}
    for item in report.new:
        if item.member:
            by_member.setdefault(item.member, []).append(item)

    members_by_name = {m.name: m for m in site.members}
    for name, items in by_member.items():
        member = members_by_name[name]
        updates = {item.year: item.proposed_cell for item in items if item.year and item.proposed_cell}
        status = next((item.proposed_status for item in items if item.proposed_status), None)
        html = _replace_member_row(html, member, updates, status, site.years)

    if report.proposed_balance is not None:
        html, n = BALANCE_RE.subn(
            rf"\g<1>{format_won(report.proposed_balance)}원\g<3>",
            html,
            count=1,
        )
        if n != 1:
            raise ValueError("사이트에서 '현재 잔액' 표시를 한 곳만 바꾸지 못했습니다.")
    if report.proposed_date:
        html, n = ASOF_RE.subn(f"기준일 {report.proposed_date}", html, count=1)
        if n != 1:
            raise ValueError("사이트에서 '기준일' 표시를 한 곳만 바꾸지 못했습니다.")
    return html


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="카카오뱅크 거래내역과 사이트 회비 명단을 대조합니다. 기본값은 보고만 합니다."
    )
    parser.add_argument("xlsx", type=Path, help="카카오뱅크 거래내역 .xlsx 경로")
    parser.add_argument(
        "--html",
        type=Path,
        default=repo_root() / "public" / "index.html",
        help="회원 명단이 있는 index.html 경로 (기본: public/index.html)",
    )
    parser.add_argument("--json", action="store_true", help="결과를 JSON으로 출력")
    parser.add_argument(
        "--apply",
        action="store_true",
        help="제안된 회원 칸과 잔액/기준일을 index.html에 반영 (기본은 수정하지 않음)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if not args.xlsx.is_file():
        print(f"거래 파일을 찾을 수 없습니다: {args.xlsx}", file=sys.stderr)
        return 2
    if not args.html.is_file():
        print(f"사이트 파일을 찾을 수 없습니다: {args.html}", file=sys.stderr)
        return 2

    bank = parse_kakaobank_xlsx(args.xlsx)
    site = parse_site(args.html)
    report = reconcile(bank, site)

    if args.json:
        print(json.dumps(report_to_json(report, bank, site), ensure_ascii=False, indent=2))
    else:
        print(render_text(report, bank, site), end="")

    if args.apply:
        new_html = apply_report(site, report)
        if new_html == site.html:
            print("반영할 변경이 없어 index.html을 그대로 두었습니다.", file=sys.stderr)
        else:
            args.html.write_text(new_html, encoding="utf-8")
            print(f"index.html에 반영했습니다: {args.html}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
