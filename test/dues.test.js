'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dues = require('../public/dues.js');

const INDEX_HTML = path.join(__dirname, '..', 'public', 'index.html');

function loadMembersFromIndex() {
  const html = fs.readFileSync(INDEX_HTML, 'utf8');
  const match = html.match(/const members = (\[[\s\S]*?\]);/);
  assert.ok(match, 'members array must stay in public/index.html');
  return new Function('return ' + match[1])();
}

function member(name) {
  const found = loadMembersFromIndex().find((row) => row[0] === name);
  assert.ok(found, 'missing member ' + name);
  return found;
}

describe('회칙 제3조 period table', () => {
  const cases = [
    { month: 1, amount: 200000, label: '1월 내 할인' },
    { month: 2, amount: 210000, label: '1분기 할인' },
    { month: 3, amount: 210000, label: '1분기 할인' },
    { month: 4, amount: 220000, label: '2분기 할인' },
    { month: 5, amount: 220000, label: '2분기 할인' },
    { month: 6, amount: 220000, label: '2분기 할인' },
    { month: 7, amount: 230000, label: '3분기 할인' },
    { month: 8, amount: 230000, label: '3분기 할인' },
    { month: 9, amount: 230000, label: '3분기 할인' },
    { month: 10, amount: 240000, label: '4분기 정가' },
    { month: 11, amount: 240000, label: '4분기 정가' },
    { month: 12, amount: 240000, label: '4분기 정가' }
  ];

  for (const row of cases) {
    test(row.month + '월 → ' + row.amount + '원 / ' + row.label, () => {
      assert.deepEqual(dues.periodForMonth(row.month), {
        amount: row.amount,
        label: row.label
      });
    });
  }

  test('month may be a numeric string, matching the SMS month <select>', () => {
    assert.deepEqual(dues.periodForMonth('1'), { amount: 200000, label: '1월 내 할인' });
    assert.deepEqual(dues.periodForMonth('12'), { amount: 240000, label: '4분기 정가' });
  });
});

describe('period boundaries (month only; day of month is unused)', () => {
  test('January vs February: Jan 31 and Feb 1 differ only by month number', () => {
    assert.equal(dues.periodForMonth(1).amount, 200000);
    assert.equal(dues.periodForMonth(2).amount, 210000);
    assert.notEqual(dues.periodForMonth(1).amount, dues.periodForMonth(2).amount);
  });

  test('March vs April: Mar 31 is 1분기, Apr 1 is 2분기', () => {
    assert.deepEqual(dues.periodForMonth(3), { amount: 210000, label: '1분기 할인' });
    assert.deepEqual(dues.periodForMonth(4), { amount: 220000, label: '2분기 할인' });
  });

  test('June vs July: Jun 30 is 2분기, Jul 1 is 3분기', () => {
    assert.deepEqual(dues.periodForMonth(6), { amount: 220000, label: '2분기 할인' });
    assert.deepEqual(dues.periodForMonth(7), { amount: 230000, label: '3분기 할인' });
  });

  test('September vs October: Sep 30 is 3분기, Oct 1 is 4분기 정가', () => {
    assert.deepEqual(dues.periodForMonth(9), { amount: 230000, label: '3분기 할인' });
    assert.deepEqual(dues.periodForMonth(10), { amount: 240000, label: '4분기 정가' });
  });

  test('December stays at 4분기 정가 240,000원', () => {
    assert.deepEqual(dues.periodForMonth(12), { amount: 240000, label: '4분기 정가' });
  });
});

describe('amount formatting and due-cell parsing', () => {
  test('won inserts thousands separators', () => {
    assert.equal(dues.won(0), '0');
    assert.equal(dues.won(200000), '200,000');
    assert.equal(dues.won(240000), '240,000');
    assert.equal(dues.won(160000), '160,000');
  });

  test('won rounds to the nearest integer before formatting', () => {
    assert.equal(dues.won(1234.6), '1,235');
  });

  test('empty string and whitespace-only cells are unpaid empties', () => {
    assert.deepEqual(dues.parseDueCell(''), { kind: 'empty' });
    assert.deepEqual(dues.parseDueCell('   '), { kind: 'empty' });
  });

  test('comma-formatted strings like "200,000" parse as amounts', () => {
    assert.deepEqual(dues.parseDueCell('200,000'), { kind: 'amount', value: 200000 });
    assert.deepEqual(dues.parseDueCell('210,000'), { kind: 'amount', value: 210000 });
    assert.deepEqual(dues.parseDueCell(' 80,000 '), { kind: 'amount', value: 80000 });
    assert.deepEqual(dues.parseDueCell('200,000원'), { kind: 'amount', value: 200000 });
  });

  test('plain digit strings parse as amounts', () => {
    assert.deepEqual(dues.parseDueCell('200000'), { kind: 'amount', value: 200000 });
    assert.deepEqual(dues.parseDueCell('0'), { kind: 'amount', value: 0 });
  });

  test('dash, 탈퇴, missing, and non-numeric cells are not amounts', () => {
    assert.deepEqual(dues.parseDueCell('-'), { kind: 'na' });
    assert.deepEqual(dues.parseDueCell('탈퇴'), { kind: 'na' });
    assert.deepEqual(dues.parseDueCell(null), { kind: 'missing' });
    assert.deepEqual(dues.parseDueCell(undefined), { kind: 'missing' });
    assert.deepEqual(dues.parseDueCell('200000.0'), { kind: 'na' });
  });
});

describe('paid threshold and year dues', () => {
  test('200,000원 or more counts as paid in full, including comma strings', () => {
    const paid = ['홍길동', '', '200,000', '200,000', '200,000', '', '활동'];
    const current = dues.dueForYear(paid, 2026, 12, true);
    assert.equal(current.show, false);
    assert.equal(current.amount, 0);
    assert.equal(current.paid, 200000);
  });

  test('199,999원 is below the paid threshold and leaves a remainder', () => {
    const partial = ['홍길동', '', '200,000', '200,000', '199999', '', '활동'];
    const current = dues.dueForYear(partial, 2026, 12, true);
    assert.equal(current.show, true);
    assert.equal(current.paid, 199999);
    assert.equal(current.amount, 240000 - 199999);
    assert.equal(current.partial, true);
  });

  test('current-year empty string uses the period amount for the reference month', () => {
    const unpaid = ['홍길동', '', '200,000', '200,000', '', '', '활동'];
    assert.equal(dues.dueForYear(unpaid, 2026, 1, true).amount, 200000);
    assert.equal(dues.dueForYear(unpaid, 2026, 2, true).amount, 210000);
    assert.equal(dues.dueForYear(unpaid, 2026, 4, true).amount, 220000);
    assert.equal(dues.dueForYear(unpaid, 2026, 7, true).amount, 230000);
    assert.equal(dues.dueForYear(unpaid, 2026, 10, true).amount, 240000);
  });

  test('prior-year empty string is charged at the full 240,000원, not the period discount', () => {
    const unpaid = ['홍길동', '', '200,000', '', '200,000', '', '활동'];
    const prior = dues.dueForYear(unpaid, 2025, 1, false);
    assert.equal(prior.show, true);
    assert.equal(prior.amount, 240000);
    assert.equal(prior.paid, 0);
    assert.equal(prior.partial, false);
  });

  test('prior-year partial payment below 200,000 leaves 정가 minus paid', () => {
    const row = ['홍길동', '', '80,000', '200,000', '', '', '활동'];
    const prior = dues.dueForYear(row, 2024, 12, false);
    assert.equal(prior.show, true);
    assert.equal(prior.paid, 80000);
    assert.equal(prior.amount, 160000);
    assert.equal(prior.partial, true);
  });

  test('dash cells are treated as not applicable, not unpaid', () => {
    const row = ['홍길동', '', '-', '-', '-', '-', '활동'];
    const current = dues.dueForYear(row, 2026, 12, true);
    assert.equal(current.show, false);
    assert.equal(current.amount, 0);
  });
});

describe('collectUnpaid totals', () => {
  test('fully paid member has no current or prior unpaid and total 0', () => {
    const result = dues.collectUnpaid(member('김경태'), 2026, 12);
    assert.equal(result.current.show, false);
    assert.deepEqual(result.priors, []);
    assert.equal(result.total, 0);
  });

  test('current-year unpaid member uses the period amount and label', () => {
    const jan = dues.collectUnpaid(member('임동희'), 2026, 1);
    assert.equal(jan.current.show, true);
    assert.equal(jan.current.amount, 200000);
    assert.equal(jan.current.label, '1월 내 할인');
    assert.deepEqual(jan.priors, []);
    assert.equal(jan.total, 200000);

    const dec = dues.collectUnpaid(member('임동희'), 2026, 12);
    assert.equal(dec.current.amount, 240000);
    assert.equal(dec.current.label, '4분기 정가');
    assert.equal(dec.total, 240000);
  });

  test('권용환 2026 payment of 240,000원 is paid in full', () => {
    const result = dues.collectUnpaid(member('권용환'), 2026, 12);
    assert.equal(result.current.show, false);
    assert.equal(result.current.paid, 240000);
    assert.deepEqual(result.priors, []);
    assert.equal(result.total, 0);
    assert.equal(dues.memberSmsEligible(member('권용환'), 2026), false);
  });

  test('prior-year unpaid is listed separately and summed into the total', () => {
    const result = dues.collectUnpaid(member('이준형'), 2026, 12);
    assert.equal(result.current.show, true);
    assert.equal(result.current.amount, 240000);
    assert.equal(result.current.label, '4분기 정가');
    assert.deepEqual(result.priors, [
      { year: 2024, unpaid: 160000, partial: true, paid: 80000 }
    ]);
    assert.equal(result.total, 400000);
  });

  test('prior-year unpaid total follows the current-month period amount', () => {
    const jan = dues.collectUnpaid(member('이준형'), 2026, 1);
    assert.equal(jan.current.amount, 200000);
    assert.equal(jan.priors[0].unpaid, 160000);
    assert.equal(jan.total, 360000);

    const apr = dues.collectUnpaid(member('이준형'), 2026, 4);
    assert.equal(apr.total, 380000);
  });

  test('empty prior-year and current-year cells both count as unpaid', () => {
    const result = dues.collectUnpaid(member('황재윤'), 2026, 12);
    assert.equal(result.current.amount, 240000);
    assert.deepEqual(result.priors, [
      { year: 2025, unpaid: 240000, partial: false, paid: 0 }
    ]);
    assert.equal(result.total, 480000);
  });

  test('reference year 2025 treats 2025 as current and only earlier years as prior', () => {
    const result = dues.collectUnpaid(member('이준형'), 2025, 12);
    assert.equal(result.current.show, false);
    assert.equal(result.current.paid, 200000);
    assert.deepEqual(result.priors, [
      { year: 2024, unpaid: 160000, partial: true, paid: 80000 }
    ]);
    assert.equal(result.total, 160000);
  });
});

describe('SMS eligibility, treasurer exemption, withdrawn members', () => {
  test('총무 with 면제 in the note is not SMS-eligible', () => {
    const treasurer = member('안봉식');
    assert.equal(dues.memberIsExemptOrWithdrawn(treasurer), true);
    assert.equal(dues.memberSmsEligible(treasurer, 2026), false);
  });

  test('withdrawn 탈퇴 member is not SMS-eligible', () => {
    const withdrawn = member('김지현');
    assert.equal(dues.memberIsExemptOrWithdrawn(withdrawn), true);
    assert.equal(dues.memberSmsEligible(withdrawn, 2026), false);
  });

  test('fully paid active member is not SMS-eligible', () => {
    assert.equal(dues.memberSmsEligible(member('김경태'), 2026), false);
  });

  test('current-year unpaid, prior-year unpaid, and empty-string unpaid members are eligible', () => {
    assert.equal(dues.memberSmsEligible(member('이준형'), 2026), true);
    assert.equal(dues.memberSmsEligible(member('임동희'), 2026), true);
    assert.equal(dues.memberSmsEligible(member('황재윤'), 2026), true);
  });

  test('eligibility ignores due years after the given calendar year', () => {
    const futureUnpaid = ['홍길동', '', '200,000', '200,000', '', '', '활동'];
    assert.equal(dues.memberSmsEligible(futureUnpaid, 2025), false);
    assert.equal(dues.memberSmsEligible(futureUnpaid, 2026), true);
  });

  test('comma-formatted paid cells do not make a member SMS-eligible', () => {
    const paid = ['홍길동', '', '200,000', '210,000', '240,000', '', '활동'];
    assert.equal(dues.memberSmsEligible(paid, 2026), false);
  });

  test('empty-string current-year amount makes an otherwise paid member eligible', () => {
    const unpaid = ['홍길동', '', '200,000', '200,000', '', '', '활동'];
    assert.equal(dues.memberSmsEligible(unpaid, 2026), true);
  });
});

describe('live roster characterization', () => {
  test('members array stays in index.html with the current unpaid set', () => {
    const members = loadMembersFromIndex();
    const eligible = members
      .filter((row) => dues.memberSmsEligible(row, 2026))
      .map((row) => row[0]);
    assert.deepEqual(eligible, ['이준형', '임동희', '황재윤']);
  });

  test('December 2026 SMS totals for unpaid members match the live page', () => {
    assert.equal(dues.collectUnpaid(member('권용환'), 2026, 12).total, 0);
    assert.equal(dues.collectUnpaid(member('이준형'), 2026, 12).total, 400000);
    assert.equal(dues.collectUnpaid(member('임동희'), 2026, 12).total, 240000);
    assert.equal(dues.collectUnpaid(member('황재윤'), 2026, 12).total, 480000);
  });

  test('members table includes a 2027 column that starts empty except exempt or withdrawn', () => {
    assert.deepEqual(dues.DUE_YEARS, [2024, 2025, 2026, 2027]);
    const members = loadMembersFromIndex();
    for (const row of members) {
      assert.equal(row.length, 7, row[0] + ' row should be 성명, 비고, 2024-2027, 상태');
    }
    assert.equal(member('안봉식')[5], '-');
    assert.equal(member('김지현')[5], '-');
    const active = members.filter((row) => row[0] !== '안봉식' && row[0] !== '김지현');
    assert.ok(active.every((row) => row[5] === ''));
    assert.deepEqual(member('이준형').slice(2, 5), ['80,000', '200,000', '']);
    assert.deepEqual(member('김경태').slice(2, 5), ['200,000', '200,000', '200,000']);
    assert.deepEqual(member('권용환').slice(2, 5), ['210,000', '200,000', '240,000']);
    assert.equal(member('권용환')[6], '활동');
  });
});

describe('reference date keeps December 2026 unchanged and starts 2027 in January', () => {
  test('referenceYear reads a Date, a year number, and an ISO date string', () => {
    assert.equal(dues.referenceYear(new Date('2026-12-22T00:00:00Z')), 2026);
    assert.equal(dues.referenceYear(2026), 2026);
    assert.equal(dues.referenceYear('2027-01-01'), 2027);
  });

  test('December 2026 ignores the empty 2027 column for eligibility and totals', () => {
    const dec = new Date(2026, 11, 22);
    assert.equal(dues.memberSmsEligible(member('김경태'), dec), false);
    assert.equal(dues.memberSmsEligible(member('김경태'), 2026), false);
    assert.equal(dues.collectUnpaid(member('김경태'), 2026, 12).total, 0);
    assert.equal(dues.collectUnpaid(member('이준형'), dec.getFullYear(), 12).total, 400000);
    const eligible = loadMembersFromIndex()
      .filter((row) => dues.memberSmsEligible(row, dec))
      .map((row) => row[0]);
    assert.deepEqual(eligible, ['이준형', '임동희', '황재윤']);
  });

  test('January 2027 empty 2027 cell is unpaid 200,000 plus prior blanks at 240,000', () => {
    const jan = new Date(2027, 0, 1);
    const paidThrough2026 = dues.collectUnpaid(member('김경태'), jan, 1);
    assert.equal(paidThrough2026.current.show, true);
    assert.equal(paidThrough2026.current.amount, 200000);
    assert.equal(paidThrough2026.current.label, '1월 내 할인');
    assert.deepEqual(paidThrough2026.priors, []);
    assert.equal(paidThrough2026.total, 200000);
    assert.equal(dues.memberSmsEligible(member('김경태'), jan), true);

    const blank2026 = dues.collectUnpaid(member('임동희'), 2027, 1);
    assert.equal(blank2026.current.amount, 200000);
    assert.deepEqual(blank2026.priors, [
      { year: 2026, unpaid: 240000, partial: false, paid: 0 }
    ]);
    assert.equal(blank2026.total, 440000);

    const lee = dues.collectUnpaid(member('이준형'), 2027, 1);
    assert.equal(lee.current.amount, 200000);
    assert.deepEqual(lee.priors, [
      { year: 2024, unpaid: 160000, partial: true, paid: 80000 },
      { year: 2026, unpaid: 240000, partial: false, paid: 0 }
    ]);
    assert.equal(lee.total, 600000);
  });

  test('member who pays 2027 is complete once prior years are paid', () => {
    const paid2027 = ['김경태', '', '200,000', '200,000', '200,000', '200,000', '활동'];
    const result = dues.collectUnpaid(paid2027, 2027, 1);
    assert.equal(result.current.show, false);
    assert.equal(result.current.paid, 200000);
    assert.deepEqual(result.priors, []);
    assert.equal(result.total, 0);
    assert.equal(dues.memberSmsEligible(paid2027, 2027), false);
  });
});

describe('module loading', () => {
  test('classic script assigns the same API on a browser-like global', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'dues.js'), 'utf8');
    const context = { console };
    context.globalThis = context;
    vm.runInNewContext(source, context);
    assert.equal(typeof context.periodForMonth, 'function');
    assert.equal(typeof context.collectUnpaid, 'function');
    assert.equal(typeof context.listUnpaidByYear, 'function');
    assert.equal(typeof context.won, 'function');
    assert.equal(typeof context.referenceYear, 'function');
    assert.equal(typeof context.memberStatus, 'function');
    assert.equal(context.periodForMonth(1).amount, 200000);
    assert.equal(context.DUE_YEARS.join(','), '2024,2025,2026,2027');
  });
});

describe('listUnpaidByYear groups unpaid names by calendar year', () => {
  test('live roster as of 2026-12-19 lists only years through 2026', () => {
    const groups = dues.listUnpaidByYear(loadMembersFromIndex(), '2026-12-19');
    assert.deepEqual(groups, [
      { year: 2024, names: ['이준형'] },
      { year: 2025, names: ['황재윤'] },
      { year: 2026, names: ['이준형', '임동희', '황재윤'] }
    ]);
  });

  test('December 2026 ignores empty 2027 cells', () => {
    const groups = dues.listUnpaidByYear(loadMembersFromIndex(), new Date(2026, 11, 19));
    assert.equal(groups.some((row) => row.year === 2027), false);
    assert.deepEqual(
      groups.find((row) => row.year === 2026).names,
      ['이준형', '임동희', '황재윤']
    );
  });

  test('partial payment below 200,000 counts as unpaid for that year', () => {
    const groups = dues.listUnpaidByYear(loadMembersFromIndex(), 2026);
    const year2024 = groups.find((row) => row.year === 2024);
    assert.deepEqual(year2024.names, ['이준형']);
    assert.equal(dues.dueForYear(member('이준형'), 2024, 12, false).show, true);
    assert.equal(dues.memberSmsEligible(member('이준형'), 2026), true);
  });

  test('200,000원 or more is paid in full and is not listed', () => {
    const groups = dues.listUnpaidByYear(loadMembersFromIndex(), 2026);
    const listed = groups.flatMap((row) => row.names);
    assert.equal(listed.includes('김경태'), false);
    assert.equal(listed.includes('김성민'), false);
    assert.equal(listed.includes('이동현'), false);
  });

  test('총무 면제 and 탈퇴 members are never listed', () => {
    const groups = dues.listUnpaidByYear(loadMembersFromIndex(), 2026);
    const listed = groups.flatMap((row) => row.names);
    assert.equal(listed.includes('안봉식'), false);
    assert.equal(listed.includes('김지현'), false);
    assert.equal(dues.memberIsExemptOrWithdrawn(member('안봉식')), true);
    assert.equal(dues.memberIsExemptOrWithdrawn(member('김지현')), true);
  });

  test('reference year 2025 omits later years and still flags 2024 partial payment', () => {
    const groups = dues.listUnpaidByYear(loadMembersFromIndex(), 2025);
    assert.deepEqual(groups.map((row) => row.year), [2024, 2025]);
    assert.deepEqual(groups.find((row) => row.year === 2024).names, ['이준형']);
    assert.deepEqual(groups.find((row) => row.year === 2025).names, ['황재윤']);
  });

  test('January 2027 includes empty 2027 cells for active unpaid members', () => {
    const groups = dues.listUnpaidByYear(loadMembersFromIndex(), '2027-01-01');
    assert.deepEqual(groups.map((row) => row.year), [2024, 2025, 2026, 2027]);
    const year2027 = groups.find((row) => row.year === 2027).names;
    assert.equal(year2027.includes('안봉식'), false);
    assert.equal(year2027.includes('김지현'), false);
    assert.ok(year2027.includes('김경태'));
    assert.ok(year2027.includes('권용환'));
    assert.deepEqual(
      groups.find((row) => row.year === 2026).names,
      ['이준형', '임동희', '황재윤']
    );
  });

  test('a year with nobody unpaid is kept with an empty names list', () => {
    const paid = [
      ['홍길동', '', '200,000', '200,000', '200,000', '', '활동'],
      ['김철수', '', '210,000', '200,000', '240,000', '', '활동']
    ];
    assert.deepEqual(dues.listUnpaidByYear(paid, 2026), [
      { year: 2024, names: [] },
      { year: 2025, names: [] },
      { year: 2026, names: [] }
    ]);
  });

  test('dash cells are not unpaid, matching dueForYear', () => {
    const row = ['홍길동', '', '-', '-', '-', '-', '활동'];
    const groups = dues.listUnpaidByYear([row], 2026);
    assert.deepEqual(groups, [
      { year: 2024, names: [] },
      { year: 2025, names: [] },
      { year: 2026, names: [] }
    ]);
  });

  test('withdrawn member with an unpaid prior year is still omitted', () => {
    const withdrawn = ['김지현', '2025 탈퇴', '', '탈퇴', '-', '-', '탈퇴'];
    const groups = dues.listUnpaidByYear([withdrawn], 2026);
    assert.deepEqual(groups.flatMap((row) => row.names), []);
  });
});

describe('dashboard unpaid-by-year markup', () => {
  test('dashboard card has a Korean heading and list target for yearly unpaid names', () => {
    const html = fs.readFileSync(INDEX_HTML, 'utf8');
    assert.match(html, /연도별 미납자/);
    assert.match(html, /id="unpaidByYearList"/);
    assert.match(html, /listUnpaidByYear/);
  });
});

describe('known quirks kept as current behavior', () => {
  test('reference year missing from DUE_YEARS is treated as unpaid at the period amount', () => {
    const paidThroughTable = ['김경태', '', '200,000', '200,000', '200,000', '200,000', '활동'];
    const result = dues.collectUnpaid(paidThroughTable, 2028, 12);
    assert.equal(result.current.show, true);
    assert.equal(result.current.amount, 240000);
    assert.equal(result.total, 240000);
  });

  test('collectUnpaid itself does not apply the treasurer exemption', () => {
    const treasurer = member('안봉식');
    const result = dues.collectUnpaid(treasurer, 2026, 12);
    assert.equal(result.total, 0);
    assert.equal(dues.memberSmsEligible(treasurer, 2026), false);
    assert.equal(dues.memberSmsEligible(treasurer, 2027), false);
  });

  test('SMS eligibility should notice unpaid dues for a calendar year that is not yet a members-table column (e.g. 2027)', () => {
    const paidThroughTable = ['홍길동', '', '200,000', '200,000', '200,000', '200,000', '활동'];
    assert.equal(dues.DUE_YEARS.includes(2028), false);
    assert.equal(dues.memberSmsEligible(paidThroughTable, 2027), false);
    assert.equal(dues.memberSmsEligible(paidThroughTable, 2028), true);
    assert.equal(dues.memberSmsEligible(paidThroughTable, new Date(2028, 0, 15)), true);
  });
});
