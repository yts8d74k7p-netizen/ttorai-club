#!/usr/bin/env python3
"""카카오뱅크 대조 스크립트 테스트. 실제 통장 파일은 쓰지 않는다."""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook

import reconcile_kakaobank as rec


SYNTHETIC_HTML = """<!DOCTYPE html>
<html lang="ko">
<body>
  <div>현재 잔액</div>
  <div class="text-4xl font-bold">1,000,000원</div>
  <div>기준일 2026-01-01</div>
  <table id="membersTable">
    <thead>
      <tr>
        <th>성명</th>
        <th>비고</th>
        <th>2024</th>
        <th>2025</th>
        <th>2026</th>
        <th>상태</th>
      </tr>
    </thead>
  </table>
<script>
const members = [
  ["홍길동","","200,000","200,000","200,000","활동"],
  ["김테스트","","200,000","210,000","","기타 (2026 미납)"],
  ["박샘플","","240,000","240,000","","기타 (2026 미납)"],
  ["이보기","","200,000","200,000","200,000","활동"],
  ["최보기","","200,000","200,000","","기타 (2026 미납)"]
];
</script>
</body>
</html>
"""

SYNTHETIC_HTML_2027 = """<!DOCTYPE html>
<html lang="ko">
<body>
  <div>현재 잔액</div>
  <div class="text-4xl font-bold">1,000,000원</div>
  <div>기준일 2026-12-19</div>
  <table id="membersTable">
    <thead>
      <tr>
        <th>성명</th>
        <th>비고</th>
        <th>2024</th>
        <th>2025</th>
        <th>2026</th>
        <th>2027</th>
        <th>상태</th>
      </tr>
    </thead>
  </table>
<script>
const members = [
  ["홍길동","","200,000","200,000","200,000","","활동"],
  ["김테스트","","200,000","210,000","","","기타 (2026 미납)"],
  ["박샘플","","240,000","240,000","240,000","","활동"]
];
</script>
</body>
</html>
"""


def write_kakaobank_xlsx(
    path: Path,
    data_rows: list[tuple],
    header_row: int = 8,
    account_name: str = "홍길동",
) -> None:
    """카카오뱅크보내기 레이아웃의 합성 파일을 만든다. 이름은 가짜다."""
    wb = Workbook()
    ws = wb.active
    ws.title = "거래내역"
    ws["B1"] = "성명"
    ws["C1"] = account_name
    ws["D1"] = "조회기간"
    ws["E1"] = "2023.01.01 ~ 2026.12.31"
    ws["B2"] = "계좌번호"
    ws["C2"] = "000-***-******"
    ws["B3"] = "합성 테스트용 파일입니다. 실제 거래가 아닙니다."

    headers = ["거래일시", "구분", "거래금액", "거래 후 잔액", "거래구분", "내용", "메모"]
    for col, title in enumerate(headers, start=2):
        ws.cell(header_row, col, title)

    for offset, row in enumerate(data_rows):
        for col, value in enumerate(row, start=2):
            ws.cell(header_row + 1 + offset, col, value)
    wb.save(path)


class ReconcileTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.html_path = self.dir / "index.html"
        self.html_path.write_text(SYNTHETIC_HTML, encoding="utf-8")
        self.xlsx_path = self.dir / "synthetic_kakaobank.xlsx"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_parse_finds_header_by_label_not_row_number(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.03.02 10:00:00", "입금", 240000, 1240000, "일반입금", "김테스트(26년 회비)", None),
            ],
            header_row=11,
        )
        bank = rec.parse_kakaobank_xlsx(self.xlsx_path)
        self.assertEqual(bank.header_row, 11)
        self.assertEqual(len(bank.transactions), 1)
        tx = bank.transactions[0]
        self.assertEqual(tx.amount, 240000)
        self.assertEqual(tx.content, "김테스트(26년 회비)")
        self.assertEqual(tx.when, datetime(2026, 3, 2, 10, 0, 0))
        self.assertEqual(bank.latest_balance, 1240000)
        self.assertEqual(bank.latest_date, "2026-03-02")

    def test_parse_site_members_and_balance(self) -> None:
        site = rec.parse_site(self.html_path)
        self.assertEqual(site.years, [2024, 2025, 2026])
        self.assertEqual(site.members[0].name, "홍길동")
        self.assertEqual(site.members[1].cell(2026), "")
        self.assertEqual(site.balance, 1000000)
        self.assertEqual(site.as_of, "2026-01-01")

    def test_parse_real_index_html_members_shape(self) -> None:
        real = rec.repo_root() / "public" / "index.html"
        site = rec.parse_site(real)
        self.assertGreaterEqual(len(site.members), 1)
        self.assertEqual(site.years, [2024, 2025, 2026, 2027])
        self.assertTrue(all(len(m.raw) >= 7 for m in site.members))
        treasurer = next(m for m in site.members if m.name == "안봉식")
        self.assertEqual(treasurer.cell(2027), "-")
        withdrawn = next(m for m in site.members if m.name == "김지현")
        self.assertEqual(withdrawn.cell(2026), "-")
        self.assertEqual(withdrawn.cell(2027), "-")
        lee = next(m for m in site.members if m.name == "이준형")
        self.assertEqual(lee.cell(2024), "80,000")
        self.assertEqual(lee.cell(2025), "200,000")
        self.assertEqual(lee.cell(2026), "")
        self.assertEqual(lee.cell(2027), "")
        self.assertIsNotNone(site.balance)
        self.assertIsNotNone(site.as_of)

    def test_match_full_name_given_name_and_year_tag(self) -> None:
        site = rec.parse_site(self.html_path)
        member, how = rec.match_member("김테스트(26년 회비)", site.members)
        self.assertEqual(how, "full")
        self.assertEqual(member.name, "김테스트")

        member, how = rec.match_member("26년 길동", site.members)
        self.assertEqual(how, "given")
        self.assertEqual(member.name, "홍길동")

        self.assertEqual(rec.parse_year_tag("22년 길동"), 2022)
        self.assertEqual(rec.parse_year_tag("김테스트(26년 회비)"), 2026)
        self.assertEqual(rec.parse_year_tag("박샘플 2025년"), 2025)

    def test_given_name_ambiguous_when_shared(self) -> None:
        site = rec.parse_site(self.html_path)
        member, how = rec.match_member("보기", site.members)
        self.assertIsNone(member)
        self.assertEqual(how, "ambiguous_given")

    def test_january_200000_without_year_tag_is_same_year_dues(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.01.15 09:00:00", "입금", 200000, 1200000, "일반입금", "김테스트", None),
                ("2026.01.16 09:00:00", "입금", 200000, 1400000, "일반입금", "홍길동", None),
            ],
        )
        report = rec.reconcile(rec.parse_kakaobank_xlsx(self.xlsx_path), rec.parse_site(self.html_path))
        self.assertEqual(report.review, [])
        self.assertEqual(len(report.new), 1)
        self.assertEqual(report.new[0].member, "김테스트")
        self.assertEqual(report.new[0].year, 2026)
        self.assertEqual(report.new[0].proposed_cell, "200,000")
        self.assertEqual(len(report.already), 1)
        self.assertEqual(report.already[0].member, "홍길동")
        self.assertEqual(report.already[0].year, 2026)
        self.assertEqual(report.already[0].site_cell, "200,000")

    def test_january_200000_conflict_with_site_needs_review(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2025.01.10 09:00:00", "입금", 200000, 1200000, "일반입금", "김테스트", None),
            ],
        )
        report = rec.reconcile(rec.parse_kakaobank_xlsx(self.xlsx_path), rec.parse_site(self.html_path))
        self.assertEqual(report.new, [])
        self.assertEqual(len(report.review), 1)
        self.assertEqual(report.review[0].member, "김테스트")
        self.assertEqual(report.review[0].year, 2025)
        self.assertIn("210,000", report.review[0].reason)

    def test_january_non_200000_without_year_tag_is_ambiguous(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.01.15 09:00:00", "입금", 240000, 1240000, "일반입금", "박샘플", None),
            ],
        )
        report = rec.reconcile(rec.parse_kakaobank_xlsx(self.xlsx_path), rec.parse_site(self.html_path))
        self.assertEqual(report.new, [])
        self.assertEqual(report.already, [])
        self.assertEqual(len(report.review), 1)
        self.assertEqual(report.review[0].kind, "january_ambiguous")
        self.assertEqual(report.review[0].member, "박샘플")
        self.assertEqual(report.review[0].amount, 240000)

    def test_january_with_year_tag_is_not_ambiguous(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.01.15 09:00:00", "입금", 240000, 1240000, "일반입금", "박샘플(26년 회비)", None),
            ],
        )
        report = rec.reconcile(rec.parse_kakaobank_xlsx(self.xlsx_path), rec.parse_site(self.html_path))
        self.assertEqual(len(report.new), 1)
        self.assertEqual(report.new[0].member, "박샘플")
        self.assertEqual(report.new[0].year, 2026)
        self.assertEqual(report.new[0].proposed_cell, "240,000")
        self.assertEqual(report.new[0].proposed_status, "활동")

    def test_interest_is_excluded(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.03.01 00:10:00", "입금", 1152, 1001152, "예금이자", "입출금통장 이자", None),
                ("2026.03.02 10:00:00", "입금", 240000, 1241152, "일반입금", "박샘플", None),
            ],
        )
        report = rec.reconcile(rec.parse_kakaobank_xlsx(self.xlsx_path), rec.parse_site(self.html_path))
        self.assertEqual(sum(1 for f in report.ignored if f.kind == "interest"), 1)
        self.assertTrue(all(f.amount != 1152 for f in report.new + report.review + report.already))
        self.assertEqual(len(report.new), 1)
        self.assertEqual(report.new[0].member, "박샘플")

    def test_already_reflected_and_new_deposit(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.03.02 10:00:00", "입금", 200000, 1200000, "일반입금", "홍길동", None),
                ("2026.04.10 11:00:00", "입금", 210000, 1410000, "일반입금", "테스트", None),
            ],
        )
        report = rec.reconcile(rec.parse_kakaobank_xlsx(self.xlsx_path), rec.parse_site(self.html_path))
        self.assertEqual(len(report.already), 1)
        self.assertEqual(report.already[0].member, "홍길동")
        self.assertEqual(len(report.new), 1)
        self.assertEqual(report.new[0].member, "김테스트")
        self.assertEqual(report.new[0].year, 2026)
        self.assertEqual(report.new[0].match, "given")

    def test_balance_detection_against_site(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.03.02 10:00:00", "입금", 200000, 1200000, "일반입금", "홍길동", None),
                ("2026.03.03 12:00:00", "출금", -50000, 1150000, "일반출금", "테스트출금", None),
            ],
        )
        bank = rec.parse_kakaobank_xlsx(self.xlsx_path)
        self.assertEqual(bank.latest_balance, 1150000)
        self.assertEqual(bank.latest_date, "2026-03-03")
        report = rec.reconcile(bank, rec.parse_site(self.html_path))
        self.assertFalse(report.balance_match)
        self.assertEqual(report.proposed_balance, 1150000)
        self.assertEqual(report.proposed_date, "2026-03-03")

    def test_default_cli_does_not_modify_html(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.03.02 10:00:00", "입금", 240000, 1240000, "일반입금", "김테스트(26년 회비)", None),
            ],
        )
        before = self.html_path.read_text(encoding="utf-8")
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            rc = rec.main([str(self.xlsx_path), "--html", str(self.html_path)])
        self.assertEqual(rc, 0)
        self.assertEqual(self.html_path.read_text(encoding="utf-8"), before)

    def test_apply_updates_member_cell_and_balance(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.03.02 10:00:00", "입금", 240000, 1240000, "일반입금", "김테스트(26년 회비)", None),
            ],
        )
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            rc = rec.main([str(self.xlsx_path), "--html", str(self.html_path), "--apply"])
        self.assertEqual(rc, 0)
        site = rec.parse_site(self.html_path)
        tested = next(m for m in site.members if m.name == "김테스트")
        self.assertEqual(tested.cell(2026), "240,000")
        self.assertEqual(tested.status, "활동")
        self.assertEqual(site.balance, 1240000)
        self.assertEqual(site.as_of, "2026-03-02")

    def test_json_output_contains_sections(self) -> None:
        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.03.01 00:10:00", "입금", 1152, 1001152, "예금이자", "입출금통장 이자", None),
            ],
        )
        bank = rec.parse_kakaobank_xlsx(self.xlsx_path)
        site = rec.parse_site(self.html_path)
        payload = rec.report_to_json(rec.reconcile(bank, site), bank, site)
        self.assertIn("already_reflected", payload)
        self.assertIn("new_deposits", payload)
        self.assertIn("needs_review", payload)
        self.assertIn("balance", payload)
        json.dumps(payload)

    def test_2027_column_maps_2027_deposit_and_keeps_2026_status_rule(self) -> None:
        html_2027 = self.dir / "index_2027.html"
        html_2027.write_text(SYNTHETIC_HTML_2027, encoding="utf-8")
        site = rec.parse_site(html_2027)
        self.assertEqual(site.years, [2024, 2025, 2026, 2027])
        self.assertEqual(site.members[0].cell(2027), "")
        self.assertEqual(site.members[1].cell(2026), "")

        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2026.12.20 10:00:00", "입금", 240000, 1240000, "일반입금", "김테스트(26년 회비)", None),
            ],
        )
        report_2026 = rec.reconcile(rec.parse_kakaobank_xlsx(self.xlsx_path), site)
        self.assertEqual(len(report_2026.new), 1)
        self.assertEqual(report_2026.new[0].year, 2026)
        self.assertEqual(report_2026.new[0].proposed_cell, "240,000")
        self.assertEqual(report_2026.new[0].proposed_status, "활동")

        write_kakaobank_xlsx(
            self.xlsx_path,
            [
                ("2027.01.15 09:00:00", "입금", 200000, 1200000, "일반입금", "홍길동", None),
                ("2027.03.02 10:00:00", "입금", 240000, 1440000, "일반입금", "박샘플(27년 회비)", None),
            ],
        )
        report_2027 = rec.reconcile(rec.parse_kakaobank_xlsx(self.xlsx_path), site)
        years = {(item.member, item.year, item.proposed_cell) for item in report_2027.new}
        self.assertEqual(
            years,
            {("홍길동", 2027, "200,000"), ("박샘플", 2027, "240,000")},
        )

        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            rc = rec.main([str(self.xlsx_path), "--html", str(html_2027), "--apply"])
        self.assertEqual(rc, 0)
        applied = rec.parse_site(html_2027)
        hong = next(m for m in applied.members if m.name == "홍길동")
        park = next(m for m in applied.members if m.name == "박샘플")
        self.assertEqual(hong.cell(2026), "200,000")
        self.assertEqual(hong.cell(2027), "200,000")
        self.assertEqual(park.cell(2027), "240,000")
        self.assertEqual(hong.status, "활동")


if __name__ == "__main__":
    unittest.main()
