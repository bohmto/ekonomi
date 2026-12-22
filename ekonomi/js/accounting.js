// Ren affärslogik för Handelsbolag:
// - Verifikationsskapande (faktura, inbetalning, utlägg, eget uttag, lön)
// - Resultaträkning (intäkter, kostnader, resultat)
// - Momsrapport (Skatteverkets rutor 05–49)
// - HB-delägarfördelning, schablonavdrag (25%) och egenavgifter (28,97%)
// - Lönekalkyl (anställd: bruttolön, preliminärskatt, arbetsgivaravgift 31,42%)
import { getSalesAccountForVat, getVatAccountForRate, getAccount } from './bas.js';

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function validateVoucherLines(lines) {
  const clean = (lines || []).filter(l => (Number(l.debit) || 0) > 0 || (Number(l.credit) || 0) > 0);
  if (clean.length < 2) return { ok: false, error: 'Minst två konteringsrader krävs.' };
  const sumD = round2(clean.reduce((s, l) => s + (Number(l.debit) || 0), 0));
  const sumC = round2(clean.reduce((s, l) => s + (Number(l.credit) || 0), 0));
  if (Math.abs(sumD - sumC) > 0.01) {
    return { ok: false, error: `Obalans: Debet ${sumD.toFixed(2)} kr ≠ Kredit ${sumC.toFixed(2)} kr.` };
  }
  return { ok: true, sumDebit: sumD, sumCredit: sumC, lines: clean };
}

/**
 * Skapar bokföringsverifikation när en kundfaktura utfärdas (fakturametoden):
 * Debet 1510 Kundfordringar (totalt inkl. moms)
 * Kredit 3041/3042/3043/3044 Försäljning (netto)
 * Kredit 2611/2621/2631 Utgående moms (momsbelopp)
 */
export function buildInvoiceVoucher(invoice, nextNumber) {
  const net = round2(invoice.subtotal);
  const vat = round2(invoice.vatAmount);
  const total = round2(invoice.total);
  const salesAcc = getSalesAccountForVat(invoice.vatRate);
  const vatAcc = getVatAccountForRate(invoice.vatRate);

  const lines = [
    { account: '1510', debit: total, credit: 0, memo: `Faktura #${invoice.number} ${invoice.customerName}` },
    { account: salesAcc, debit: 0, credit: net, memo: `Försäljning ${invoice.customerName}` }
  ];
  if (vat > 0 && vatAcc) {
    lines.push({ account: vatAcc, debit: 0, credit: vat, memo: `Utgående moms ${invoice.vatRate}%` });
  }

  return {
    id: `v_inv_${invoice.number}_${Date.now()}`,
    series: 'A',
    number: nextNumber,
    date: invoice.date,
    description: `Kundfaktura #${invoice.number} — ${invoice.customerName}`,
    sourceRef: `invoice:${invoice.id}`,
    lines
  };
}

/**
 * Skapar verifikation när kundfakturan betalas:
 * Debet 1930 Företagskonto
 * Kredit 1510 Kundfordringar
 */
export function buildInvoicePaymentVoucher(invoice, paidDate, nextNumber) {
  const total = round2(invoice.total);
  return {
    id: `v_pay_${invoice.number}_${Date.now()}`,
    series: 'A',
    number: nextNumber,
    date: paidDate,
    description: `Inbetalning faktura #${invoice.number} — ${invoice.customerName}`,
    sourceRef: `payment:${invoice.id}`,
    lines: [
      { account: '1930', debit: total, credit: 0, memo: `OCR ${invoice.ocr}` },
      { account: '1510', debit: 0, credit: total, memo: `Betald faktura #${invoice.number}` }
    ]
  };
}

/**
 * Skapar verifikation för ett utlägg eller milersättning:
 * Debet kostnadskonto (netto)
 * Debet 2641 Ingående moms (om moms > 0)
 * Kredit 1930 Företagskonto (eller 2893 skuld till delägare)
 */
export function buildExpenseVoucher(expense, nextNumber, creditAccount = '1930') {
  const total = round2(expense.amount);
  const vat = round2(expense.vatAmount);
  const net = round2(total - vat);
  const costAcc = expense.account || (expense.kind === 'mileage' ? '5800' : '5611');

  const lines = [
    { account: costAcc, debit: net, credit: 0, memo: expense.desc || 'Utlägg' }
  ];
  if (vat > 0) {
    lines.push({ account: '2641', debit: vat, credit: 0, memo: `Ingående moms ${expense.vatRate || 25}%` });
  }
  lines.push({ account: creditAccount, debit: 0, credit: total, memo: expense.desc || 'Utlägg' });

  return {
    id: `v_exp_${expense.id}_${Date.now()}`,
    series: 'A',
    number: nextNumber,
    date: expense.date || new Date().toISOString().slice(0, 10),
    description: `${expense.kind === 'mileage' ? 'Milersättning' : 'Utlägg'}: ${expense.desc}`,
    sourceRef: `expense:${expense.id}`,
    lines
  };
}

/**
 * Skapar korrekt BAS-verifikation för eget uttag, egen F-skatt eller egen insättning (EF & HB).
 * Eget uttag är en balansräkningspost (klass 2, Eget kapital) och påverkar INTE årets resultat:
 * - withdrawal:     Debet 2013/2023 (Egna uttag)          | Kredit 1930/1910 (Bank/Kassa)
 * - tax_withdrawal: Debet 2012/2022 (Avräkning skatt/F-sk)| Kredit 1930/1910 (Bank/Kassa)
 * - deposit:        Debet 1930/1910 (Bank/Kassa)          | Kredit 2018/2028 (Egna insättningar)
 */
export function buildPartnerTransferVoucher({ partnerIndex, partnerName, type, date, amount, note, nextNumber, cashAccount = '1930' }) {
  const amt = round2(amount);
  const bankAcc = cashAccount === '1910' ? '1910' : '1930';
  const isP1 = Number(partnerIndex) === 0;

  let equityAcc;
  let label;
  let isOutflow = true;

  if (type === 'tax_withdrawal') {
    equityAcc = isP1 ? '2012' : '2022';
    label = 'Egen skatt / F-skatt';
    isOutflow = true;
  } else if (type === 'deposit') {
    equityAcc = isP1 ? '2018' : '2028';
    label = 'Egen insättning';
    isOutflow = false;
  } else {
    equityAcc = isP1 ? '2013' : '2023';
    label = 'Eget uttag';
    isOutflow = true;
  }

  const lines = isOutflow
    ? [
        { account: equityAcc, debit: amt, credit: 0, memo: `${label} ${partnerName}` },
        { account: bankAcc, debit: 0, credit: amt, memo: note || `${label} ${partnerName}` }
      ]
    : [
        { account: bankAcc, debit: amt, credit: 0, memo: note || `${label} ${partnerName}` },
        { account: equityAcc, debit: 0, credit: amt, memo: `${label} ${partnerName}` }
      ];

  return {
    id: `v_hb_${Date.now()}`,
    series: 'A',
    number: nextNumber,
    date,
    description: `${label} — ${partnerName}${note ? ' (' + note + ')' : ''}`,
    sourceRef: `equity:${type}:${partnerIndex}`,
    lines
  };
}

/**
 * Beräknar lönespec för anställd i HB (brutto, skatt, netto, arbetsgivaravgift 31,42%).
 */
export function calculatePayroll({ gross, taxPct = 30 }) {
  const g = round2(gross);
  const tax = Math.round(g * (Number(taxPct) / 100));
  const net = round2(g - tax);
  const employerFee = Math.round(g * 0.3142);
  const totalEmployerCost = round2(g + employerFee);
  return { gross: g, tax, net, employerFee, totalEmployerCost };
}

/* ==================== TRANSPORTAVTALET: OB & ÖVERTID ==================== */

/**
 * Satser enligt Transportavtalet (Biltrafikens Arbetsgivareförbund – Svenska
 * Transportarbetareförbundet) för åkeriarbete/chaufförer, gällande från 2026-04-01.
 * Alla värden kan ändras i ekonomisystemet när avtalet uppdateras.
 *  - Enkelt OB: mån–fre 00–06 och 18–24, midsommar-/jul-/nyårsafton 00–12
 *  - Kvalificerat OB: fre 21–24, lör, sön & helgdag 00–24, midsommar-/jul-/nyårsafton 12–24
 *  - Övertid: avtalsenlig timlön + 50 % (åkeriarbete), övertid utöver 40 h/vecka
 */
export const TRANSPORT_AVTAL_2026 = {
  version: 'Transportavtalet 2026-04-01',
  weeklyHours: 40,
  obSimpleRate: 38.39,
  obQualifiedRate: 76.78,
  overtimePercent: 50
};

/**
 * Semesterersättning enligt semesterlagen: 12 % av semesterlönegrundande lön
 * (grundlön + OB + övertid). Procentsatsen kan ändras i ekonomisystemet.
 */
export const SEMESTERLAGEN = {
  version: 'Semesterlagen',
  percent: 12
};

const TRANSPORT_HOLIDAY_CACHE = new Map();

function tpPad2(n) {
  return String(n).padStart(2, '0');
}

function tpToISO(d) {
  return `${d.getFullYear()}-${tpPad2(d.getMonth() + 1)}-${tpPad2(d.getDate())}`;
}

function tpAddDays(d, days) {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
  return copy;
}

function tpEasterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

/**
 * Helgdagar (röda dagar) för ett år enligt svensk kalender.
 */
export function getTransportHolidays(year) {
  const y = Number(year);
  if (TRANSPORT_HOLIDAY_CACHE.has(y)) return TRANSPORT_HOLIDAY_CACHE.get(y);
  const set = new Set([
    `${y}-01-01`, `${y}-01-06`, `${y}-05-01`, `${y}-06-06`, `${y}-12-25`, `${y}-12-26`
  ]);
  const easter = tpEasterSunday(y);
  [-2, 1, 39].forEach(offset => set.add(tpToISO(tpAddDays(easter, offset))));
  // Midsommardagen: lördagen 20–26 juni
  for (let d = 20; d <= 26; d++) {
    const dt = new Date(y, 5, d);
    if (dt.getDay() === 6) { set.add(tpToISO(dt)); break; }
  }
  // Alla helgons dag: lördagen 31 okt–6 nov
  for (let d = 31; d <= 37; d++) {
    const dt = new Date(y, 9, d);
    if (dt.getDay() === 6) { set.add(tpToISO(dt)); break; }
  }
  TRANSPORT_HOLIDAY_CACHE.set(y, set);
  return set;
}

/** Midsommarafton (fredagen 19–25 juni) för ett år. */
export function getMidsummerEve(year) {
  const y = Number(year);
  for (let d = 19; d <= 25; d++) {
    const dt = new Date(y, 5, d);
    if (dt.getDay() === 5) return tpToISO(dt);
  }
  return '';
}

/** Aftonsdag enligt Transportavtalets OB-regler: midsommarafton, julafton, nyårsafton. */
export function isTransportEve(dateStr) {
  const s = String(dateStr || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const year = Number(s.slice(0, 4));
  return s === getMidsummerEve(year) || s.endsWith('-12-24') || s.endsWith('-12-31');
}

/** Helgdag (röda dagar, ej aftnar). */
export function isTransportHoliday(dateStr) {
  const s = String(dateStr || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return getTransportHolidays(Number(s.slice(0, 4))).has(s);
}

/**
 * OB-kategori för en minut på dygnet: 'normal', 'simple' (enkelt OB) eller 'qualified' (kvalificerat OB).
 */
export function getTransportObCategory(dateStr, minuteOfDay) {
  const s = String(dateStr || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return 'normal';
  const [y, m, d] = s.split('-').map(Number);
  const day = new Date(y, m - 1, d).getDay(); // 0 = sön, 5 = fre, 6 = lör
  const minsOfDay = Math.max(0, Math.min(1440, Number(minuteOfDay) || 0));

  if (isTransportEve(s)) {
    return minsOfDay < 12 * 60 ? 'simple' : 'qualified';
  }
  if (day === 0 || day === 6 || isTransportHoliday(s)) return 'qualified';
  if (day === 5) {
    if (minsOfDay < 6 * 60) return 'simple';
    if (minsOfDay >= 21 * 60) return 'qualified';
    if (minsOfDay >= 18 * 60) return 'simple';
    return 'normal';
  }
  return (minsOfDay < 6 * 60 || minsOfDay >= 18 * 60) ? 'simple' : 'normal';
}

/**
 * Delar upp ett pass i ordinarie tid, enkelt OB och kvalificerat OB (timmar).
 * Hanterar nattpass över midnatt och drar av rast (först från ordinarie tid,
 * därefter från enkelt OB och sist från kvalificerat OB).
 */
export function splitTransportOb({ date, startTime, endTime, breakMin = 0 } = {}) {
  const empty = { date: date || '', normalHours: 0, simpleObHours: 0, qualifiedObHours: 0, totalHours: 0, breakMin: Number(breakMin) || 0 };
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return empty;
  if (!startTime || !endTime || !String(startTime).includes(':') || !String(endTime).includes(':')) return empty;
  const [sh, sm] = String(startTime).split(':').map(Number);
  const [eh, em] = String(endTime).split(':').map(Number);
  let startM = (sh || 0) * 60 + (sm || 0);
  let endM = (eh || 0) * 60 + (em || 0);
  if (endM <= startM) endM += 24 * 60;
  if (endM - startM > 24 * 60) endM = startM + 24 * 60;

  const buckets = { normal: 0, simple: 0, qualified: 0 };
  for (let m = startM; m < endM; m++) {
    const dayOffset = Math.floor(m / 1440);
    const minuteOfDay = ((m % 1440) + 1440) % 1440;
    const currentDate = dayOffset === 0 ? date : tpToISO(tpAddDays(new Date(`${date}T12:00:00`), dayOffset));
    buckets[getTransportObCategory(currentDate, minuteOfDay)] += 1;
  }

  let remainingBreak = Math.max(0, Number(breakMin) || 0);
  for (const key of ['normal', 'simple', 'qualified']) {
    const take = Math.min(buckets[key], remainingBreak);
    buckets[key] -= take;
    remainingBreak -= take;
    if (remainingBreak <= 0) break;
  }

  const toH = mins => round2(mins / 60);
  const normalHours = toH(buckets.normal);
  const simpleObHours = toH(buckets.simple);
  const qualifiedObHours = toH(buckets.qualified);
  return {
    date,
    normalHours,
    simpleObHours,
    qualifiedObHours,
    totalHours: round2(normalHours + simpleObHours + qualifiedObHours),
    breakMin: (Number(breakMin) || 0) - remainingBreak
  };
}

function tpWeekStartISO(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const offset = (dt.getDay() + 6) % 7; // mån = 0
  return tpToISO(new Date(y, m - 1, d - offset));
}

/**
 * Beräknar lön för en anställd enligt Transportavtalet utifrån passen i en period (YYYY-MM):
 * grundlön (alla timmar × timlön), enkelt OB, kvalificerat OB och övertidstillägg
 * (timlön + 50 % för timmar över avtalad veckoarbetstid, 40 h/vecka).
 */
export function calculateTransportPayroll({ shifts = [], hourlyWage = 0, period = '', taxPct = 30, rules = {} } = {}) {
  const r = {
    weeklyHours: Number(rules.weeklyHours) > 0 ? Number(rules.weeklyHours) : TRANSPORT_AVTAL_2026.weeklyHours,
    obSimpleRate: Number.isFinite(Number(rules.obSimpleRate)) ? Number(rules.obSimpleRate) : TRANSPORT_AVTAL_2026.obSimpleRate,
    obQualifiedRate: Number.isFinite(Number(rules.obQualifiedRate)) ? Number(rules.obQualifiedRate) : TRANSPORT_AVTAL_2026.obQualifiedRate,
    overtimePercent: Number.isFinite(Number(rules.overtimePercent)) ? Number(rules.overtimePercent) : TRANSPORT_AVTAL_2026.overtimePercent,
    version: rules.version || TRANSPORT_AVTAL_2026.version
  };
  const wage = Math.max(0, Number(hourlyWage) || 0);
  const periodStr = String(period || '');

  const workShifts = (shifts || [])
    .filter(s => s && s.date && s.status !== 'off' && s.status !== 'sick' && s.status !== 'vacation')
    .filter(s => !periodStr || String(s.date).startsWith(periodStr))
    .filter(s => (s.status === 'work' || !s.status))
    .slice()
    .sort((a, b) => `${a.date}T${a.startTime || '00:00'}`.localeCompare(`${b.date}T${b.startTime || '00:00'}`));

  const rows = workShifts.map(s => splitTransportOb({
    date: s.date,
    startTime: s.startTime,
    endTime: s.endTime,
    breakMin: s.breakMin ?? 30
  })).filter(row => row.totalHours > 0);

  const hours = rows.reduce((acc, row) => {
    acc.normal = round2(acc.normal + row.normalHours);
    acc.simpleOb = round2(acc.simpleOb + row.simpleObHours);
    acc.qualifiedOb = round2(acc.qualifiedOb + row.qualifiedObHours);
    acc.total = round2(acc.total + row.totalHours);
    return acc;
  }, { normal: 0, simpleOb: 0, qualifiedOb: 0, total: 0 });
  hours.obTotal = round2(hours.simpleOb + hours.qualifiedOb);

  // Veckoövertid: timmar utöver veckoarbetstiden (40 h) per kalendervecka mån–sön
  const weekMap = new Map();
  rows.forEach(row => {
    const key = tpWeekStartISO(row.date);
    if (!weekMap.has(key)) weekMap.set(key, { weekStart: key, hours: 0, overtimeHours: 0 });
    weekMap.get(key).hours = round2(weekMap.get(key).hours + row.totalHours);
  });
  const weeks = Array.from(weekMap.values())
    .sort((a, b) => a.weekStart.localeCompare(b.weekStart))
    .map(w => ({ ...w, overtimeHours: round2(Math.max(0, w.hours - r.weeklyHours)) }));
  const otHours = round2(weeks.reduce((s, w) => s + w.overtimeHours, 0));
  hours.overtime = otHours;

  const basePay = round2(hours.total * wage);
  const obSimplePay = round2(hours.simpleOb * r.obSimpleRate);
  const obQualifiedPay = round2(hours.qualifiedOb * r.obQualifiedRate);
  const overtimePay = round2(otHours * wage * (r.overtimePercent / 100));
  const gross = round2(basePay + obSimplePay + obQualifiedPay + overtimePay);
  const pay = calculatePayroll({ gross, taxPct });

  const notes = [];
  if (otHours > 0) notes.push(`Övertid ${otHours} h över ${r.weeklyHours} h/vecka – kompensationsledighet minst 1,5 h per övertidstimme enligt Transportavtalet.`);
  if (hours.simpleOb + hours.qualifiedOb > 0) notes.push(`OB-tillägg enligt ${r.version}: enkelt ${r.obSimpleRate} kr/h, kvalificerat ${r.obQualifiedRate} kr/h.`);

  return {
    rows,
    weeks,
    hours,
    hourlyWage: wage,
    rules: r,
    version: r.version,
    basePay,
    obSimplePay,
    obQualifiedPay,
    obPay: round2(obSimplePay + obQualifiedPay),
    overtimePay,
    gross: pay.gross,
    tax: pay.tax,
    net: pay.net,
    employerFee: pay.employerFee,
    totalEmployerCost: pay.totalEmployerCost,
    notes
  };
}

/**
 * Anställningsform för en anställd i Personal:
 *  - 'hourly'  = Timanställd (lön per arbetad timme; OB & övertid bara om obOvertime är ikryssad)
 *  - 'monthly' = Tillsvidare / månadslön (OB & övertid enligt Transportavtalet som tidigare)
 * Äldre anställda utan employmentType räknas som 'monthly'.
 */
export function getEmployeePayModel(employee = {}) {
  const emp = employee || {};
  const hourly = emp.employmentType === 'hourly';
  return {
    type: hourly ? 'hourly' : 'monthly',
    label: hourly ? 'Timanställd' : 'Tillsvidare',
    obOvertime: hourly ? !!emp.obOvertime : true
  };
}

/**
 * Lön utifrån passen i perioden (YYYY-MM) och anställningsformen:
 *  - timanställd utan OB/övertid: alla arbetade timmar × timlön (hourlyModel 'straight')
 *  - timanställd med OB/övertid eller tillsvidare: Transportavtalets grundlön + OB + övertid ('transport')
 *
 * Semesterersättning (vacationPercent, standard 12 % enligt semesterlagen) räknas på
 * intjänad lön (grundlön + OB + övertid):
 *  - payVacation = true  (timanställd): betalas ut i löneperioden – läggs till bruttolönen,
 *    beskattas och ger arbetsgivaravgifter som vanlig lön (vacationMode 'paid').
 *  - payVacation = false (tillsvidare): sparas som semesterlöneskuld (vacationMode 'accrued').
 *    Bruttolönen som betalas ut påverkas inte, men vacationEmployerFee (31,42 %) och
 *    totalEmployerCost räknas in. Den sparade delen bokförs i buildPayrollVoucher.
 */
export function calculateHourlyPayroll({
  shifts = [], hourlyWage = 0, period = '', taxPct = 30, includeObOvertime = false, rules = {},
  vacationPercent, payVacation = false
} = {}) {
  const base = calculateTransportPayroll({ shifts, hourlyWage, period, taxPct, rules });
  const rawPct = vacationPercent === undefined || vacationPercent === null || vacationPercent === ''
    ? (rules && rules.vacationPercent !== undefined && rules.vacationPercent !== null && rules.vacationPercent !== '' ? rules.vacationPercent : SEMESTERLAGEN.percent)
    : vacationPercent;
  const pctNum = Number(rawPct);
  const pct = Math.max(0, Math.min(100, Number.isFinite(pctNum) ? pctNum : SEMESTERLAGEN.percent));

  let model;
  if (includeObOvertime) {
    model = Object.assign({}, base, { hourlyModel: 'transport' });
  } else {
    model = Object.assign({}, base, {
      hourlyModel: 'straight',
      // Bara timlön: alla timmar är "grundlön" – inga OB- eller övertidstimmar betalas
      hours: {
        normal: base.hours.total,
        simpleOb: 0,
        qualifiedOb: 0,
        obTotal: 0,
        overtime: 0,
        total: base.hours.total
      },
      obSimplePay: 0,
      obQualifiedPay: 0,
      obPay: 0,
      overtimePay: 0,
      notes: []
    });
  }

  // Intjänad lön i perioden som semesterersättningen räknas på (grundlön + OB + övertid)
  const earnings = round2((Number(model.basePay) || 0) + (Number(model.obPay) || 0) + (Number(model.overtimePay) || 0));
  const vacationPay = round2(earnings * (pct / 100));
  const vacationMode = vacationPay > 0 ? (payVacation ? 'paid' : 'accrued') : 'none';
  const vacationEmployerFee = vacationMode === 'accrued' ? Math.round(vacationPay * 0.3142) : 0;
  const gross = round2(earnings + (vacationMode === 'paid' ? vacationPay : 0));
  const pay = calculatePayroll({ gross, taxPct });

  return Object.assign(model, {
    vacationPercent: pct,
    vacationPay,
    vacationMode,
    vacationEmployerFee,
    gross: pay.gross,
    tax: pay.tax,
    net: pay.net,
    employerFee: pay.employerFee,
    // Sparad semesterersättning + arbetsgivaravgiften på den är också en kostnad för företaget
    totalEmployerCost: round2(pay.totalEmployerCost + (vacationMode === 'accrued' ? vacationPay + vacationEmployerFee : 0))
  });
}

function fmHours(n) {
  return String(round2(n)).replace('.', ',');
}

export function buildPayrollVoucher({ employeeName, period, gross, taxPct, date, nextNumber, spec = null }) {
  const calc = calculatePayroll({ gross, taxPct });
  const name = employeeName || 'Anställd';
  const lines = [];
  let payroll = null;
  let vacationAccrual = null;

  if (spec && Math.abs(round2(spec.gross) - calc.gross) < 0.01) {
    const obS = round2(spec.obSimplePay);
    const obQ = round2(spec.obQualifiedPay);
    const ot = round2(spec.overtimePay);
    // Semesterersättning: utbetald (timanställd, i bruttolönen) eller sparad (tillsvidare, utanför bruttolönen)
    const vacMode = spec.vacationMode === 'paid' || spec.vacationMode === 'accrued' ? spec.vacationMode : 'none';
    const vacPct = vacMode === 'none' ? 0 : (Number(spec.vacationPercent) || 0);
    const vacPaid = vacMode === 'paid' ? round2(spec.vacationPay) : 0;
    const vacAccrued = vacMode === 'accrued' ? round2(spec.vacationPay) : 0;
    // Eventuell avrundningsdifferens läggs på grundlönen så att 7010 + 7082 alltid = bruttolönen
    const base = round2(calc.gross - obS - obQ - ot - vacPaid);
    const h = spec.hours || {};
    const wage = Number(spec.hourlyWage) || 0;
    lines.push({ account: '7010', debit: base, credit: 0, memo: `Grundlön ${fmHours(h.total || 0)} h × ${wage} kr/h` });
    if (obS > 0) lines.push({ account: '7010', debit: obS, credit: 0, memo: `OB-tillägg enkelt ${fmHours(h.simpleOb || 0)} h × ${spec.rules?.obSimpleRate ?? ''} kr/h` });
    if (obQ > 0) lines.push({ account: '7010', debit: obQ, credit: 0, memo: `OB-tillägg kvalificerat ${fmHours(h.qualifiedOb || 0)} h × ${spec.rules?.obQualifiedRate ?? ''} kr/h` });
    if (ot > 0) lines.push({ account: '7010', debit: ot, credit: 0, memo: `Övertidstillägg ${fmHours(h.overtime || 0)} h (${spec.rules?.overtimePercent ?? 50} %)` });
    // Utbetald semesterersättning (timanställd) bokförs som semesterlön till kollektivanställda
    if (vacPaid > 0) lines.push({ account: '7082', debit: vacPaid, credit: 0, memo: `Semesterersättning ${fmHours(vacPct)} % (utbetald månadsvis)` });
    if (vacAccrued > 0) vacationAccrual = { amount: vacAccrued, percent: vacPct, employerFee: Math.round(vacAccrued * 0.3142) };
    payroll = {
      version: spec.version || spec.rules?.version || TRANSPORT_AVTAL_2026.version,
      hourlyModel: spec.hourlyModel || 'transport',
      vacationMode: vacMode,
      vacationPercent: vacPct,
      vacationPay: round2(vacPaid + vacAccrued),
      vacationEmployerFee: 0,
      employeeName: name,
      period: period || date.slice(0, 7),
      hourlyWage: wage,
      weeklyHours: spec.rules?.weeklyHours ?? TRANSPORT_AVTAL_2026.weeklyHours,
      obSimpleRate: spec.rules?.obSimpleRate ?? TRANSPORT_AVTAL_2026.obSimpleRate,
      obQualifiedRate: spec.rules?.obQualifiedRate ?? TRANSPORT_AVTAL_2026.obQualifiedRate,
      overtimePercent: spec.rules?.overtimePercent ?? TRANSPORT_AVTAL_2026.overtimePercent,
      hours: {
        normal: round2(h.normal || 0),
        simpleOb: round2(h.simpleOb || 0),
        qualifiedOb: round2(h.qualifiedOb || 0),
        obTotal: round2(h.obTotal || 0),
        overtime: round2(h.overtime || 0),
        total: round2(h.total || 0)
      },
      basePay: base,
      obSimplePay: obS,
      obQualifiedPay: obQ,
      obPay: round2(obS + obQ),
      overtimePay: ot,
      gross: calc.gross,
      tax: calc.tax,
      net: calc.net,
      employerFee: calc.employerFee,
      totalEmployerCost: calc.totalEmployerCost
    };
  } else {
    lines.push({ account: '7010', debit: calc.gross, credit: 0, memo: `Bruttolön ${name}` });
  }

  lines.push(
    { account: '7510', debit: calc.employerFee, credit: 0, memo: 'Arbetsgivaravgift 31,42%' },
    { account: '1930', debit: 0, credit: calc.net, memo: `Nettolön ${name}` },
    { account: '2710', debit: 0, credit: calc.tax, memo: 'Avdragen preliminärskatt' },
    { account: '2731', debit: 0, credit: calc.employerFee, memo: 'Upplupna sociala avgifter' }
  );

  // Sparad semesterersättning (tillsvidareanställd): kostnad 7090 mot skuld 2920 och
  // arbetsgivaravgift 31,42 % på den sparade delen 7519 mot 2941. Betalas ut först vid semester.
  if (payroll && vacationAccrual) {
    const a = vacationAccrual;
    lines.push(
      { account: '7090', debit: a.amount, credit: 0, memo: `Semesterersättning ${fmHours(a.percent)} % (sparad till semester)` },
      { account: '2920', debit: 0, credit: a.amount, memo: 'Upplupna semesterlöner' },
      { account: '7519', debit: a.employerFee, credit: 0, memo: 'Arbetsgivaravgift på sparad semesterersättning 31,42%' },
      { account: '2941', debit: 0, credit: a.employerFee, memo: 'Beräknade upplupna sociala avgifter (semester)' }
    );
    payroll.vacationEmployerFee = a.employerFee;
    payroll.totalEmployerCost = round2(payroll.totalEmployerCost + a.amount + a.employerFee);
  }

  const voucher = {
    id: `v_payr_${Date.now()}`,
    series: 'A',
    number: nextNumber,
    date,
    description: `Lön ${name} (${period || date.slice(0, 7)})${payroll ? (spec.hourlyModel === 'straight' ? ' — timanställd, timlön' : ' — inkl. OB & övertid') : ''}`,
    lines
  };
  if (payroll) voucher.payroll = payroll;
  return voucher;
}

/** OB- och övertidstyper för företagets egen fakturering (företagets OB). */
export const COMPANY_OB_CATEGORIES = [
  { key: 'morning', label: 'Morgon-OB' },
  { key: 'evening', label: 'Vardags-OB' },
  { key: 'weekend', label: 'Helg-OB' },
  { key: 'overtime', label: 'Övertid' },
  { key: 'overtimeQual', label: 'Kval. övertid' }
];

const COMPANY_OB_SUM_KEYS = [
  'hours', 'normalHours', 'normalAmount', 'obHours', 'obAmount', 'otHours', 'otAmount',
  'morningHours', 'morningAmount', 'eveningHours', 'eveningAmount', 'weekendHours', 'weekendAmount',
  'otQualHours', 'otQualAmount', 'totalAmount'
];

function emptyCompanyObBucket() {
  const b = { entries: 0 };
  COMPANY_OB_SUM_KEYS.forEach(k => { b[k] = 0; });
  return b;
}

function addCompanyObBucket(target, src) {
  target.entries += 1;
  COMPANY_OB_SUM_KEYS.forEach(k => { target[k] = round2((target[k] || 0) + (Number(src[k]) || 0)); });
}

/**
 * Summerar företagets egen OB (utdebiterad OB på fakturaunderlag/importerade pass),
 * dvs. den OB som företaget fakturerar kunden – separat från anställdas OB-tillägg.
 * Nya importerade pass har segments (från Tidsrapport-appens OB- och övertidsberäkning
 * med kundens egna priser) och summeras per typ: Morgon-OB, Vardags-OB, Helg-OB,
 * Övertid och Kval. övertid. Äldre pass utan segments räknas om ur timmar, timpris,
 * totalbelopp och OB-timmar.
 */
export function summarizeCompanyOb(entries = []) {
  const rows = [];
  const customerMap = new Map();
  const totals = emptyCompanyObBucket();

  (entries || []).forEach(e => {
    if (!e) return;
    const row = emptyCompanyObBucket();
    const segs = Array.isArray(e.segments) ? e.segments.filter(s => s && (Number(s.hours) || 0) > 0) : [];
    const segments = [];
    let obRate = 0;

    if (segs.length > 0) {
      segs.forEach(s => {
        const cat = String(s.category || 'normal');
        const h = Math.max(0, Number(s.hours) || 0);
        const amt = Math.max(0, Number(s.amount ?? s.cost) || 0);
        row.hours += h;
        row.totalAmount += amt;
        segments.push({ category: cat, label: s.label || 'Arbete', hours: round2(h), rate: round2(Number(s.rate) || 0), amount: round2(amt) });
        if (cat === 'morning') { row.morningHours += h; row.morningAmount += amt; row.obHours += h; row.obAmount += amt; }
        else if (cat === 'evening') { row.eveningHours += h; row.eveningAmount += amt; row.obHours += h; row.obAmount += amt; }
        else if (cat === 'weekend') { row.weekendHours += h; row.weekendAmount += amt; row.obHours += h; row.obAmount += amt; }
        else if (cat === 'overtime') { row.otHours += h; row.otAmount += amt; }
        else if (cat === 'overtimeQual') { row.otQualHours += h; row.otQualAmount += amt; row.otHours += h; row.otAmount += amt; }
        else { row.normalHours += h; row.normalAmount += amt; }
      });
      COMPANY_OB_SUM_KEYS.forEach(k => { row[k] = round2(row[k]); });
      obRate = row.obHours > 0 ? round2(row.obAmount / row.obHours) : 0;
    } else {
      const hours = Math.max(0, Number(e.hours) || 0);
      const obHours = Math.min(hours, Math.max(0, Number(e.obHours) || 0));
      const rate = Math.max(0, Number(e.rate) || 0);
      const amount = Math.max(0, Number(e.amount) || 0);
      const normalHours = round2(Math.max(0, hours - obHours));
      let obAmount = Number.isFinite(Number(e.obAmount)) && e.obAmount !== '' && e.obAmount != null
        ? Math.max(0, Number(e.obAmount))
        : Math.max(0, round2(amount - normalHours * rate));
      if (obHours <= 0) obAmount = 0;
      row.hours = round2(hours);
      row.normalHours = normalHours;
      row.obHours = round2(obHours);
      row.normalAmount = round2(Math.max(0, amount - obAmount));
      row.obAmount = round2(obAmount);
      row.totalAmount = round2(row.normalAmount + row.obAmount);
      obRate = obHours > 0 ? round2(obAmount / obHours) : 0;
    }

    const outRow = {
      id: e.id || '',
      date: e.date || '',
      customerName: e.customerName || 'Okänd kund',
      obRate,
      segments,
      ...row
    };
    rows.push(outRow);
    addCompanyObBucket(totals, row);

    const key = outRow.customerName;
    if (!customerMap.has(key)) customerMap.set(key, { name: key, ...emptyCompanyObBucket() });
    addCompanyObBucket(customerMap.get(key), row);
  });

  COMPANY_OB_SUM_KEYS.forEach(k => { totals[k] = round2(totals[k]); });
  const byCustomer = Array.from(customerMap.values())
    .map(c => { COMPANY_OB_SUM_KEYS.forEach(k => { c[k] = round2(c[k]); }); return c; })
    .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  const categories = COMPANY_OB_CATEGORIES.map(({ key, label }) => ({
    key,
    label,
    hours: round2(totals[`${key}Hours`] || 0),
    amount: round2(totals[`${key}Amount`] || 0)
  }));
  return { rows, totals, byCustomer, categories };
}

/**
 * Summerar företagets lönebesked med OB- och övertidsspecifikation (voucher.payroll)
 * per anställd och totalt – används i årssammanställningen.
 */
export function summarizePayrollVouchers(vouchers) {
  const map = new Map();
  const empty = () => ({
    entries: 0, months: new Set(),
    normalHours: 0, simpleObHours: 0, qualifiedObHours: 0, obHours: 0, overtimeHours: 0, totalHours: 0,
    basePay: 0, obSimplePay: 0, obQualifiedPay: 0, obPay: 0, overtimePay: 0,
    vacationPaid: 0, vacationAccrued: 0, vacationEmployerFee: 0,
    gross: 0, employerFee: 0, totalEmployerCost: 0
  });
  const unitemized = { count: 0, gross: 0 };

  (vouchers || []).forEach(v => {
    if (!v) return;
    const p = v.payroll;
    if (p && p.hours) {
      const key = p.employeeName || 'Anställd';
      if (!map.has(key)) map.set(key, { name: key, ...empty() });
      const t = map.get(key);
      t.entries += 1;
      if (p.period) t.months.add(p.period);
      t.normalHours = round2(t.normalHours + (Number(p.hours.normal) || 0));
      t.simpleObHours = round2(t.simpleObHours + (Number(p.hours.simpleOb) || 0));
      t.qualifiedObHours = round2(t.qualifiedObHours + (Number(p.hours.qualifiedOb) || 0));
      t.obHours = round2(t.obHours + (Number(p.hours.obTotal) || 0));
      t.overtimeHours = round2(t.overtimeHours + (Number(p.hours.overtime) || 0));
      t.totalHours = round2(t.totalHours + (Number(p.hours.total) || 0));
      t.basePay = round2(t.basePay + (Number(p.basePay) || 0));
      t.obSimplePay = round2(t.obSimplePay + (Number(p.obSimplePay) || 0));
      t.obQualifiedPay = round2(t.obQualifiedPay + (Number(p.obQualifiedPay) || 0));
      t.obPay = round2(t.obPay + (Number(p.obPay) || 0));
      t.overtimePay = round2(t.overtimePay + (Number(p.overtimePay) || 0));
      // Semesterersättning: utbetald (timanställd, ingår i bruttolönen) respektive sparad (tillsvidare)
      const vacPay = Number(p.vacationPay) || 0;
      if (p.vacationMode === 'paid') t.vacationPaid = round2(t.vacationPaid + vacPay);
      if (p.vacationMode === 'accrued') t.vacationAccrued = round2(t.vacationAccrued + vacPay);
      t.vacationEmployerFee = round2(t.vacationEmployerFee + (Number(p.vacationEmployerFee) || 0));
      t.gross = round2(t.gross + (Number(p.gross) || 0));
      t.employerFee = round2(t.employerFee + (Number(p.employerFee) || 0));
      t.totalEmployerCost = round2(t.totalEmployerCost + (Number(p.totalEmployerCost) || 0));
      return;
    }
    // Manuellt bokförd lön utan OB-specifikation (7010-rader i verifikationen)
    const wageLines = (v.lines || []).filter(l => String(l.account) === '7010');
    if (wageLines.length > 0) {
      unitemized.count += 1;
      unitemized.gross = round2(unitemized.gross + wageLines.reduce((s, l) => s + (Number(l.debit) || 0) - (Number(l.credit) || 0), 0));
    }
  });

  const employees = Array.from(map.values())
    .map(e => ({ ...e, months: Array.from(e.months).sort() }))
    .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  const totals = employees.reduce((acc, e) => {
    ['normalHours', 'simpleObHours', 'qualifiedObHours', 'obHours', 'overtimeHours', 'totalHours',
      'basePay', 'obSimplePay', 'obQualifiedPay', 'obPay', 'overtimePay', 'vacationPaid', 'vacationAccrued', 'vacationEmployerFee', 'gross', 'employerFee', 'totalEmployerCost']
      .forEach(k => { acc[k] = round2(acc[k] + e[k]); });
    acc.entries += e.entries;
    return acc;
  }, { entries: 0, normalHours: 0, simpleObHours: 0, qualifiedObHours: 0, obHours: 0, overtimeHours: 0, totalHours: 0, basePay: 0, obSimplePay: 0, obQualifiedPay: 0, obPay: 0, overtimePay: 0, vacationPaid: 0, vacationAccrued: 0, vacationEmployerFee: 0, gross: 0, employerFee: 0, totalEmployerCost: 0 });

  return { employees, totals, unitemized };
}

/**
 * Summerar resultat (intäkter 3xxx, kostnader 4xxx-7xxx) och bank/kundfordran från verifikationer.
 */
export function summarizeLedger(vouchers) {
  let income = 0;
  let expenses = 0;
  let bank = 0;
  let receivables = 0;
  const byMonth = {};

  (vouchers || []).forEach(v => {
    const ym = (v.date || '').slice(0, 7);
    if (ym && !byMonth[ym]) byMonth[ym] = { income: 0, expenses: 0 };

    (v.lines || []).forEach(l => {
      const code = String(l.account || '');
      const d = Number(l.debit) || 0;
      const c = Number(l.credit) || 0;

      if (code.startsWith('3')) {
        const net = c - d;
        income += net;
        if (ym) byMonth[ym].income += net;
      } else if (/^[4567]/.test(code)) {
        const net = d - c;
        expenses += net;
        if (ym) byMonth[ym].expenses += net;
      } else if (code === '1930' || code === '1910') {
        bank += d - c;
      } else if (code === '1510') {
        receivables += d - c;
      }
    });
  });

  return {
    income: round2(income),
    expenses: round2(expenses),
    profit: round2(income - expenses),
    bank: round2(bank),
    receivables: round2(receivables),
    byMonth
  };
}

/**
 * Beräknar momsrapport (Skatteverkets rutor) för en period ('all', 'Q1', 'Q2', 'Q3', 'Q4').
 */
export function calculateVatReport(vouchers, period = 'all') {
  const inPeriod = (dateStr) => {
    if (period === 'all') return true;
    const m = Number((dateStr || '').slice(5, 7));
    if (period === 'Q1') return m >= 1 && m <= 3;
    if (period === 'Q2') return m >= 4 && m <= 6;
    if (period === 'Q3') return m >= 7 && m <= 9;
    if (period === 'Q4') return m >= 10 && m <= 12;
    return true;
  };

  let sales25 = 0, sales12 = 0, sales6 = 0, sales0 = 0;
  let outVat25 = 0, outVat12 = 0, outVat6 = 0;
  let inVat = 0;

  (vouchers || []).filter(v => inPeriod(v.date)).forEach(v => {
    (v.lines || []).forEach(l => {
      const code = String(l.account || '');
      const d = Number(l.debit) || 0;
      const c = Number(l.credit) || 0;
      if (code === '3041' || code === '3590') sales25 += c - d;
      else if (code === '3042') sales12 += c - d;
      else if (code === '3043') sales6 += c - d;
      else if (code === '3044') sales0 += c - d;
      else if (code === '2611') outVat25 += c - d;
      else if (code === '2621') outVat12 += c - d;
      else if (code === '2631') outVat6 += c - d;
      else if (code === '2641') inVat += d - c;
    });
  });

  const totalOutVat = round2(outVat25 + outVat12 + outVat6);
  const netVat = round2(totalOutVat - inVat);

  return {
    period,
    sales25: round2(sales25),
    sales12: round2(sales12),
    sales6: round2(sales6),
    sales0: round2(sales0),
    outVat25: round2(outVat25),
    outVat12: round2(outVat12),
    outVat6: round2(outVat6),
    totalOutVat,
    inVat: round2(inVat),
    netVat // positiv = att betala, negativ = att få tillbaka
  };
}

/**
 * Fördelar Handelsbolagets överskott mellan delägarna och beräknar schablonavdrag (25%)
 * samt egenavgifter (28,97%) och ungefärlig kommunalskatt (32%) per delägare.
 */
export function calculateHBPartners(profit, partners, vouchers) {
  const safePartners = (partners && partners.length > 0)
    ? partners
    : [{ name: 'Delägare 1', share: 50 }, { name: 'Delägare 2', share: 50 }];

  const totalShare = safePartners.reduce((s, p) => s + (Number(p.share) || 0), 0) || 100;

  return safePartners.map((p, idx) => {
    const sharePct = (Number(p.share) || 0) / totalShare;
    const profitShare = round2(profit * sharePct);
    const positiveShare = Math.max(0, profitShare);
    const schablon = Math.round(positiveShare * 0.25);
    const egenavgifter = Math.round((positiveShare - schablon) * 0.2897);
    const estIncomeTax = Math.round((positiveShare - schablon) * 0.32);
    const netAfterTax = round2(profitShare - egenavgifter - estIncomeTax);

    // Räkna bokförda egna uttag, skatteuttag (F-skatt) och insättningar
    // Delägare 1 / EF: 2013 uttag, 2012 skatt, 2018 insättning. Delägare 2: 2023, 2022, 2028.
    const wAcc = idx === 0 ? '2013' : '2023';
    const tAcc = idx === 0 ? '2012' : '2022';
    const dAcc = idx === 0 ? '2018' : '2028';
    let withdrawals = 0;
    let taxWithdrawals = 0;
    let deposits = 0;
    (vouchers || []).forEach(v => {
      (v.lines || []).forEach(l => {
        const acc = String(l.account);
        if (acc === wAcc) withdrawals += (Number(l.debit) || 0) - (Number(l.credit) || 0);
        if (acc === tAcc) taxWithdrawals += (Number(l.debit) || 0) - (Number(l.credit) || 0);
        if (acc === dAcc) deposits += (Number(l.credit) || 0) - (Number(l.debit) || 0);
      });
    });

    const netWithdrawals = round2(withdrawals + taxWithdrawals - deposits);

    return {
      index: idx,
      name: p.name || `Delägare ${idx + 1}`,
      share: Number(p.share) || 0,
      profitShare,
      schablon,
      egenavgifter,
      estIncomeTax,
      netAfterTax,
      withdrawals: round2(withdrawals),
      taxWithdrawals: round2(taxWithdrawals),
      deposits: round2(deposits),
      netWithdrawals
    };
  });
}

/**
 * Beräknar skatt / resultatöversikt anpassat efter vald företagsform:
 * - 'HB' (Handelsbolag): delägarfördelning, 25% schablonavdrag, 28,97% egenavgifter
 * - 'EF' (Enskild firma): 1 ägare (100%), 25% schablonavdrag, 28,97% egenavgifter
 * - 'AB' (Aktiebolag): 20,6% bolagsskatt på överskott, vinst efter skatt tillgänglig för utdelning/balansering
 */
export function calculateCompanyFormSummary(companyForm, profit, partners, vouchers) {
  const form = ['HB', 'EF', 'AB'].includes(companyForm) ? companyForm : 'HB';
  if (form === 'AB') {
    const taxable = Math.max(0, round2(profit));
    const corpTax = Math.round(taxable * 0.206);
    const netProfit = round2(profit - corpTax);
    return {
      form: 'AB',
      label: 'Aktiebolag (AB)',
      profit: round2(profit),
      corpTaxRate: 20.6,
      corpTax,
      netProfit,
      partners: []
    };
  }
  if (form === 'EF') {
    const ownerName = (partners && partners[0]?.name) || 'Innehavare';
    const list = calculateHBPartners(profit, [{ name: ownerName, share: 100 }], vouchers);
    return {
      form: 'EF',
      label: 'Enskild firma (EF)',
      profit: round2(profit),
      partners: list
    };
  }
  return {
    form: 'HB',
    label: 'Handelsbolag (HB)',
    profit: round2(profit),
    partners: calculateHBPartners(profit, partners, vouchers)
  };
}

/**
 * Bygger en komplett årssammanställning för ett räkenskapsår:
 * - resultat per konto (intäkter 3xxx, kostnader 4–7xxx)
 * - balansräkning per 31 dec (saldon för klass 1 och 2 + ackumulerat resultat)
 * - moms per kvartal och helår
 * - månadsserie (12 månader)
 * - skatt/ägare enligt vald företagsform
 * Ren funktion – används av både vyn och utskriften i app.js samt av testerna.
 */
export function buildAnnualSummary({ vouchers = [], company = {}, year, importedEntries = [] } = {}) {
  const y = Number(year) || new Date().getFullYear();
  const yStr = String(y);
  const form = ['HB', 'EF', 'AB'].includes(company.form) ? company.form : 'HB';
  const allVouchers = Array.isArray(vouchers) ? vouchers : [];
  const yearVouchers = allVouchers.filter(v => String(v.date || '').startsWith(yStr));
  const untilYearEnd = allVouchers.filter(v => String(v.date || '') && String(v.date) <= `${yStr}-12-31`);
  const ledger = summarizeLedger(yearVouchers);
  const cumulative = summarizeLedger(untilYearEnd);
  const vat = calculateVatReport(yearVouchers, 'all');
  const vatQuarters = ['Q1', 'Q2', 'Q3', 'Q4'].map(q => calculateVatReport(yearVouchers, q));
  const tax = calculateCompanyFormSummary(form, ledger.profit, company.partners, yearVouchers);
  // Företagets lönebesked med OB & övertid specat (från bokförda lönebesked under året)
  const payroll = summarizePayrollVouchers(yearVouchers);
  // Företagets egen OB (utdebiterad OB till kunder) under året
  const companyOb = summarizeCompanyOb((Array.isArray(importedEntries) ? importedEntries : [])
    .filter(e => e && String(e.date || '').startsWith(yStr)));

  const collect = (test, sign) => {
    const map = new Map();
    yearVouchers.forEach(v => (v.lines || []).forEach(l => {
      const code = String(l.account || '');
      if (!test(code)) return;
      const d = Number(l.debit) || 0;
      const c = Number(l.credit) || 0;
      const amt = sign === 'income' ? c - d : d - c;
      if (!map.has(code)) map.set(code, { code, name: getAccount(code).name, amount: 0 });
      map.get(code).amount += amt;
    }));
    return Array.from(map.values())
      .map(x => ({ ...x, amount: round2(x.amount) }))
      .filter(x => Math.abs(x.amount) > 0.004)
      .sort((a, b) => a.code.localeCompare(b.code));
  };
  const incomeAccounts = collect(code => code.startsWith('3'), 'income');
  const expenseAccounts = collect(code => /^[4567]/.test(code), 'expense');

  // Balansräkning: saldon (debet − kredit) vid årets slut för kontoklass 1 och 2
  const balanceMap = new Map();
  untilYearEnd.forEach(v => (v.lines || []).forEach(l => {
    const code = String(l.account || '');
    if (!/^[12]/.test(code)) return;
    if (!balanceMap.has(code)) balanceMap.set(code, { code, name: getAccount(code).name, balance: 0 });
    balanceMap.get(code).balance += (Number(l.debit) || 0) - (Number(l.credit) || 0);
  }));
  const balanceAccounts = Array.from(balanceMap.values())
    .map(x => ({ ...x, balance: round2(x.balance) }))
    .filter(x => Math.abs(x.balance) > 0.004)
    .sort((a, b) => a.code.localeCompare(b.code));
  const assets = balanceAccounts.filter(x => x.code.startsWith('1'));
  const liabilities = balanceAccounts.filter(x => x.code.startsWith('2'));
  const assetsSum = round2(assets.reduce((s, x) => s + x.balance, 0));
  const liabilitiesSum = round2(liabilities.reduce((s, x) => s - x.balance, 0));
  const accumulatedResult = cumulative.profit;
  const balanceCheck = round2(assetsSum - liabilitiesSum - accumulatedResult);

  return {
    year: y,
    form,
    yearVouchers,
    ledger,
    cumulative,
    vatQuarters,
    vat,
    tax,
    incomeAccounts,
    expenseAccounts,
    assets,
    liabilities,
    assetsSum,
    liabilitiesSum,
    accumulatedResult,
    balanceCheck,
    payroll,
    companyOb,
    months: ledger.byMonth || {}
  };
}

/**
 * Beräknar obligatoriska vilodagar (6-dygnsregeln 144h + 24h/45h veckovila)
 * för en anställds kombinerade pass (både importerade körda pass och inlagda schemapass).
 */
export function computeEmployeeRestDays(shifts) {
  const result = {};
  const byDate = new Map();
  const pad2 = n => String(n).padStart(2, '0');
  const toDateStr = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const toTimeStr = d => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

  (shifts || []).forEach(s => {
    if (!s || !s.date || s.status === 'off' || s.status === 'sick' || s.status === 'vacation') return;
    const sTime = (s.startTime && /^\d{2}:\d{2}/.test(s.startTime)) ? s.startTime.slice(0, 5) : '07:00';
    const eTime = (s.endTime && /^\d{2}:\d{2}/.test(s.endTime)) ? s.endTime.slice(0, 5) : '16:00';
    const start = new Date(`${s.date}T${sTime}:00`);
    const end = new Date(`${s.date}T${eTime}:00`);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return;
    if (end <= start) end.setDate(end.getDate() + 1);
    byDate.set(s.date, { date: s.date, start, end });
  });

  const workShifts = Array.from(byDate.values()).sort((a, b) => a.start - b.start);
  if (workShifts.length === 0) return result;

  let periodStart = workShifts[0].start;
  let lastWeeklyRestType = null;

  for (let i = 0; i < workShifts.length; i++) {
    const curr = workShifts[i];
    if (i > 0) {
      const prev = workShifts[i - 1];
      const gapH = (curr.start - prev.end) / 3600000;
      if (gapH >= 45) {
        lastWeeklyRestType = 'regular';
        periodStart = curr.start;
      } else if (gapH >= 24) {
        lastWeeklyRestType = 'reduced';
        periodStart = curr.start;
      } else if ((curr.start - periodStart) / 3600000 >= 144) {
        const reqH = lastWeeklyRestType === 'reduced' ? 45 : 24;
        result[curr.date] = {
          type: 'conflict',
          requiredHours: reqH,
          label: '🛑 Vilokrav!',
          detail: `6-dygnsregeln (144h) överskrids — minst ${reqH}h veckovila krävs innan detta pass.`
        };
      }
    }

    const next = workShifts[i + 1];
    const isEndOfChain = !next || ((next.start - curr.end) / 3600000 >= 24);
    if (isEndOfChain && ((curr.end - periodStart) / 3600000 >= 120)) {
      const reqH = lastWeeklyRestType === 'reduced' ? 45 : 24;
      const restEnd = new Date(curr.end.getTime() + reqH * 3600000);
      const endTimeStr = toTimeStr(restEnd);
      const cursor = new Date(`${curr.date}T00:00:00`);
      cursor.setDate(cursor.getDate() + 1);
      const endDay = new Date(restEnd.getFullYear(), restEnd.getMonth(), restEnd.getDate());
      while (cursor <= endDay) {
        const dStr = toDateStr(cursor);
        const dayEnd = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 23, 59, 59);
        const isFull = restEnd >= dayEnd || (toDateStr(restEnd) === dStr && restEnd.getHours() >= 12);
        if (!result[dStr] || result[dStr].type !== 'conflict') {
          result[dStr] = isFull
            ? { type: 'mandatory', requiredHours: reqH, label: reqH >= 45 ? '🛑 Vila 45h' : '🛑 Måste vila', detail: `Obligatorisk veckovila (${reqH}h) t.o.m. ${dStr} kl ${endTimeStr}.` }
            : { type: 'until', requiredHours: reqH, label: `⏳ Vila →${endTimeStr}`, detail: `Veckovila (${reqH}h) pågår till kl ${endTimeStr}.` };
        }
        cursor.setDate(cursor.getDate() + 1);
      }
    }
  }
  return result;
}

/**
 * Exporterar en anställds inlagda/planerade pass som en .ics-kalenderfil
 * som kan importeras direkt i Tidsrapport-appen (Användare & Schema -> Importera .ics).
 */
export function generateEmployeeScheduleICS(employee, shifts) {
  const clean = s => String(s || '').replace(/[\r\n,;]/g, ' ').trim();
  const fmtDT = (dateStr, timeStr) => dateStr.replace(/-/g, '') + 'T' + (timeStr || '07:00').replace(':', '') + '00';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tidsrapport Ekonomi//Schema//SV',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:Schema ${clean(employee?.name || 'Anställd')}`
  ];

  (shifts || []).filter(s => s && s.date && s.status !== 'off').forEach((s, idx) => {
    const summary = clean([s.customerName || 'Pass', s.project, s.note].filter(Boolean).join(' - '));
    lines.push(
      'BEGIN:VEVENT',
      `UID:tidsrapport-${s.id || idx}@ekonomi.local`,
      `DTSTART:${fmtDT(s.date, s.startTime || '07:00')}`,
      `DTEND:${fmtDT(s.date, s.endTime || '16:00')}`,
      `SUMMARY:${summary}`,
      s.note ? `DESCRIPTION:${clean(s.note)}` : 'DESCRIPTION:Inlagt via Tidsrapport Ekonomi',
      'END:VEVENT'
    );
  });

  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
