// Exportmotor:
// - OCR-nummer (Luhn / modul 10)
// - SIE4 (.se) enligt svensk SIE typ 4-standard (både komplett och ren kontoplan)
// - GnuCash Multi-Split CSV (.csv)
// - GnuCash QIF (.qif)
// - GnuCash BAS-kontoplan (.csv) dynamiskt efter bransch & företagsform
// - Generell BAS-kontoplan CSV (semikolon-separerad för Excel / import)
import { BAS_ACCOUNTS, getAccount, getDynamicBasAccounts, getIndustryLabel } from './bas.js';

const COMPANY_FORM_LABEL = { HB: 'Handelsbolag (HB)', EF: 'Enskild firma (EF)', AB: 'Aktiebolag (AB)' };

/** Filtyp för lönespecifikationer som exporteras från ekonomin till personalappen. */
export const PAY_SLIP_TYPE = 'tidsrapport_pay_slip';
export const PAY_SLIP_VERSION = '1.0';

/**
 * Sammanställer företagets uppgifter (från Inställningar) till en textrad som
 * följer med i GnuCash-exporterna (kontonas Notes, transaktionernas Notes och QIF-beskrivning).
 */
export function formatCompanyInfo(company = {}) {
  const c = company || {};
  const parts = [];
  if (c.name) parts.push(`Företag: ${c.name}`);
  if (c.orgNr) parts.push(`Org.nr: ${c.orgNr}`);
  if (c.vatNr) parts.push(`Momsreg.nr: ${c.vatNr}`);
  if (c.form && COMPANY_FORM_LABEL[c.form]) parts.push(`Företagsform: ${COMPANY_FORM_LABEL[c.form]}`);
  if (c.industry) parts.push(`Bransch: ${getIndustryLabel(c.industry)}`);
  const addr = [c.address, c.zipCity].filter(Boolean).join(', ');
  if (addr) parts.push(`Adress: ${addr}`);
  if (c.email) parts.push(`E-post: ${c.email}`);
  if (c.bg) parts.push(`Bankgiro: ${c.bg}`);
  if (c.swish) parts.push(`Swish: ${c.swish}`);
  const partnerList = (Array.isArray(c.partners) ? c.partners : []).filter(p => p && p.name);
  const relevantPartners = c.form === 'EF' ? partnerList.slice(0, 1) : (c.form === 'AB' ? [] : partnerList);
  if (relevantPartners.length > 0) {
    parts.push(`Delägare: ${relevantPartners.map(p => `${p.name} ${Number(p.share) || 0}%`).join(', ')}`);
  }
  return parts.join(' · ');
}

/**
 * Skapar ett svenskt OCR-nummer med längdsiffra + Luhn-kontrollsiffra (modul 10).
 */
export function generateOCR(invoiceNumber) {
  const digits = String(invoiceNumber).replace(/\D/g, '') || '1';
  const lenDigit = String((digits.length + 2) % 10);
  const base = digits + lenDigit;

  let sum = 0;
  let weight = 2;
  for (let i = base.length - 1; i >= 0; i--) {
    let prod = Number(base[i]) * weight;
    if (prod > 9) prod -= 9;
    sum += prod;
    weight = weight === 2 ? 1 : 2;
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return base + String(checkDigit);
}

function sieStr(s) {
  return '"' + String(s || '').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ') + '"';
}

function sieDate(isoDate) {
  return String(isoDate || '').replace(/-/g, '').slice(0, 8);
}

/**
 * Genererar en giltig SIE typ 4-fil (.se) med bransch- & bolagsformsanpassad kontoplan
 * och alla verifikationer.
 */
export function generateSIE4({ company = {}, vouchers = [], year, accounts = null }) {
  const fiscalYear = Number(year) || new Date().getFullYear();
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const activeAccounts = Array.isArray(accounts) && accounts.length > 0
    ? accounts
    : getDynamicBasAccounts({
        form: company.form || 'HB',
        industry: company.industry || 'transport',
        hasEmployees: company.hasEmployees !== false
      });

  const lines = [
    '#FLAGGA 0',
    '#PROGRAM "Tidsrapport Ekonomi" 1.2',
    '#FORMAT PC8',
    `#GEN ${today}`,
    '#SIETYP 4',
    `#FNAMN ${sieStr(company.name || 'Företag')}`,
    `#ORGNR ${sieStr(company.orgNr || '')}`,
    `#ADRESS ${sieStr(company.contact || '')} ${sieStr(company.address || '')} ${sieStr(company.zipCity || '')} ${sieStr(company.phone || '')}`,
    `#RAR 0 ${fiscalYear}0101 ${fiscalYear}1231`,
    '#KPTYP BAS2024',
    '#VALUTA SEK',
    ''
  ];

  // Dynamiska BAS-konton + eventuella extra konton använda i verifikationerna
  const usedCodes = new Set(activeAccounts.map(a => a.code));
  (vouchers || []).forEach(v => (v.lines || []).forEach(l => usedCodes.add(String(l.account))));
  Array.from(usedCodes).sort().forEach(code => {
    const acc = getAccount(code, activeAccounts);
    lines.push(`#KONTO ${acc.code} ${sieStr(acc.name)}`);
  });
  lines.push('');

  const sorted = [...vouchers].sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.number || 0) - (b.number || 0));
  sorted.forEach(v => {
    lines.push(`#VER ${v.series || 'A'} ${v.number} ${sieDate(v.date)} ${sieStr(v.description)} ${today}`);
    lines.push('{');
    (v.lines || []).forEach(l => {
      const amount = Number(((Number(l.debit) || 0) - (Number(l.credit) || 0)).toFixed(2));
      if (amount === 0) return;
      lines.push(`\t#TRANS ${l.account} {} ${amount.toFixed(2)} ${sieDate(v.date)} ${sieStr(l.memo || v.description)}`);
    });
    lines.push('}');
  });

  return lines.join('\r\n') + '\r\n';
}

function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/* ==================== GNU CASH: EXPORTHISTORIK (INGA DUBBLETTER) ==================== */

/** Stabil beteckning för en verifikation, t.ex. "A12" (serie + nummer). */
export function voucherExportKey(v = {}) {
  return `${v.series || 'A'}${v.number ?? ''}`;
}

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ('00000000' + h.toString(16)).slice(-8);
}

/**
 * Fingeravtryck för en verifikations innehåll (datum, text och alla rader).
 * Samma verifikation ger alltid samma värde; ändras något blir värdet ett annat.
 */
export function voucherFingerprint(v = {}) {
  const lines = (v.lines || [])
    .map(l => `${l.account}|${(Number(l.debit) || 0).toFixed(2)}|${(Number(l.credit) || 0).toFixed(2)}|${String(l.memo || '').trim()}`)
    .sort();
  return fnv1a([
    v.series || 'A',
    v.number ?? '',
    v.date || '',
    String(v.description || '').trim(),
    ...lines
  ].join('\n'));
}

/**
 * Delar upp verifikationerna mot exportloggen (nyckel = voucherExportKey, värde = { fp, at, format }):
 *  - added:     aldrig exporterade tidigare
 *  - changed:   exporterade men ändrade sedan dess (hoppas över för att inte dubblera i GnuCash)
 *  - unchanged: redan exporterade och oförändrade
 * GnuCash egna CSV-/QIF-import saknar dubblettkontroll, så filteringen sker här.
 */
export function filterGnucashNewVouchers(vouchers = [], exportLog = {}) {
  const log = (exportLog && typeof exportLog === 'object') ? exportLog : {};
  const added = [];
  const changed = [];
  const unchanged = [];
  (vouchers || []).forEach(v => {
    const key = voucherExportKey(v);
    const fp = voucherFingerprint(v);
    const prev = log[key];
    if (!prev) added.push(v);
    else if (prev.fp !== fp) changed.push({ key, voucher: v });
    else unchanged.push(v);
  });
  return { added, changed, unchanged, skipped: unchanged.length + changed.length };
}

/**
 * GnuCash Multi-Split CSV:
 * Importeras i GnuCash via Arkiv → Importera → Importera transaktioner från CSV.
 * Kryssa i "Multi-split" (Flera delningar), datumformat YYYY-MM-DD, avgränsare komma.
 */
export function generateGnuCashCSV(vouchers, accounts = null, company = null) {
  const header = ['Date', 'Transaction ID', 'Number', 'Description', 'Account', 'Deposit', 'Withdrawal', 'Memo', 'Notes'];
  const rows = [header.join(',')];
  const companyInfo = formatCompanyInfo(company);

  const sorted = [...vouchers].sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.number || 0) - (b.number || 0));
  sorted.forEach(v => {
    const txId = `${v.series || 'A'}${v.number}`;
    let firstRow = true;
    (v.lines || []).forEach(l => {
      const debit = Number(l.debit) || 0;
      const credit = Number(l.credit) || 0;
      if (debit === 0 && credit === 0) return;
      const acc = getAccount(l.account, accounts);
      const isFirst = firstRow;
      firstRow = false;
      rows.push([
        isFirst ? (v.date || '') : '',
        txId,
        isFirst ? txId : '',
        isFirst ? (v.description || '') : '',
        acc.gnucash,
        debit > 0 ? debit.toFixed(2) : '',
        credit > 0 ? credit.toFixed(2) : '',
        l.memo || '',
        // Företagsuppgifterna läggs som transaktionsanteckning på varje verifikation
        (isFirst && companyInfo) ? companyInfo : ''
      ].map(csvCell).join(','));
    });
  });

  return rows.join('\n') + '\n';
}

/**
 * GnuCash QIF-export (.qif):
 * Importeras direkt i GnuCash via Arkiv → Importera → Importera QIF...
 * Stöder multi-split (S/E/$) så moms, intäkter och utlägg hamnar på rätt BAS-konto direkt.
 */
export function generateGnuCashQIF(vouchers, accounts = null, company = null) {
  const companyInfo = formatCompanyInfo(company);
  const lines = [
    '!Account',
    'NTillgångar:Likvida medel:1930 Företagskonto',
    'TBank'
  ];
  // QIF-kontots beskrivning (D) visar företagsuppgifterna i GnuCash
  if (companyInfo) lines.push(`D${companyInfo}`);
  lines.push('^', '!Type:Bank');

  const sorted = [...vouchers].sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.number || 0) - (b.number || 0));
  sorted.forEach(v => {
    const splits = (v.lines || []).filter(l => (Number(l.debit) || 0) !== 0 || (Number(l.credit) || 0) !== 0);
    if (splits.length === 0) return;

    // Hitta bankrad (1930) om den finns, annars använd första raden som huvudkonto
    const bankLine = splits.find(l => String(l.account) === '1930');
    const total = bankLine
      ? Number(((Number(bankLine.debit) || 0) - (Number(bankLine.credit) || 0)).toFixed(2))
      : 0;

    lines.push(`D${v.date || ''}`);
    lines.push(`N${v.series || 'A'}${v.number}`);
    lines.push(`P${v.description || ''}`);
    lines.push(`T${total.toFixed(2)}`);

    splits.forEach(l => {
      if (bankLine && l === bankLine) return;
      const acc = getAccount(l.account, accounts);
      // I QIF bank-kontext har motkonton omvänt tecken jämfört med bankkontot
      const amt = Number(((Number(l.credit) || 0) - (Number(l.debit) || 0)).toFixed(2));
      lines.push(`S${acc.gnucash}`);
      if (l.memo) lines.push(`E${l.memo}`);
      lines.push(`$${amt.toFixed(2)}`);
    });

    lines.push('^');
  });

  return lines.join('\n') + '\n';
}

/**
 * GnuCash-kontoplan (CSV) genererad dynamiskt efter företagsform, bransch och personal:
 * Importeras via Arkiv → Importera → Importera konton från CSV.
 */
export function generateGnuCashAccountsCSV(accounts = null, noteLabel = 'BAS 2024', company = null) {
  const list = Array.isArray(accounts) && accounts.length > 0 ? accounts : BAS_ACCOUNTS;
  const companyInfo = formatCompanyInfo(company);
  const notes = companyInfo ? `${noteLabel} · ${companyInfo}` : noteLabel;
  const typeMap = {
    asset: 'ASSET',
    liability: 'LIABILITY',
    equity: 'EQUITY',
    income: 'INCOME',
    expense: 'EXPENSE'
  };
  const header = ['Type', 'Full Account Name', 'Account Name', 'Account Code', 'Description', 'Account Color', 'Notes', 'Symbol', 'Namespace', 'Hidden', 'Tax Info', 'Placeholder'];
  const rows = [header.join(',')];

  list.forEach(a => {
    const shortName = a.gnucash.split(':').pop();
    rows.push([
      typeMap[a.type] || 'EXPENSE',
      a.gnucash,
      shortName,
      a.code,
      a.name,
      '',
      notes,
      'SEK',
      'CURRENCY',
      'F',
      'F',
      'F'
    ].map(csvCell).join(','));
  });

  return rows.join('\n') + '\n';
}

/**
 * Fristående SIE4-kontoplan (.se) utan verifikationer:
 * Importeras direkt i Fortnox, Visma eEkonomi, Bokio, Björn Lundén m.fl.
 */
export function generateSIE4ChartOfAccounts({ company = {}, accounts = null, year } = {}) {
  return generateSIE4({ company, vouchers: [], year, accounts });
}

/**
 * Generell BAS-kontoplan som semikolon-separerad CSV (UTF-8 med BOM för svensk Excel & andra program).
 */
export function generateStandardBasCSV(accounts = null, profileLabel = 'BAS 2024') {
  const list = Array.isArray(accounts) && accounts.length > 0 ? accounts : BAS_ACCOUNTS;
  const typeSv = {
    asset: 'Tillgång',
    liability: 'Skuld',
    equity: 'Eget kapital',
    income: 'Intäkt',
    expense: 'Kostnad'
  };
  const escSemi = val => {
    const s = String(val ?? '');
    return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const rows = ['Konto;Kontonamn;Kontotyp;GnuCash-sökväg;Profil'];
  list.forEach(a => {
    rows.push([
      a.code,
      a.name,
      typeSv[a.type] || a.type,
      a.gnucash,
      profileLabel
    ].map(escSemi).join(';'));
  });
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}
