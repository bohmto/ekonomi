// Import av JSON-backup från Tidsrapport-appen (Android, PWA & iOS, version 5.x)
// samt HB-exempeldata för snabb provkörning.
import {
  splitTidsrapportEntry, buildTidsrapportBillingRows, summarizeTidsrapportRows
} from './tidsrapport-ob.js';

function safeNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Plockar ut kundens OB- och övertidsinställningar (företagets egna priser mot kunden)
 * så att de följer med från Tidsrapport-backupen in i ekonomisystemet.
 */
export function normalizeTidsrapportCustomer(c) {
  const cust = c || {};
  return {
    id: cust.id,
    name: cust.name || 'Namnlös kund',
    hourly_rate: safeNum(cust.hourly_rate),
    orgNr: cust.orgNr || '',
    address: cust.address || '',
    email: cust.email || '',
    ob_enabled: !!cust.ob_enabled,
    ob_start_time: cust.ob_start_time || '18:00',
    ob_end_time: cust.ob_end_time || '06:00',
    ob_rate_type: cust.ob_rate_type === 'addon' ? 'addon' : 'multiplier',
    ob_rate_value: safeNum(cust.ob_rate_value, 1.5),
    ob_weekend_enabled: !!cust.ob_weekend_enabled,
    ob_weekend_friday_start: cust.ob_weekend_friday_start || '21:00',
    ob_weekend_sunday_end: cust.ob_weekend_sunday_end || '24:00',
    ob_weekend_allday: cust.ob_weekend_allday !== false,
    ob_weekend_start_time: cust.ob_weekend_start_time || '00:00',
    ob_weekend_end_time: cust.ob_weekend_end_time || '23:59',
    ob_weekend_rate_type: cust.ob_weekend_rate_type === 'addon' ? 'addon' : 'multiplier',
    ob_weekend_rate_value: safeNum(cust.ob_weekend_rate_value, 2.0),
    ot_enabled: !!cust.ot_enabled,
    ot_monthly_cap: parseFloat(cust.ot_monthly_cap) === 0 ? 0 : safeNum(cust.ot_monthly_cap, 160),
    ot_rate_type: ['addon', 'fixed_rate'].includes(cust.ot_rate_type) ? cust.ot_rate_type : 'multiplier',
    ot_simple_value: parseFloat(cust.ot_simple_value) === 0 ? 0 : safeNum(cust.ot_simple_value, 1.5),
    ot_qual_value: parseFloat(cust.ot_qual_value) === 0 ? 0 : safeNum(cust.ot_qual_value, 2.0)
  };
}

/**
 * Beräknar ersättning för ett importerat pass med exakt Tidsrapport-logik:
 * kundens egna OB-priser (Morgon-OB, Vardags-OB, Helg-OB) och övertid.
 */
export function calculateImportedEntryAmount(entry, customer) {
  const e = entry || {};
  const rowsMap = buildTidsrapportBillingRows([e], customer ? [customer] : []);
  const rows = rowsMap.get(e.id != null && e.id !== '' ? e.id : e) || splitTidsrapportEntry(e, customer);
  const sum = summarizeTidsrapportRows(rows, customer ? safeNum(customer.hourly_rate) : 0);
  return {
    hours: sum.hours,
    rate: sum.rate,
    obHours: sum.obHours,
    obRate: sum.obRate,
    normalHours: sum.normalHours,
    normalAmount: sum.normalAmount,
    obAmount: sum.obAmount,
    otHours: sum.otHours,
    otAmount: sum.otAmount,
    amount: Math.round(sum.amount * 100) / 100,
    categories: sum.categories,
    segments: rows.map(r => ({
      category: r.category,
      label: r.label,
      date: r.date,
      startTime: r.startTime,
      endTime: r.endTime,
      hours: r.hours,
      rate: Math.round(r.rate * 100) / 100,
      cost: r.cost
    }))
  };
}

export function calculateExpenseAmount(exp) {
  if (!exp) return 0;
  if (exp.kind === 'mileage') {
    return Number((safeNum(exp.km) * safeNum(exp.kmRate, 25)).toFixed(2));
  }
  return Number(safeNum(exp.amount).toFixed(2));
}

/**
 * Läser in en JSON-backup från Tidsrapport-appen (Android/PWA/iOS).
 */
export function parseTidsrapportBackup(jsonText) {
  let raw;
  try {
    raw = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
  } catch (err) {
    throw new Error('Filen är inte giltig JSON: ' + err.message);
  }

  if (!raw || typeof raw !== 'object') {
    throw new Error('Ogiltigt filformat.');
  }

  // Stöd både direkt backup-objekt och full export med flera profiler
  const customers = Array.isArray(raw.customers) ? raw.customers : [];
  const entries = Array.isArray(raw.entries) ? raw.entries : [];
  const expenses = Array.isArray(raw.expenses) ? raw.expenses : [];
  const clientInfo = raw.clientInfo || raw.client || {};

  if (customers.length === 0 && entries.length === 0 && expenses.length === 0) {
    throw new Error('Hittade inga kunder, pass eller utlägg i filen.');
  }

  // Beräkna alla pass tillsammans så att månadsövertid per kund räknas ut precis som i Tidsrapport
  const billingMap = buildTidsrapportBillingRows(entries, customers);
  const normalizedEntries = entries.map((e, idx) => {
    const cust = customers.find(c => c.id === e.customerId);
    const rows = billingMap.get(e.id != null && e.id !== '' ? e.id : e) || splitTidsrapportEntry(e, cust);
    const sum = summarizeTidsrapportRows(rows, cust ? safeNum(cust.hourly_rate) : 0);
    return {
      id: e.id || `imp_e_${Date.now()}_${idx}`,
      date: e.date || '',
      startTime: e.startTime || '',
      endTime: e.endTime || '',
      breakMin: Number(e.breakMin) || 0,
      breaks: Array.isArray(e.breaks) ? e.breaks : [],
      customerId: e.customerId || '',
      customerName: cust ? cust.name : (e.customerName || 'Okänd kund'),
      project: e.project || '',
      desc: e.desc || '',
      hours: sum.hours,
      obHours: sum.obHours,
      obRate: sum.obRate,
      normalHours: sum.normalHours,
      normalAmount: sum.normalAmount,
      obAmount: sum.obAmount,
      otHours: sum.otHours,
      otAmount: sum.otAmount,
      rate: sum.rate,
      amount: sum.amount,
      invoiceRows: rows.map(r => ({
        category: r.category,
        label: r.label,
        date: r.date,
        startTime: r.startTime,
        endTime: r.endTime,
        hours: r.hours,
        rate: Math.round(r.rate * 100) / 100,
        cost: r.cost
      })),
      segments: rows.map(r => ({
        category: r.category,
        label: r.label,
        date: r.date,
        startTime: r.startTime,
        endTime: r.endTime,
        hours: r.hours,
        rate: Math.round(r.rate * 100) / 100,
        cost: r.cost
      })),
      invoiced: false
    };
  });

  const normalizedExpenses = expenses.map((ex, idx) => {
    const cust = customers.find(c => c.id === ex.customerId);
    const amount = calculateExpenseAmount(ex);
    const isMileage = ex.kind === 'mileage';
    // Anta 25% moms (20% av inkl. moms) på vanliga utlägg, 0% på milersättning
    const vatRate = isMileage ? 0 : 25;
    const vatAmount = vatRate > 0 ? Number((amount - amount / (1 + vatRate / 100)).toFixed(2)) : 0;
    return {
      id: ex.id || `imp_x_${Date.now()}_${idx}`,
      date: ex.date || '',
      kind: isMileage ? 'mileage' : 'expense',
      customerId: ex.customerId || '',
      customerName: cust ? cust.name : '',
      desc: ex.desc || (isMileage ? 'Milersättning' : 'Utlägg'),
      km: safeNum(ex.km),
      kmRate: safeNum(ex.kmRate, 25),
      amount,
      vatRate,
      vatAmount,
      account: isMileage ? '5800' : '5611',
      receipt: ex.receipt || '',
      booked: false,
      invoiced: false
    };
  });

  return {
    sourceVersion: raw.version || 'okänd',
    clientInfo,
    customers: customers.map(c => normalizeTidsrapportCustomer(c)),
    entries: normalizedEntries,
    expenses: normalizedExpenses
  };
}

/**
 * Skapar ett realistiskt exempel för ett svenskt Handelsbolag inom transport/konsult
 * så att alla vyer (fakturor, bokföring, GnuCash, SIE4, moms, delägare) kan testas direkt.
 */
export function buildSampleHBData() {
  const customers = [
    { id: 'c_nord', name: 'Nordlogistik AB', hourly_rate: 520, orgNr: '556789-1234', address: 'Industrivägen 12, 411 04 Göteborg', email: 'faktura@nordlogistik.se' },
    { id: 'c_svea', name: 'Svea Distribution AB', hourly_rate: 495, orgNr: '559123-4567', address: 'Hamngatan 8, 211 22 Malmö', email: 'ekonomi@sveadist.se' }
  ];

  const entries = [
    { id: 'se1', date: '2026-11-03', startTime: '06:00', endTime: '15:00', customerId: 'c_nord', customerName: 'Nordlogistik AB', project: 'Fjärrkörning', desc: 'Göteborg–Jönköping', hours: 8.5, obHours: 0, rate: 520, amount: 4420, invoiced: true },
    { id: 'se2', date: '2026-11-04', startTime: '06:00', endTime: '15:30', customerId: 'c_nord', customerName: 'Nordlogistik AB', project: 'Fjärrkörning', desc: 'Jönköping–Göteborg', hours: 9, obHours: 0, rate: 520, amount: 4680, invoiced: true },
    { id: 'se3', date: '2026-11-10', startTime: '07:00', endTime: '16:00', customerId: 'c_svea', customerName: 'Svea Distribution AB', project: 'Distribution', desc: 'Skånerundan', hours: 8.5, obHours: 0, rate: 495, amount: 4208, invoiced: false },
    { id: 'se4', date: '2026-11-11', startTime: '14:00', endTime: '22:00', customerId: 'c_svea', customerName: 'Svea Distribution AB', project: 'Kvällstur', desc: 'Terminal–Malmö (inkl. OB)', hours: 7.5, obHours: 4, rate: 495, amount: 4208, invoiced: false }
  ];

  const expenses = [
    { id: 'sx1', date: '2026-11-04', kind: 'expense', customerId: 'c_nord', customerName: 'Nordlogistik AB', desc: 'Diesel Circle K (inkl. 25% moms)', km: 0, kmRate: 0, amount: 1850, vatRate: 25, vatAmount: 370, account: '5611', receipt: '', booked: true, invoiced: false },
    { id: 'sx2', date: '2026-11-11', kind: 'mileage', customerId: 'c_svea', customerName: 'Svea Distribution AB', desc: 'Milersättning servicebil', km: 14, kmRate: 25, amount: 350, vatRate: 0, vatAmount: 0, account: '5800', receipt: '', booked: false, invoiced: false }
  ];

  const employees = [
    {
      id: 'emp_anna',
      name: 'Anna Berg',
      role: 'Chaufför CE',
      folderName: 'Personal/Anna_Berg',
      hourlyWage: 215,
      taxPct: 30,
      email: 'anna@nordvast-hb.se',
      phone: '070-111 22 33',
      color: '#1d4ed8',
      files: [{ name: 'tidsrapport-anna-2026-12.json', importedAt: '2026-12-09', count: 4 }],
      shifts: [
        { id: 'es1', date: '2026-12-07', startTime: '06:00', endTime: '15:00', breakMin: 30, hours: 8.5, customerName: 'Nordlogistik AB', project: 'Fjärrkörning', note: 'Kört pass', source: 'imported', status: 'work' },
        { id: 'es2', date: '2026-12-08', startTime: '06:00', endTime: '15:00', breakMin: 30, hours: 8.5, customerName: 'Nordlogistik AB', project: 'Fjärrkörning', note: 'Kört pass', source: 'imported', status: 'work' },
        { id: 'es3', date: '2026-12-09', startTime: '06:00', endTime: '15:00', breakMin: 30, hours: 8.5, customerName: 'Nordlogistik AB', project: 'Fjärrkörning', note: 'Kört pass', source: 'imported', status: 'work' },
        { id: 'es4', date: '2026-12-10', startTime: '07:00', endTime: '16:00', breakMin: 30, hours: 8.5, customerName: 'Svea Distribution AB', project: 'Planerad runda', note: 'Inlagt schema', source: 'planned', status: 'work' },
        { id: 'es5', date: '2026-12-11', startTime: '07:00', endTime: '16:00', breakMin: 30, hours: 8.5, customerName: 'Svea Distribution AB', project: 'Planerad runda', note: 'Inlagt schema', source: 'planned', status: 'work' },
        { id: 'es6', date: '2026-12-12', startTime: '07:00', endTime: '15:00', breakMin: 30, hours: 7.5, customerName: 'Nordlogistik AB', project: 'Lördagstur', note: 'Inlagt schema', source: 'planned', status: 'work' }
      ]
    },
    {
      id: 'emp_erik',
      name: 'Erik Holm',
      role: 'Distributionsförare',
      folderName: 'Personal/Erik_Holm',
      hourlyWage: 205,
      taxPct: 30,
      email: 'erik@nordvast-hb.se',
      phone: '070-444 55 66',
      color: '#0f766e',
      files: [{ name: 'tidsrapport-erik-2026-12.json', importedAt: '2026-12-09', count: 2 }],
      shifts: [
        { id: 'es7', date: '2026-12-08', startTime: '07:00', endTime: '16:00', breakMin: 30, hours: 8.5, customerName: 'Svea Distribution AB', project: 'Malmö', note: 'Kört pass', source: 'imported', status: 'work' },
        { id: 'es8', date: '2026-12-09', startTime: '14:00', endTime: '22:00', breakMin: 30, hours: 7.5, customerName: 'Svea Distribution AB', project: 'Kvällstur', note: 'Kört pass', source: 'imported', status: 'work' },
        { id: 'es9', date: '2026-12-14', startTime: '07:00', endTime: '16:00', breakMin: 30, hours: 8.5, customerName: 'Nordlogistik AB', project: 'Måndagsrunda', note: 'Inlagt schema', source: 'planned', status: 'work' }
      ]
    }
  ];

  return { customers, entries, expenses, employees };
}
