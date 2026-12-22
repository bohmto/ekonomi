// OB- och övertidsberäkning för företagets fakturering till kunder.
// Samma regler och kundinställningar som i Tidsrapport-appen
// (app/src/main/assets/app.js: splitEntryForReport, isWeekendObMinute,
// buildReportRowsWithOvertime m.fl.). På så sätt följer kundernas egna OB-priser
// och övertidsinställningar från Tidsrapport med in i ekonomisystemet.
//
// Kategorier: 'normal' (arbete), 'morning' (Morgon-OB), 'evening' (Vardags-OB),
// 'weekend' (Helg-OB), 'overtime' (Övertid) och 'overtimeQual' (Kval. övertid).

const EXTRA_HOLIDAY_DATES = new Set();
const HOLIDAY_CACHE = new Map();

function safeNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function timeToMins(tStr) {
  if (!tStr || typeof tStr !== 'string' || !tStr.includes(':')) return 0;
  const [h, m] = tStr.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function formatLocalDateStr(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysToDateStr(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return formatLocalDateStr(dt);
}

function getEasterSunday(year) {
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
 * Helgdagar och klämdagar för ett år – samma lista som Tidsrapport-appen använder
 * för Helg-OB och kvalificerad övertid.
 */
export function getTidsrapportHolidays(year) {
  const y = Number(year);
  if (HOLIDAY_CACHE.has(y)) return HOLIDAY_CACHE.get(y);
  const days = new Set([
    `${y}-01-01`, `${y}-01-06`, `${y}-05-01`, `${y}-06-06`,
    `${y}-12-24`, `${y}-12-25`, `${y}-12-26`, `${y}-12-31`
  ]);
  const easter = getEasterSunday(y);
  [-2, -1, 1, 39, 49, 50].forEach(offset => {
    const dt = new Date(easter.getFullYear(), easter.getMonth(), easter.getDate() + offset);
    days.add(formatLocalDateStr(dt));
  });
  for (let day = 19; day <= 25; day++) {
    const dt = new Date(y, 5, day);
    if (dt.getDay() === 6) {
      days.add(formatLocalDateStr(dt));
      days.add(formatLocalDateStr(new Date(y, 5, day - 1)));
      break;
    }
  }
  for (let offset = 0; offset <= 6; offset++) {
    const dt = new Date(y, 9, 31 + offset);
    if (dt.getDay() === 6) {
      days.add(formatLocalDateStr(dt));
      break;
    }
  }
  HOLIDAY_CACHE.set(y, days);
  return days;
}

export function isTidsrapportHolidayOrKlamdag(dateStr) {
  if (!dateStr) return false;
  if (EXTRA_HOLIDAY_DATES.has(dateStr)) return true;
  const year = parseInt(String(dateStr).slice(0, 4), 10);
  if (isNaN(year)) return false;
  return getTidsrapportHolidays(year).has(dateStr);
}

export function isTidsrapportWeekend(dateStr) {
  if (!dateStr) return false;
  if (isTidsrapportHolidayOrKlamdag(dateStr)) return true;
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const day = new Date(y, m - 1, d).getDay();
  return day === 0 || day === 6;
}

/**
 * Helg-OB för en minut: helg/helgdag/klämdag, fredag från kundens fredagsstart
 * samt söndag fram till kundens söndagsslut (måndagar och dagar efter helgdag).
 */
export function isTidsrapportWeekendObMinute(dateStr, minuteOfDay, customer) {
  if (!dateStr) return false;
  const fridayStartStr = (customer && customer.ob_weekend_friday_start) ? customer.ob_weekend_friday_start : '21:00';
  const fridayStartMins = timeToMins(fridayStartStr);
  const sundayEndStr = (customer && customer.ob_weekend_sunday_end) ? customer.ob_weekend_sunday_end : '24:00';
  const sundayEndMins = (sundayEndStr === '24:00' || sundayEndStr === '00:00') ? 0 : timeToMins(sundayEndStr);

  if (isTidsrapportHolidayOrKlamdag(dateStr)) return true;

  const [y, m, d] = String(dateStr).split('-').map(Number);
  const day = new Date(y, m - 1, d).getDay();

  if (day === 0 || day === 6) {
    if (customer && customer.ob_weekend_allday === false) {
      const wStart = timeToMins(customer.ob_weekend_start_time || '00:00');
      const wEnd = timeToMins(customer.ob_weekend_end_time || '23:59');
      return minuteOfDay >= wStart && minuteOfDay <= wEnd;
    }
    return true;
  }

  if (day === 5 && fridayStartMins > 0 && minuteOfDay >= fridayStartMins) return true;

  const nextDateStr = addDaysToDateStr(dateStr, 1);
  if (isTidsrapportHolidayOrKlamdag(nextDateStr) && fridayStartMins > 0 && minuteOfDay >= fridayStartMins) return true;

  if (sundayEndMins > 0 && minuteOfDay < sundayEndMins) {
    const prevDateStr = addDaysToDateStr(dateStr, -1);
    if (day === 1 || isTidsrapportHolidayOrKlamdag(prevDateStr)) return true;
  }

  return false;
}

/** Minuter under passet som ligger i specificerade raster (entry.breaks). */
function getBreakMinuteSet(entry, startM, endM) {
  const breakSet = new Set();
  if (Array.isArray(entry.breaks) && entry.breaks.length > 0) {
    let matchedAny = false;
    entry.breaks.forEach(b => {
      if (!b || !b.start || !b.end) return;
      let bStart = timeToMins(b.start);
      let bEnd = timeToMins(b.end);
      if (bEnd < bStart) bEnd += 24 * 60;

      while (bStart < startM - 720) {
        bStart += 1440;
        bEnd += 1440;
      }
      if (bEnd <= startM && bStart + 1440 < endM) {
        bStart += 1440;
        bEnd += 1440;
      }

      const clampedStart = Math.max(startM, bStart);
      const clampedEnd = Math.min(endM, bEnd);
      for (let m = clampedStart; m < clampedEnd; m++) {
        breakSet.add(m);
        matchedAny = true;
      }
    });
    if (matchedAny) return breakSet;
  }
  return null;
}

/** Pris för en timme OB enligt kundens inställningar (multiplikator eller tillägg). */
export function getTidsrapportObRates(customer) {
  const baseRate = customer ? safeNum(customer.hourly_rate) : 0;
  const weekdayObRate = customer && customer.ob_rate_type === 'addon'
    ? baseRate + safeNum(customer.ob_rate_value)
    : baseRate * (safeNum(customer.ob_rate_value) || 1.5);
  const weekendEnabled = !!(customer && customer.ob_enabled && customer.ob_weekend_enabled);
  const weekendObRate = weekendEnabled
    ? (customer.ob_weekend_rate_type === 'addon'
      ? baseRate + safeNum(customer.ob_weekend_rate_value)
      : baseRate * (safeNum(customer.ob_weekend_rate_value) || 2.0))
    : weekdayObRate;
  return { baseRate, weekdayObRate, weekendObRate };
}

/** Övertidspris per timme (enkel eller kvalificerad) enligt kundens inställningar. */
export function getTidsrapportOvertimeRate(baseRate, customer, isQualified = false) {
  const type = (customer && customer.ot_rate_type) || 'multiplier';
  const val = isQualified
    ? (parseFloat(customer?.ot_qual_value) === 0 ? 0 : safeNum(customer?.ot_qual_value, 2.0))
    : (parseFloat(customer?.ot_simple_value) === 0 ? 0 : safeNum(customer?.ot_simple_value, 1.5));

  if (type === 'addon') return baseRate + val;
  if (type === 'fixed_rate') return val;
  return baseRate * val;
}

/** Timmar för ett pass: entry.hours, annars uträknat från start/slut minus rast. */
function getEntryHours(entry, startM, endM) {
  const stored = safeNum(entry.hours);
  if (stored > 0) return stored;
  const breakMin = parseInt(entry.breakMin, 10) || 0;
  return Math.max(0, Number((((endM - startM) - breakMin) / 60).toFixed(2)));
}

function makeRow(category, label, p) {
  return {
    category,
    label,
    date: p.date,
    startTime: p.startTime,
    endTime: p.endTime,
    breakMin: p.breakMin,
    hours: p.hours,
    normalHours: p.normalHours,
    obHours: p.obHours,
    otHours: p.otHours || 0,
    rate: p.rate,
    cost: p.cost,
    project: p.project || '',
    customerName: p.customerName || '',
    desc: p.desc || ''
  };
}

/**
 * Delar upp ett pass i rapportrader (arbete, Morgon-OB, Vardags-OB, Helg-OB)
 * utifrån kundens egna OB-inställningar. Motsvarar splitEntryForReport i Tidsrapport.
 */
export function splitTidsrapportEntry(entry, customer) {
  const rows = [];
  if (!entry) return rows;
  const startTime = entry.startTime || '00:00';
  const endTime = entry.endTime || '00:00';
  const baseRate = customer ? safeNum(customer.hourly_rate) : 0;
  const custName = customer ? customer.name : 'Okänd kund';
  const proj = entry.project || '';
  const desc = entry.desc || '';
  const totalBreakMins = parseInt(entry.breakMin, 10) || 0;

  const startM = timeToMins(startTime);
  let endM = timeToMins(endTime);
  if (endM < startM) endM += 24 * 60;

  if (!customer || !customer.ob_enabled) {
    const hoursVal = getEntryHours(entry, startM, endM);
    rows.push(makeRow('normal', 'Arbete', {
      date: entry.date || '', startTime, endTime, breakMin: totalBreakMins,
      normalHours: hoursVal, obHours: 0, otHours: 0, hours: hoursVal,
      rate: baseRate, cost: Math.round(hoursVal * baseRate * 100) / 100,
      project: proj, customerName: custName, desc
    }));
    return rows;
  }

  const obStartM = timeToMins(customer.ob_start_time || '18:00');
  const obEndM = timeToMins(customer.ob_end_time || '06:00');
  const { weekdayObRate, weekendObRate } = getTidsrapportObRates(customer);
  const weekendObEnabled = !!(customer.ob_enabled && customer.ob_weekend_enabled);

  const explicitBreakMinutes = getBreakMinuteSet(entry, startM, endM);
  let unplacedBreakMins = explicitBreakMinutes ? 0 : totalBreakMins;

  const buckets = new Map();
  const getBucket = (category, dateStr, minuteOfDay) => {
    const key = `${category}|${dateStr}`;
    if (!buckets.has(key)) {
      buckets.set(key, { category, date: dateStr, mins: 0, breakMins: 0, firstMin: minuteOfDay, lastMin: minuteOfDay });
    }
    return buckets.get(key);
  };

  for (let m = startM; m < endM; m++) {
    const dayOffset = Math.floor(m / 1440);
    const minuteOfDay = ((m % 1440) + 1440) % 1440;
    const currentDateStr = dayOffset === 0 ? entry.date : addDaysToDateStr(entry.date, dayOffset);

    let category = 'normal';
    if (weekendObEnabled && isTidsrapportWeekendObMinute(currentDateStr, minuteOfDay, customer)) {
      category = 'weekend';
    } else if (minuteOfDay < obEndM || minuteOfDay >= obStartM) {
      category = minuteOfDay < obEndM ? 'morning' : 'evening';
    }

    const b = getBucket(category, currentDateStr, minuteOfDay);
    b.lastMin = minuteOfDay;
    if (explicitBreakMinutes && explicitBreakMinutes.has(m)) b.breakMins += 1;
    else b.mins += 1;
  }

  if (unplacedBreakMins > 0) {
    for (const b of buckets.values()) {
      if (unplacedBreakMins <= 0) break;
      const deduct = Math.min(b.mins, unplacedBreakMins);
      b.mins -= deduct;
      b.breakMins += deduct;
      unplacedBreakMins -= deduct;
    }
  }

  const formatMinOfDay = (m) => {
    const clamped = Math.max(0, Math.min(1440, m));
    if (clamped === 1440) return '24:00';
    const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
    const mm = String(clamped % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  };

  for (const b of buckets.values()) {
    if (b.mins <= 0) continue;
    const hoursVal = Number((b.mins / 60).toFixed(2));
    const segStart = formatMinOfDay(b.firstMin);
    const segEnd = formatMinOfDay(b.lastMin + 1);

    if (b.category === 'weekend') {
      rows.push(makeRow('weekend', 'Helg-OB', {
        date: b.date, startTime: segStart, endTime: segEnd, breakMin: b.breakMins,
        normalHours: 0, obHours: hoursVal, otHours: 0, hours: hoursVal,
        rate: weekendObRate, cost: Math.round(hoursVal * weekendObRate * 100) / 100,
        project: (proj ? proj + ' ' : '') + '(Helg-OB)', customerName: custName,
        desc: (desc ? desc + ' - ' : '') + `Helg-OB (${b.date} ${segStart}–${segEnd})`
      }));
    } else if (b.category === 'morning' || b.category === 'evening') {
      const isMorning = b.category === 'morning';
      const label = isMorning ? 'Morgon-OB' : 'Vardags-OB';
      rows.push(makeRow(b.category, label, {
        date: b.date, startTime: segStart, endTime: segEnd, breakMin: b.breakMins,
        normalHours: 0, obHours: hoursVal, otHours: 0, hours: hoursVal,
        rate: weekdayObRate, cost: Math.round(hoursVal * weekdayObRate * 100) / 100,
        project: (proj ? proj + ' ' : '') + `(${label})`, customerName: custName,
        desc: (desc ? desc + ' - ' : '') + `${isMorning ? 'Morgon' : 'Kvälls'}-OB (${b.date} ${segStart}–${segEnd})`
      }));
    } else {
      rows.push(makeRow('normal', 'Arbete', {
        date: b.date, startTime: segStart, endTime: segEnd, breakMin: b.breakMins,
        normalHours: hoursVal, obHours: 0, otHours: 0, hours: hoursVal,
        rate: baseRate, cost: Math.round(hoursVal * baseRate * 100) / 100,
        project: proj, customerName: custName, desc
      }));
    }
  }

  return rows;
}

/**
 * Bygger faktureringsrader för en lista pass inkl. månadsövertid per kund (kundens
 * ot_enabled/ot_monthly_cap och övertidspriser). Motsvarar buildReportRowsWithOvertime
 * i Tidsrapport. Returnerar en Map: entry.id (eller själva entry-objektet om id saknas)
 * → slutliga rader.
 */
export function buildTidsrapportBillingRows(entries, customers) {
  const list = Array.isArray(entries) ? entries : [];
  const custList = Array.isArray(customers) ? customers : [];
  const groups = new Map();

  list.forEach(entry => {
    if (!entry || !entry.date || !entry.customerId) return;
    const ym = String(entry.date).slice(0, 7);
    const key = `${entry.customerId}|${ym}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  });

  const entryRowsMap = new Map();
  const keyOf = entry => (entry.id != null && entry.id !== '' ? entry.id : entry);

  groups.forEach((groupEntries, key) => {
    const customerId = key.split('|')[0];
    const customer = custList.find(c => c.id === customerId);
    const baseRate = customer ? safeNum(customer.hourly_rate) : 0;
    const otEnabled = !!(customer && customer.ot_enabled);
    const monthlyCap = otEnabled
      ? (parseFloat(customer.ot_monthly_cap) === 0 ? 0 : safeNum(customer.ot_monthly_cap, 160))
      : Infinity;

    const sorted = [...groupEntries].sort((a, b) => {
      const dA = `${a.date}T${a.startTime || '00:00'}`;
      const dB = `${b.date}T${b.startTime || '00:00'}`;
      return dA.localeCompare(dB);
    });

    let accumulatedHours = 0;

    sorted.forEach(entry => {
      const parts = splitTidsrapportEntry(entry, customer);
      const finalRows = [];

      parts.forEach(p => {
        const segHours = safeNum(p.hours);
        if (!otEnabled || segHours <= 0) {
          finalRows.push(p);
          return;
        }

        const prevAcc = accumulatedHours;
        accumulatedHours = Number((accumulatedHours + segHours).toFixed(4));

        if (accumulatedHours <= monthlyCap) {
          finalRows.push(p);
        } else {
          const withinCapHours = Math.max(0, Number((monthlyCap - prevAcc).toFixed(4)));
          const overCapHours = Number((segHours - withinCapHours).toFixed(4));

          if (withinCapHours > 0) {
            finalRows.push({
              ...p,
              normalHours: p.normalHours > 0 ? Number(withinCapHours.toFixed(2)) : 0,
              obHours: p.obHours > 0 ? Number(withinCapHours.toFixed(2)) : 0,
              hours: Number(withinCapHours.toFixed(2)),
              cost: Math.round(withinCapHours * safeNum(p.rate) * 100) / 100
            });
          }

          if (overCapHours > 0) {
            const isQual = isTidsrapportWeekend(p.date || entry.date) || (p.project && p.project.includes('Helg-OB'));
            const otRate = getTidsrapportOvertimeRate(baseRate, customer, isQual);
            const otLabel = isQual ? 'Kval. övertid' : 'Övertid';
            finalRows.push(makeRow(isQual ? 'overtimeQual' : 'overtime', otLabel, {
              date: p.date, startTime: p.startTime, endTime: p.endTime,
              breakMin: withinCapHours === 0 ? p.breakMin : 0,
              normalHours: 0, obHours: 0, otHours: Number(overCapHours.toFixed(2)),
              hours: Number(overCapHours.toFixed(2)), rate: otRate,
              cost: Math.round(overCapHours * otRate * 100) / 100,
              project: (entry.project ? entry.project + ' ' : '') + `(${otLabel})`,
              customerName: p.customerName,
              desc: (entry.desc ? entry.desc + ' - ' : '') + `${otLabel} över ${monthlyCap}h/mån`
            }));
          }
        }
      });

      entryRowsMap.set(keyOf(entry), finalRows);
    });
  });

  return entryRowsMap;
}

/**
 * Slår ihop en entries rapportrader till timmar och belopp per kategori.
 */
export function summarizeTidsrapportRows(rows, baseRate = 0) {
  const empty = {
    hours: 0, normalHours: 0, normalAmount: 0, obHours: 0, obAmount: 0, obRate: 0,
    otHours: 0, otAmount: 0, amount: 0, rate: safeNum(baseRate),
    categories: { morning: { hours: 0, amount: 0 }, evening: { hours: 0, amount: 0 }, weekend: { hours: 0, amount: 0 }, overtime: { hours: 0, amount: 0 }, overtimeQual: { hours: 0, amount: 0 } }
  };
  if (!Array.isArray(rows) || rows.length === 0) return empty;

  const sum = {
    hours: 0, normalHours: 0, normalAmount: 0, obHours: 0, obAmount: 0, otHours: 0, otAmount: 0, amount: 0
  };
  const cats = empty.categories;
  rows.forEach(r => {
    const h = safeNum(r.hours);
    const cost = safeNum(r.cost);
    sum.hours += h;
    sum.amount += cost;
    if (r.category === 'morning' || r.category === 'evening' || r.category === 'weekend') {
      sum.obHours += h;
      sum.obAmount += cost;
      cats[r.category].hours += h;
      cats[r.category].amount += cost;
    } else if (r.category === 'overtime' || r.category === 'overtimeQual') {
      sum.otHours += h;
      sum.otAmount += cost;
      cats[r.category].hours += h;
      cats[r.category].amount += cost;
    } else {
      sum.normalHours += h;
      sum.normalAmount += cost;
    }
  });

  const r2 = n => Math.round(n * 100) / 100;
  const obHours = r2(sum.obHours);
  const obAmount = r2(sum.obAmount);
  const roundCats = c => ({ hours: r2(c.hours), amount: r2(c.amount) });
  return {
    hours: r2(sum.hours),
    normalHours: r2(sum.normalHours),
    normalAmount: r2(sum.normalAmount),
    obHours,
    obAmount,
    obRate: obHours > 0 ? r2(obAmount / obHours) : 0,
    otHours: r2(sum.otHours),
    otAmount: r2(sum.otAmount),
    amount: r2(sum.amount),
    rate: safeNum(baseRate),
    categories: {
      morning: roundCats(cats.morning),
      evening: roundCats(cats.evening),
      weekend: roundCats(cats.weekend),
      overtime: roundCats(cats.overtime),
      overtimeQual: roundCats(cats.overtimeQual)
    }
  };
}
