(function (root) {
  'use strict';

  // members row: [성명, 비고, ...DUE_YEARS, 상태]
  const DUE_YEARS = [2024, 2025, 2026, 2027];
  const FULL_DUES = 240000;
  const PAID_THRESHOLD = 200000;

  function won(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function periodForMonth(month) {
    const m = Number(month);
    // Same breakpoints as the original page: month 1, then 2–3, 4–6, 7–9, else 10–12.
    // Values <= 1 (including 0) keep the January amount, matching the previous `m <= 1` check.
    if (m <= 1) return { amount: 200000, label: '1월 내 할인' };
    if (m <= 3) return { amount: 210000, label: '1분기 할인' };
    if (m <= 6) return { amount: 220000, label: '2분기 할인' };
    if (m <= 9) return { amount: 230000, label: '3분기 할인' };
    return { amount: 240000, label: '4분기 정가' };
  }

  function parseDueCell(raw) {
    if (raw == null) return { kind: 'missing' };
    const text = String(raw).trim();
    if (text === '') return { kind: 'empty' };
    const normalized = text.replace(/,/g, '').replace(/원/g, '');
    if (!/^-?\d+$/.test(normalized)) return { kind: 'na' };
    return { kind: 'amount', value: parseInt(normalized, 10) };
  }

  function memberStatus(m) {
    if (!m || !m.length) return '';
    return String(m[m.length - 1] || '');
  }

  function memberIsExemptOrWithdrawn(m) {
    const note = String(m[1] || '');
    const status = memberStatus(m);
    return note.includes('면제') || note.includes('탈퇴') || status.includes('탈퇴');
  }

  // 기준일은 Date, 연도 숫자, 또는 생략(오늘)이다. 표에 아직 시작하지 않은 연도 열이 있어도
  // 당해 연도는 기준일의 달력 연도다.
  function referenceYear(ref) {
    if (ref == null || ref === '') return new Date().getFullYear();
    if (ref instanceof Date && !Number.isNaN(ref.getTime())) return ref.getFullYear();
    if (typeof ref === 'number' && Number.isFinite(ref)) {
      if (ref >= 2000 && ref <= 2100) return ref;
      const fromTs = new Date(ref);
      if (!Number.isNaN(fromTs.getTime())) return fromTs.getFullYear();
    }
    const text = String(ref).trim();
    if (/^\d{4}$/.test(text)) return parseInt(text, 10);
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return parsed.getFullYear();
    return new Date().getFullYear();
  }

  function latestDueYear() {
    return DUE_YEARS.length ? DUE_YEARS[DUE_YEARS.length - 1] : 0;
  }

  // 제3조: 기준 연도의 당해 회비는 구간 할인가. 이전 연도 공란은 정가 240,000원.
  // 200,000원 이상은 조기납부 할인이 적용된 완납. 그 미만은 정가에서 기납부액을 뺀 잔액.
  function dueForYear(member, year, refMonth, isReference) {
    const period = periodForMonth(refMonth);
    const idx = DUE_YEARS.indexOf(year);
    if (idx === -1) {
      if (!isReference) return null;
      return { show: true, amount: period.amount, label: period.label, partial: false, paid: 0 };
    }
    const cell = parseDueCell(member[2 + idx]);
    if (cell.kind === 'na' || cell.kind === 'missing') {
      return { show: false, amount: 0, label: period.label, partial: false, paid: 0 };
    }
    if (cell.kind === 'amount' && cell.value >= PAID_THRESHOLD) {
      return { show: false, amount: 0, label: period.label, partial: false, paid: cell.value };
    }
    const paid = cell.kind === 'amount' ? Math.max(0, cell.value) : 0;
    if (isReference) {
      const amount = Math.max(0, period.amount - paid);
      return { show: amount > 0, amount, label: period.label, partial: paid > 0, paid };
    }
    const unpaid = FULL_DUES - paid;
    return { show: unpaid > 0, amount: unpaid, partial: paid > 0, paid, label: '' };
  }

  function memberSmsEligible(m, nowYear) {
    if (memberIsExemptOrWithdrawn(m)) return false;
    const yearLimit = referenceYear(nowYear);
    const unpaidListedYear = DUE_YEARS.some((year, i) => {
      if (year > yearLimit) return false;
      const cell = parseDueCell(m[2 + i]);
      if (cell.kind === 'empty') return true;
      return cell.kind === 'amount' && cell.value < PAID_THRESHOLD;
    });
    if (unpaidListedYear) return true;
    // 기준 연도가 아직 회원 명단 열이 아니면 당해 회비 미납으로 본다.
    return yearLimit > latestDueYear();
  }

  function collectUnpaid(member, refYear, refMonth) {
    const year = referenceYear(refYear);
    const current = dueForYear(member, year, refMonth, true);
    const priors = [];
    DUE_YEARS.forEach(listed => {
      if (listed >= year) return;
      const item = dueForYear(member, listed, refMonth, false);
      if (item && item.show) priors.push({ year: listed, unpaid: item.amount, partial: item.partial, paid: item.paid });
    });
    const total = (current && current.show ? current.amount : 0) + priors.reduce((sum, p) => sum + p.unpaid, 0);
    return { current, priors, total };
  }

  function listedYearsThrough(yearLimit) {
    const years = DUE_YEARS.filter((year) => year <= yearLimit);
    if (yearLimit > latestDueYear()) years.push(yearLimit);
    return years;
  }

  // 월은 금액에만 쓰이고, 미납 여부(200,000원 미만·공란)는 연도만으로 갈린다.
  function memberUnpaidInYear(member, year, yearLimit) {
    if (memberIsExemptOrWithdrawn(member)) return false;
    const due = dueForYear(member, year, 12, year === yearLimit);
    return !!(due && due.show);
  }

  // 기준일 연도까지의 미납 이름. 총무 면제·탈퇴는 빼고, 이후 연도 열은 넣지 않는다.
  function listUnpaidByYear(members, ref) {
    const yearLimit = referenceYear(ref);
    const rows = Array.isArray(members) ? members : [];
    return listedYearsThrough(yearLimit).map((year) => ({
      year,
      names: rows
        .filter((member) => memberUnpaidInYear(member, year, yearLimit))
        .map((member) => String((member && member[0]) || ''))
        .filter(Boolean)
    }));
  }

  const api = {
    DUE_YEARS,
    FULL_DUES,
    PAID_THRESHOLD,
    won,
    periodForMonth,
    parseDueCell,
    memberStatus,
    memberIsExemptOrWithdrawn,
    referenceYear,
    dueForYear,
    memberSmsEligible,
    collectUnpaid,
    listUnpaidByYear
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.DUE_YEARS = DUE_YEARS;
    root.FULL_DUES = FULL_DUES;
    root.PAID_THRESHOLD = PAID_THRESHOLD;
    root.won = won;
    root.periodForMonth = periodForMonth;
    root.parseDueCell = parseDueCell;
    root.memberStatus = memberStatus;
    root.memberIsExemptOrWithdrawn = memberIsExemptOrWithdrawn;
    root.referenceYear = referenceYear;
    root.dueForYear = dueForYear;
    root.memberSmsEligible = memberSmsEligible;
    root.collectUnpaid = collectUnpaid;
    root.listUnpaidByYear = listUnpaidByYear;
    root.TtoraiDues = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
