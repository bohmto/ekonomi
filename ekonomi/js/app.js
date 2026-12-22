import { getAccount, getDynamicBasAccounts, getIndustryLabel } from './bas.js';
import {
  generateOCR, generateSIE4, generateSIE4ChartOfAccounts, generateGnuCashCSV,
  generateGnuCashQIF, generateGnuCashAccountsCSV, generateStandardBasCSV,
  voucherExportKey, voucherFingerprint, filterGnucashNewVouchers,
  PAY_SLIP_TYPE, PAY_SLIP_VERSION
} from './exports.js';
import { parseTidsrapportBackup, buildSampleHBData } from './import.js';
import {
  round2, validateVoucherLines, buildInvoiceVoucher, buildInvoicePaymentVoucher,
  buildExpenseVoucher, buildPartnerTransferVoucher, calculatePayroll,
  buildPayrollVoucher, summarizeLedger, calculateVatReport, calculateCompanyFormSummary,
  buildAnnualSummary, calculateTransportPayroll, summarizeCompanyOb, TRANSPORT_AVTAL_2026,
  calculateHourlyPayroll, getEmployeePayModel, SEMESTERLAGEN
} from './accounting.js';
import { initEmployeesUI, renderEmployeesView, resetEmployeesUI, writePaySlipToEmployeeFolder } from './employees.js';
import { initCustomersUI, renderCustomersView, resetCustomersUI } from './customers.js';
import {
  COMPANY_SUBFOLDERS,
  getCompanyFolderStatus,
  getCompanyFolderHandle,
  pickCompanyFolder,
  reactivateCompanyFolder,
  ensureAllCompanySubfolders,
  writeFileToCompanySubfolder,
  disconnectCompanyFolder,
  resetCompanyFolderUI,
  onCompanyFolderChange
} from './company-folder.js';

const STORAGE_KEY = 'tidsrapport_ekonomi_hb_v1';
const COMPANY_FORM_LABELS = { HB: 'Handelsbolag', EF: 'Enskild firma', AB: 'Aktiebolag' };
const COMPANY_FORM_POSSESSIVE = { HB: 'ditt handelsbolag', EF: 'din enskilda firma', AB: 'ditt aktiebolag' };
const COMPANY_FORM_OWNER_WORD = { HB: 'delägare', EF: 'ägare', AB: 'aktieägare' };
const MONTH_NAMES_SV = ['Januari', 'Februari', 'Mars', 'April', 'Maj', 'Juni', 'Juli', 'Augusti', 'September', 'Oktober', 'November', 'December'];

function defaultState() {
  return {
    version: '1.1',
    company: {
      form: 'HB',
      industry: 'transport',
      hasEmployees: true,
      name: '',
      orgNr: '',
      vatNr: '',
      bg: '',
      swish: '',
      email: '',
      address: '',
      zipCity: '',
      partners: [
        { name: 'Delägare 1', share: 50 },
        { name: 'Delägare 2', share: 50 }
      ]
    },
    customers: [],
    employees: [],
    importedEntries: [],
    importedExpenses: [],
    invoices: [],
    vouchers: [],
    gnucashExport: {},
    nextInvoiceNumber: 1001,
    nextVoucherNumber: 1
  };
}

/** Exportlogg för GnuCash: nyckel "A12" → { fp, at, format }. Hindrar dubbletter vid ny import. */
function getGnucashExportLog() {
  if (!state.gnucashExport || typeof state.gnucashExport !== 'object' || Array.isArray(state.gnucashExport)) {
    state.gnucashExport = {};
  }
  return state.gnucashExport;
}

let state = loadState();
let pendingInvoiceEntryIds = [];
let annualYear = new Date().getFullYear(); // valt år i årssammanställningen

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const base = defaultState();
    const merged = Object.assign(base, parsed);
    merged.company = Object.assign(base.company, parsed.company || {});
    if (!['HB', 'EF', 'AB'].includes(merged.company.form)) merged.company.form = 'HB';
    if (!merged.company.industry) merged.company.industry = 'transport';
    if (typeof merged.company.hasEmployees !== 'boolean') merged.company.hasEmployees = true;
    if (!Array.isArray(merged.employees)) merged.employees = [];
    return merged;
  } catch {
    return defaultState();
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function getActiveBasAccounts() {
  return getDynamicBasAccounts({
    form: state.company.form || 'HB',
    industry: state.company.industry || 'transport',
    hasEmployees: state.company.hasEmployees !== false
  });
}

function getBasProfileLabel() {
  const form = state.company.form || 'HB';
  const formLabel = COMPANY_FORM_LABELS[form] || 'Handelsbolag';
  const indLabel = getIndustryLabel(state.company.industry || 'transport');
  const empLabel = (state.company.hasEmployees !== false || form === 'AB') ? 'inkl. personal/lön' : 'utan anställda';
  return `${formLabel} (${form}) · ${indLabel} · ${empLabel}`;
}

/** Filnamnsvänligt företagsnamn (t.ex. "Exempel Transport HB" -> "exempel-transport-hb"). */
function companyFileSlug() {
  const s = String(state.company.name || '')
    .toLowerCase()
    .replace(/[åä]/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'foretag';
}

/**
 * Rensar hela ekonomisystemet: tar bort all sparad data i webbläsaren (alla
 * tidsrapport_ekonomi-nycklar), nollställer tillståndet och bygger om vyerna.
 */
function resetEconomyData({ skipConfirm = false } = {}) {
  if (!skipConfirm) {
    const ok = confirm(
      'Rensa allt och börja om?\n\n' +
      'Alla fakturor, verifikationer, anställda, pass, kunder och företagsuppgifter raderas permanent från webbläsaren.\n\n' +
      'Tips: ladda ner en backup först om du vill kunna återställa. Vill du fortsätta?'
    );
    if (!ok) return;
  }

  // Rensa alla nycklar som hör till ekonomisystemet (inkl. eventuella gamla varianter)
  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k === STORAGE_KEY || k.startsWith('tidsrapport_ekonomi'))) keysToRemove.push(k);
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch { /* ignorera om lagringen inte är tillgänglig */ }

  pendingInvoiceEntryIds = [];
  annualYear = new Date().getFullYear();
  state = defaultState();
  saveState();
  resetEmployeesUI();
  resetCustomersUI();
  resetCompanyFolderUI();
  // Stäng eventuella öppna dialoger
  document.querySelectorAll('dialog[open]').forEach(d => { try { d.close(); } catch {} });
  renderAll();
  switchView('dashboard');
  toast('Allt är rensat – ekonomisystemet är nollställt.');
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function fmtKr(n) {
  return `${Math.round(Number(n) || 0).toLocaleString('sv-SE')} kr`;
}

function fmtDec(n) {
  return (Number(n) || 0).toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function addDaysISO(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + (Number(days) || 30));
  return d.toISOString().slice(0, 10);
}

function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 3200);
}

function downloadTextFile(content, filename, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ==================== NAVIGATION ==================== */
function switchView(viewId) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${viewId}`));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === viewId));
  renderAll();
}

/* ==================== RENDERING ==================== */
function renderAll() {
  renderSidebar();
  renderDashboard();
  renderEmployeesView();
  renderImportView();
  renderCustomersView();
  renderInvoicesView();
  renderBookkeepingView();
  renderVatView();
  renderAnnualView();
  renderHBView();
  renderSettingsView();
  renderCompanyFolderUI();
  renderGnucashExportStatus();
  renderPayrollEmployeePicker();
  renderHourlyPayrollList();
}

function companyEmployeeFolderNames() {
  return (Array.isArray(state.employees) ? state.employees : []).map(e => e.folderName?.split('/').pop() || e.name);
}

function renderCompanyFolderUI() {
  const status = getCompanyFolderStatus();
  const sideStatus = document.getElementById('sidebar-company-folder-status');
  const sideBtn = document.getElementById('btn-sidebar-link-company-folder');
  if (sideStatus) {
    if (status.connected) sideStatus.textContent = `📁 Företagsmapp: ${status.name}`;
    else if (status.pending) sideStatus.textContent = `📁 Sparad mapp: ${status.name} (ej aktiverad)`;
    else sideStatus.textContent = '📁 Ingen företagsmapp kopplad';
  }
  if (sideBtn) {
    if (status.connected) sideBtn.textContent = '📁 Hantera företagsmapp';
    else if (status.pending) sideBtn.textContent = '📁 Återaktivera mapp';
    else sideBtn.textContent = '📁 Koppla företagsmapp';
  }

  const banner = document.getElementById('company-folder-status');
  if (banner) {
    if (status.connected) {
      banner.innerHTML = `✅ <strong>Aktiv företagsmapp:</strong> <code>${esc(status.name)}</code><br><span style="font-size:12px;">Undermappar: ${COMPANY_SUBFOLDERS.map(s => `<code>${esc(s)}/</code>`).join(' ')}</span>`;
    } else if (status.pending) {
      banner.innerHTML = `⏳ <strong>Sparad företagsmapp:</strong> <code>${esc(status.name)}</code> — klicka på <strong>Koppla / byt företagsmapp</strong> eller sidomenyns knapp för att återaktivera åtkomst.`;
    } else if (!status.supported) {
      banner.innerHTML = `ℹ️ Den här webbläsaren kan inte koppla eller skapa mappar direkt för skrivning. Använd Chrome, Chromium, Edge eller Brave på datorn.`;
    } else {
      banner.innerHTML = `⚪ <strong>Ingen företagsmapp kopplad ännu.</strong> Välj en befintlig mapp eller skapa en ny företagsmapp inuti t.ex. din Google Drive-mapp.`;
    }
  }

  const showWhenConnected = status.connected ? 'inline-flex' : 'none';
  const ensureBtn = document.getElementById('btn-company-folder-ensure');
  if (ensureBtn) ensureBtn.style.display = showWhenConnected;
  const backupBtn = document.getElementById('btn-company-folder-backup');
  if (backupBtn) backupBtn.style.display = showWhenConnected;
  const discBtn = document.getElementById('btn-company-folder-disconnect');
  if (discBtn) discBtn.style.display = (status.connected || status.pending) ? 'inline-flex' : 'none';

  const newNameEl = document.getElementById('company-folder-new-name');
  if (newNameEl && !newNameEl.value && state.company?.name) {
    newNameEl.placeholder = `T.ex. ${state.company.name}`;
  }
}

function renderSidebar() {
  const form = state.company.form || 'HB';
  const hasEmp = state.company.hasEmployees !== false;
  const formLabel = COMPANY_FORM_LABELS[form] || 'Handelsbolag';
  document.title = `Tidsrapport Ekonomi — ${formLabel}`;
  const sampleBtn = document.getElementById('btn-load-sample');
  if (sampleBtn) sampleBtn.textContent = `✨ Ladda ${form}-exempeldata`;
  const compEl = document.getElementById('sidebar-company-name');
  if (compEl) compEl.textContent = state.company.name ? `${state.company.name} (${form})` : `${formLabel} · BAS & GnuCash`;
  const formSel = document.getElementById('sidebar-form-select');
  if (formSel && formSel.value !== form) formSel.value = form;
  const indSel = document.getElementById('sidebar-industry-select');
  const ind = state.company.industry || 'transport';
  if (indSel && indSel.value !== ind) indSel.value = ind;
  const hasEmpCb = document.getElementById('sidebar-has-employees');
  if (hasEmpCb) hasEmpCb.checked = hasEmp;

  const navEmp = document.getElementById('nav-employees');
  if (navEmp) navEmp.style.display = hasEmp ? '' : 'none';
  if (!hasEmp && document.getElementById('view-employees')?.classList.contains('active')) {
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-dashboard'));
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === 'dashboard'));
  }

  const navTax = document.getElementById('nav-company-tax');
  if (navTax) {
    if (form === 'AB') {
      navTax.textContent = hasEmp ? '🏢 Bolagsskatt & Lön (AB)' : '🏢 Bolagsskatt & Ägarlön (AB)';
    } else if (form === 'EF') {
      navTax.textContent = hasEmp ? '👤 Egen firma, Uttag & Lön' : '👤 Egen firma & Eget uttag';
    } else {
      navTax.textContent = hasEmp ? '🤝 Delägare, Uttag & Lön' : '🤝 Delägare & Eget uttag (HB)';
    }
  }
  const statsEl = document.getElementById('sidebar-stats');
  if (statsEl) {
    const custCount = Array.isArray(state.customers) ? state.customers.length : 0;
    const custWord = custCount === 1 ? 'kund' : 'kunder';
    statsEl.textContent = hasEmp
      ? `${state.employees.length} anställda · ${custCount} ${custWord} · ${state.invoices.length} fakturor · ${state.vouchers.length} ver.`
      : `${custCount} ${custWord} · ${state.invoices.length} fakturor · ${state.vouchers.length} verifikationer`;
  }
}

function renderDashboard() {
  const ledger = summarizeLedger(state.vouchers);
  const vat = calculateVatReport(state.vouchers, 'all');
  const unpaidInvoices = state.invoices.filter(i => i.status !== 'paid');
  const unpaidSum = unpaidInvoices.reduce((s, i) => s + (Number(i.total) || 0), 0);
  const form = state.company.form || 'HB';
  const formLabel = COMPANY_FORM_LABELS[form] || 'Handelsbolag';
  const profitSub = form === 'EF'
    ? 'Tillhör innehavaren – beskattas hos dig'
    : (form === 'AB' ? 'Beskattas med 20,6% bolagsskatt (8910/2512)' : 'Fördelas på HB-delägarna');
  const dashSub = document.getElementById('dashboard-subtitle');
  if (dashSub) dashSub.textContent = `Samlad bild för ${COMPANY_FORM_POSSESSIVE[form]} (${formLabel}) — fakturering, kostnader, moms och kassaflöde.`;

  document.getElementById('dashboard-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Omsättning (netto)</div>
      <div class="kpi-value">${fmtKr(ledger.income)}</div>
      <div class="kpi-sub">Bokförda intäkter (3xxx)</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Kostnader (netto)</div>
      <div class="kpi-value">${fmtKr(ledger.expenses)}</div>
      <div class="kpi-sub">Bokförda kostnader (4xxx–7xxx)</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Resultat före uttag</div>
      <div class="kpi-value ${ledger.profit >= 0 ? 'positive' : 'negative'}">${fmtKr(ledger.profit)}</div>
      <div class="kpi-sub">${profitSub}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Obetalda fakturor</div>
      <div class="kpi-value">${fmtKr(unpaidSum)}</div>
      <div class="kpi-sub">${unpaidInvoices.length} st kundfordringar</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Moms (${vat.netVat >= 0 ? 'att betala' : 'att få tillbaka'})</div>
      <div class="kpi-value">${fmtKr(Math.abs(vat.netVat))}</div>
      <div class="kpi-sub">Utg. ${fmtKr(vat.totalOutVat)} − Ing. ${fmtKr(vat.inVat)}</div>
    </div>
  `;

  // Månadsgraf (SVG)
  const months = Object.keys(ledger.byMonth).sort();
  const chartEl = document.getElementById('dashboard-chart');
  const yearLabel = document.getElementById('chart-year-label');
  if (months.length === 0) {
    yearLabel.textContent = '';
    chartEl.innerHTML = `<div class="empty-state">Inga bokförda månader ännu. Importera från Tidsrapport eller klicka på <strong>Ladda ${form}-exempeldata</strong> i sidomenyn.</div>`;
  } else {
    yearLabel.textContent = `${months[0]} – ${months[months.length - 1]}`;
    const maxVal = Math.max(1000, ...months.map(m => Math.max(ledger.byMonth[m].income, ledger.byMonth[m].expenses)));
    const barW = 24;
    const groupW = 72;
    const width = Math.max(320, months.length * groupW + 20);
    const height = 190;
    const plotH = 140;

    const bars = months.map((m, idx) => {
      const inc = Math.max(0, ledger.byMonth[m].income);
      const exp = Math.max(0, ledger.byMonth[m].expenses);
      const hInc = Math.round((inc / maxVal) * plotH);
      const hExp = Math.round((exp / maxVal) * plotH);
      const x = 16 + idx * groupW;
      return `
        <rect x="${x}" y="${155 - hInc}" width="${barW}" height="${hInc}" rx="4" fill="#1d4ed8">
          <title>${m} Intäkter: ${fmtKr(inc)}</title>
        </rect>
        <rect x="${x + barW + 4}" y="${155 - hExp}" width="${barW}" height="${hExp}" rx="4" fill="#f97316">
          <title>${m} Kostnader: ${fmtKr(exp)}</title>
        </rect>
        <text x="${x + barW}" y="175" text-anchor="middle" font-size="11" fill="#64748b">${m.slice(5)}/${m.slice(2, 4)}</text>
      `;
    }).join('');

    chartEl.innerHTML = `
      <div style="overflow-x:auto;">
        <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Intäkter och kostnader per månad">
          <line x1="10" y1="155" x2="${width - 10}" y2="155" stroke="#e2e8f0" />
          ${bars}
        </svg>
      </div>
      <div style="display:flex; gap:14px; font-size:12px; color:var(--text-muted); margin-top:4px;">
        <span><span style="display:inline-block;width:10px;height:10px;background:#1d4ed8;border-radius:2px;margin-right:4px;"></span>Intäkter</span>
        <span><span style="display:inline-block;width:10px;height:10px;background:#f97316;border-radius:2px;margin-right:4px;"></span>Kostnader</span>
      </div>
    `;
  }

  // Att åtgärda
  const uninvoicedEntries = state.importedEntries.filter(e => !e.invoiced);
  const unbookedExpenses = state.importedExpenses.filter(e => !e.booked);
  const todos = [];
  if (uninvoicedEntries.length > 0) {
    const sum = uninvoicedEntries.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    todos.push(`<li><strong>${uninvoicedEntries.length} ofakturerade pass</strong> (${fmtKr(sum)}) väntar under Tidsrapport-import.</li>`);
  }
  if (unbookedExpenses.length > 0) {
    const sum = unbookedExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    todos.push(`<li><strong>${unbookedExpenses.length} obokförda utlägg</strong> (${fmtKr(sum)}) kan bokföras med ett klick.</li>`);
  }
  if (unpaidInvoices.length > 0) {
    todos.push(`<li><strong>${unpaidInvoices.length} obetalda kundfakturor</strong> (${fmtKr(unpaidSum)}) att bevaka.</li>`);
  }
  if (!state.company.name) {
    todos.push(`<li>Fyll i uppgifterna för ${COMPANY_FORM_POSSESSIVE[form]} (${formLabel.toLowerCase()}: org.nr, Bankgiro, ${COMPANY_FORM_OWNER_WORD[form]}) under <strong>Inställningar</strong>.</li>`);
  }

  document.getElementById('dashboard-todos').innerHTML = todos.length > 0
    ? `<ul style="margin:0; padding-left:18px; display:flex; flex-direction:column; gap:8px;">${todos.join('')}</ul>`
    : `<div class="notice notice-ok" style="margin:0;">Allt är uppdaterat! Inga väntande pass, utlägg eller obetalda fakturor.</div>`;
}

function renderImportView() {
  const filterSel = document.getElementById('import-customer-filter');
  const prevVal = filterSel.value || 'all';
  const names = Array.from(new Set(state.importedEntries.map(e => e.customerName).filter(Boolean))).sort();
  filterSel.innerHTML = `<option value="all">Alla kunder (${state.importedEntries.length})</option>` +
    names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  if (names.includes(prevVal)) filterSel.value = prevVal;

  const filteredEntries = state.importedEntries.filter(e => filterSel.value === 'all' || e.customerName === filterSel.value);
  const eWrap = document.getElementById('imported-entries-wrap');
  if (filteredEntries.length === 0) {
    eWrap.innerHTML = `<div class="empty-state">Inga importerade pass ännu. Släpp en backupfil från Tidsrapport ovan.</div>`;
  } else {
    const companyOb = summarizeCompanyOb(filteredEntries);
    const obBadges = (row) => (row.segments || [])
      .filter(s => s.category !== 'normal' && s.hours > 0)
      .map(s => `<span class="badge badge-sent" title="${fmtDec(s.hours)} h × ${fmtDec(s.rate)} kr/h">${esc(s.label)} ${fmtDec(s.hours)} h</span>`)
      .join(' ');
    const amountCell = (hours, amount, rate) => hours > 0
      ? `${fmtDec(hours)} h · ${fmtKr(amount)}<br><span style="font-size:11px; color:var(--text-muted);">${fmtDec(rate)} kr/h</span>`
      : '<span style="color:var(--text-muted);">—</span>';
    const cats = companyOb.categories || [];
    const catSummary = cats.filter(c => c.hours > 0)
      .map(c => `<span class="badge badge-sent">${esc(c.label)}: ${fmtDec(c.hours)} h · ${fmtKr(c.amount)}</span>`)
      .join(' ');
    eWrap.innerHTML = `
      ${catSummary ? `<div style="padding:8px 12px; display:flex; gap:6px; flex-wrap:wrap; border-bottom:1px solid var(--border); font-size:12px;"><strong style="align-self:center;">Företagets OB (kundernas egna priser från Tidsrapport):</strong> ${catSummary}</div>` : ''}
      <table>
        <thead>
          <tr>
            <th style="width:32px;"><input type="checkbox" id="imp-select-all"></th>
            <th>Datum</th><th>Kund</th><th>Projekt / Beskrivning</th>
            <th class="num">Timmar</th><th class="num">OB (h / kr)</th><th class="num">Övertid (h / kr)</th>
            <th class="num">Belopp (exkl. moms)</th><th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${filteredEntries.map((e, i) => {
            const ob = companyOb.rows[i] || { obHours: 0, obAmount: 0, obRate: 0, otHours: 0, otAmount: 0, otRate: 0, totalAmount: 0 };
            const badges = obBadges(ob);
            return `
            <tr>
              <td><input type="checkbox" class="imp-entry-cb" data-id="${esc(e.id)}" ${e.invoiced ? 'disabled' : 'checked'}></td>
              <td>${esc(e.date)}${e.startTime && e.endTime ? `<br><span style="font-size:11px; color:var(--text-muted);">${esc(e.startTime)}–${esc(e.endTime)}</span>` : ''}</td>
              <td><strong>${esc(e.customerName)}</strong></td>
              <td>${esc(e.project)}${e.desc ? ' — ' + esc(e.desc) : ''}${badges ? `<div style="margin-top:4px; display:flex; gap:4px; flex-wrap:wrap;">${badges}</div>` : ''}</td>
              <td class="num">${fmtDec(ob.hours)} h</td>
              <td class="num">${amountCell(ob.obHours, ob.obAmount, ob.obRate)}</td>
              <td class="num">${amountCell(ob.otHours, ob.otAmount, ob.otHours > 0 ? ob.otAmount / ob.otHours : 0)}</td>
              <td class="num">${fmtKr(ob.totalAmount)}</td>
              <td>${e.invoiced ? '<span class="badge badge-paid">Fakturerad</span>' : '<span class="badge badge-draft">Ofakturerad</span>'}</td>
            </tr>`;
          }).join('')}
          <tr style="background:var(--surface-muted); font-weight:700;">
            <td colspan="4">Summa företagets OB &amp; övertid (utdebiterat till kunder, exkl. moms)</td>
            <td class="num">${fmtDec(companyOb.totals.hours)} h</td>
            <td class="num">${companyOb.totals.obHours > 0 ? `${fmtDec(companyOb.totals.obHours)} h · ${fmtKr(companyOb.totals.obAmount)}` : '—'}</td>
            <td class="num">${companyOb.totals.otHours > 0 ? `${fmtDec(companyOb.totals.otHours)} h · ${fmtKr(companyOb.totals.otAmount)}` : '—'}</td>
            <td class="num">${fmtKr(companyOb.totals.totalAmount)}</td>
            <td></td>
          </tr>
        </tbody>
      </table>
    `;
    const allCb = document.getElementById('imp-select-all');
    if (allCb) {
      allCb.onchange = () => {
        document.querySelectorAll('.imp-entry-cb:not(:disabled)').forEach(cb => { cb.checked = allCb.checked; });
      };
    }
  }

  const xWrap = document.getElementById('imported-expenses-wrap');
  if (state.importedExpenses.length === 0) {
    xWrap.innerHTML = `<div class="empty-state">Inga importerade utlägg eller milersättningar ännu.</div>`;
  } else {
    xWrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Datum</th><th>Typ</th><th>Beskrivning</th><th>Konto</th>
            <th class="num">Belopp</th><th class="num">Ing. moms</th><th>Status</th><th>Åtgärd</th>
          </tr>
        </thead>
        <tbody>
          ${state.importedExpenses.map(x => `
            <tr>
              <td>${esc(x.date)}</td>
              <td>${x.kind === 'mileage' ? '🚗 Milersättning' : '🧾 Utlägg'}</td>
              <td>${esc(x.desc)}${x.customerName ? ` <span style="color:var(--text-muted);">(${esc(x.customerName)})</span>` : ''}</td>
              <td><code>${esc(x.account)}</code></td>
              <td class="num">${fmtKr(x.amount)}</td>
              <td class="num">${fmtKr(x.vatAmount)}</td>
              <td>${x.booked ? '<span class="badge badge-paid">Bokförd</span>' : '<span class="badge badge-draft">Ej bokförd</span>'}</td>
              <td>
                ${x.booked ? '—' : `<button class="btn btn-success btn-sm" data-book-exp="${esc(x.id)}">Bokför</button>`}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }
}

function renderInvoicesView() {
  const wrap = document.getElementById('invoices-table-wrap');
  if (state.invoices.length === 0) {
    wrap.innerHTML = `<div class="empty-state">Inga fakturor skapade ännu. Klicka på <strong>+ Skapa faktura</strong> eller skapa direkt från Tidsrapport-importen.</div>`;
    return;
  }

  const today = todayISO();
  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Fakturanr</th><th>OCR</th><th>Kund</th><th>Datum</th><th>Förfaller</th>
          <th class="num">Netto</th><th class="num">Moms</th><th class="num">Totalt</th><th>Status</th><th>Åtgärder</th>
        </tr>
      </thead>
      <tbody>
        ${state.invoices.map(inv => {
          const isOverdue = inv.status !== 'paid' && inv.dueDate && inv.dueDate < today;
          const badge = inv.status === 'paid'
            ? '<span class="badge badge-paid">Betald</span>'
            : (isOverdue ? '<span class="badge badge-overdue">Förfallen</span>' : '<span class="badge badge-sent">Skickad</span>');
          return `
            <tr>
              <td><strong>#${inv.number}</strong></td>
              <td><code>${esc(inv.ocr)}</code></td>
              <td>${esc(inv.customerName)}</td>
              <td>${esc(inv.date)}</td>
              <td>${esc(inv.dueDate)}</td>
              <td class="num">${fmtKr(inv.subtotal)}</td>
              <td class="num">${fmtKr(inv.vatAmount)}</td>
              <td class="num"><strong>${fmtKr(inv.total)}</strong></td>
              <td>${badge}</td>
              <td style="white-space:nowrap;">
                <button class="btn btn-secondary btn-sm" data-print-inv="${esc(inv.id)}">🖨️ PDF</button>
                ${inv.status !== 'paid' ? `<button class="btn btn-success btn-sm" data-pay-inv="${esc(inv.id)}">✓ Betald</button>` : ''}
              </td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
}

function renderBookkeepingView() {
  const activeAccounts = getActiveBasAccounts();
  const form = state.company.form || 'HB';
  const formLabel = COMPANY_FORM_LABELS[form] || 'Handelsbolag';
  const bkSub = document.getElementById('bookkeeping-subtitle');
  if (bkSub) bkSub.textContent = `Dubbel bokföring med svensk BAS-kontoplan för ${COMPANY_FORM_POSSESSIVE[form]} (${formLabel}). Exportera direkt till GnuCash eller SIE4.`;
  const profEl = document.getElementById('bas-profile-summary');
  if (profEl) {
    profEl.textContent = `Aktiv profil: ${getBasProfileLabel()} — ${activeAccounts.length} BAS-konton klara för import.`;
  }
  const basPreview = document.getElementById('bas-preview-wrap');
  if (basPreview) {
    const typeLabel = { asset: 'Tillgång', liability: 'Skuld', equity: 'Eget kapital', income: 'Intäkt', expense: 'Kostnad' };
    basPreview.innerHTML = `
      <table>
        <thead><tr><th>BAS</th><th>Kontonamn</th><th>Typ</th><th>GnuCash-sökväg</th></tr></thead>
        <tbody>
          ${activeAccounts.map(a => `
            <tr>
              <td><code><strong>${esc(a.code)}</strong></code></td>
              <td>${esc(a.name)}</td>
              <td><span class="badge badge-draft">${esc(typeLabel[a.type] || a.type)}</span></td>
              <td style="font-size:12px; color:var(--text-muted);">${esc(a.gnucash)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  const wrap = document.getElementById('vouchers-table-wrap');
  const sumEl = document.getElementById('voucher-balance-summary');
  if (state.vouchers.length === 0) {
    sumEl.textContent = '';
    wrap.innerHTML = `<div class="empty-state">Inga verifikationer ännu. Verifikationer skapas automatiskt när du fakturerar, tar betalt, bokför utlägg eller gör egna uttag.</div>`;
    return;
  }

  const totalDebit = state.vouchers.reduce((s, v) => s + v.lines.reduce((ls, l) => ls + (Number(l.debit) || 0), 0), 0);
  const totalCredit = state.vouchers.reduce((s, v) => s + v.lines.reduce((ls, l) => ls + (Number(l.credit) || 0), 0), 0);
  sumEl.textContent = `${state.vouchers.length} verifikationer · Debet ${fmtDec(totalDebit)} kr · Kredit ${fmtDec(totalCredit)} kr`;

  const sorted = [...state.vouchers].sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.number - a.number);
  wrap.innerHTML = `
    <table>
      <thead>
        <tr><th>Ver.nr</th><th>Datum</th><th>Beskrivning</th><th>Kontering (BAS)</th><th class="num">Omslutning</th></tr>
      </thead>
      <tbody>
        ${sorted.map(v => {
          const sum = v.lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
          const linesHtml = v.lines.map(l => {
            const acc = getAccount(l.account);
            const side = l.debit > 0 ? `D ${fmtDec(l.debit)}` : `K ${fmtDec(l.credit)}`;
            return `<div style="font-size:12px;"><code>${esc(l.account)}</code> ${esc(acc.name)} — <strong>${side}</strong></div>`;
          }).join('');
          return `
            <tr>
              <td><strong>${esc(v.series || 'A')}${v.number}</strong></td>
              <td>${esc(v.date)}</td>
              <td>${esc(v.description)}</td>
              <td>${linesHtml}</td>
              <td class="num">${fmtKr(sum)}</td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
}

function renderVatView() {
  const period = document.getElementById('vat-period-select').value || 'all';
  const r = calculateVatReport(state.vouchers, period);
  const wrap = document.getElementById('vat-report-wrap');

  wrap.innerHTML = `
    <div class="notice ${r.netVat >= 0 ? 'notice-warn' : 'notice-ok'}">
      <strong>Ruta 49 — Moms att ${r.netVat >= 0 ? 'betala' : 'få tillbaka'}:</strong>
      <span style="font-size:18px; font-weight:700; margin-left:6px;">${fmtKr(Math.abs(r.netVat))}</span>
    </div>
    <table>
      <thead><tr><th>Skatteverkets ruta</th><th>Beskrivning</th><th class="num">Belopp</th></tr></thead>
      <tbody>
        <tr><td><strong>05</strong></td><td>Momspliktig försäljning (25%)</td><td class="num">${fmtKr(r.sales25)}</td></tr>
        <tr><td><strong>05 (12%/6%)</strong></td><td>Momspliktig försäljning 12% / 6%</td><td class="num">${fmtKr(r.sales12 + r.sales6)}</td></tr>
        <tr><td><strong>10</strong></td><td>Utgående moms 25% (konto 2611)</td><td class="num">${fmtKr(r.outVat25)}</td></tr>
        <tr><td><strong>11</strong></td><td>Utgående moms 12% (konto 2621)</td><td class="num">${fmtKr(r.outVat12)}</td></tr>
        <tr><td><strong>12</strong></td><td>Utgående moms 6% (konto 2631)</td><td class="num">${fmtKr(r.outVat6)}</td></tr>
        <tr><td><strong>48</strong></td><td>Ingående moms att dra av (konto 2641)</td><td class="num">${fmtKr(r.inVat)}</td></tr>
        <tr style="background:var(--surface-muted); font-weight:700;">
          <td><strong>49</strong></td>
          <td>Moms att ${r.netVat >= 0 ? 'betala till Skatteverket' : 'få tillbaka från Skatteverket'}</td>
          <td class="num">${fmtKr(r.netVat)}</td>
        </tr>
      </tbody>
    </table>
  `;
}

/* ==================== ÅRSSAMMANSTÄLLNING ==================== */
function getAnnualYears() {
  const years = new Set([new Date().getFullYear(), annualYear]);
  (state.vouchers || []).forEach(v => {
    const y = String(v.date || '').slice(0, 4);
    if (/^\d{4}$/.test(y)) years.add(Number(y));
  });
  return Array.from(years).sort((a, b) => b - a);
}

/**
 * Bygger allt som behövs för årssammanställningen för ett räkenskapsår:
 * resultaträkning per konto, balansräkning (saldon t.o.m. 31 dec), moms per kvartal,
 * månadssammanställning samt skatt/ägare enligt vald företagsform.
 */
function getAnnualSummaryData(year) {
  const data = buildAnnualSummary({
    vouchers: state.vouchers,
    company: state.company,
    year,
    importedEntries: state.importedEntries || []
  });
  return {
    ...data,
    formLabel: COMPANY_FORM_LABELS[data.form] || 'Handelsbolag'
  };
}

function annualMonthSeries(d) {
  const rows = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${d.year}-${String(m).padStart(2, '0')}`;
    const mm = d.months[key] || { income: 0, expenses: 0 };
    rows.push({
      month: MONTH_NAMES_SV[m - 1],
      income: round2(mm.income),
      expenses: round2(mm.expenses),
      result: round2(mm.income - mm.expenses)
    });
  }
  return rows;
}

/** Visar semesterersättning per anställd i årssammanställningen: utbetald (timanställd) och/eller sparad (tillsvidare). */
function vacationCell(e) {
  const paid = Number(e.vacationPaid) || 0;
  const accrued = Number(e.vacationAccrued) || 0;
  const parts = [];
  if (paid > 0) parts.push(`${fmtKr(paid)} utbetald`);
  if (accrued > 0) parts.push(`${fmtKr(accrued)} sparad`);
  return parts.length ? parts.join('<br>') : '—';
}

function annualPayrollSectionHtml(d) {
  const p = d.payroll || { employees: [], totals: {}, unitemized: { count: 0, gross: 0 } };
  const t = p.totals || {};
  if (!p.employees.length && !(p.unitemized && p.unitemized.count > 0)) {
    return `<div class="empty-state">Inga lönebesked med OB- och övertidsspecifikation bokförda för ${d.year}. Ange timlön och bokför lön under Bolag, Skatt &amp; Lön så specificeras OB (enkelt/kvalificerat) och övertid här.</div>`;
  }
  const rows = p.employees.map(e => `
    <tr>
      <td><strong>${esc(e.name)}</strong>${e.months.length ? `<br><span style="font-size:11px; color:var(--text-muted);">${e.months.map(esc).join(', ')}</span>` : ''}</td>
      <td class="num">${fmtDec(e.totalHours)} h</td>
      <td class="num">${fmtDec(e.simpleObHours)} h / ${fmtKr(e.obSimplePay)}</td>
      <td class="num">${fmtDec(e.qualifiedObHours)} h / ${fmtKr(e.obQualifiedPay)}</td>
      <td class="num">${fmtDec(e.overtimeHours)} h / ${fmtKr(e.overtimePay)}</td>
      <td class="num">${fmtKr(e.basePay)}</td>
      <td class="num">${vacationCell(e)}</td>
      <td class="num">${fmtKr(e.gross)}</td>
      <td class="num">${fmtKr(e.employerFee)}</td>
      <td class="num"><strong>${fmtKr(e.totalEmployerCost)}</strong></td>
    </tr>`).join('');
  const totalRow = p.employees.length ? `
    <tr style="background:var(--surface-muted); font-weight:700;">
      <td>Summa</td>
      <td class="num">${fmtDec(t.totalHours || 0)} h</td>
      <td class="num">${fmtDec(t.simpleObHours || 0)} h / ${fmtKr(t.obSimplePay || 0)}</td>
      <td class="num">${fmtDec(t.qualifiedObHours || 0)} h / ${fmtKr(t.obQualifiedPay || 0)}</td>
      <td class="num">${fmtDec(t.overtimeHours || 0)} h / ${fmtKr(t.overtimePay || 0)}</td>
      <td class="num">${fmtKr(t.basePay || 0)}</td>
      <td class="num">${vacationCell(t)}</td>
      <td class="num">${fmtKr(t.gross || 0)}</td>
      <td class="num">${fmtKr(t.employerFee || 0)}</td>
      <td class="num">${fmtKr(t.totalEmployerCost || 0)}</td>
    </tr>` : '';
  const unit = p.unitemized && p.unitemized.count > 0
    ? `<p style="font-size:12px; color:var(--text-muted); margin:8px 0 0;">+ ${p.unitemized.count} bokfört lönebesked utan OB-specifikation: bruttolön ${fmtKr(p.unitemized.gross)} (ingår i konto 7010 ovan).</p>` : '';
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Anställd</th><th class="num">Timmar</th>
            <th class="num">OB enkelt (h / kr)</th><th class="num">OB kvalificerat (h / kr)</th>
            <th class="num">Övertid (h / kr)</th><th class="num">Grundlön</th>
            <th class="num">Semesterersättning</th><th class="num">Bruttolön</th><th class="num">Arbetsgivaravgift</th><th class="num">Total kostnad</th>
          </tr>
        </thead>
        <tbody>${rows}${totalRow}</tbody>
      </table>
    </div>
    <p style="font-size:12px; color:var(--text-muted); margin:8px 0 0;">
      OB och övertid enligt Transportavtalet (åkeri): OB-tillägg enkelt/kvalificerat specificerat per timme och krona, övertid utöver 40 h/vecka med 50 % tillägg.
      Lönebeskeden bokförs med separata 7010-rader för grundlön, OB och övertid.
      <strong>Semesterersättning</strong> (${fmtDec(SEMESTERLAGEN.percent)} % av intjänad lön): ”utbetalad” ingår i bruttolönen och bokförs på 7082 (timanställda), ”sparad” ligger som semesterlöneskuld på 2920/2941 och bokförs på 7090/7519 (tillsvidareanställda).
    </p>
    ${unit}`;
}

function annualCompanyObSectionHtml(d) {
  const co = d.companyOb || { rows: [], totals: {}, byCustomer: [], categories: [] };
  const t = co.totals || {};
  if (!t.entries) {
    return `<div class="empty-state">Inga importerade eller fakturerade pass för ${d.year}. Importera en Tidsrapport-backup eller använd exempelpassen under Import så specificeras företagets OB här.</div>`;
  }
  const cats = (co.categories || []).filter(c => c.hours > 0 || c.amount > 0);
  const catTable = cats.length > 0 ? `
    <div class="table-wrap" style="margin-bottom:14px;">
      <table>
        <thead><tr><th>OB- / övertidstyp (kundernas egna priser från Tidsrapport)</th><th class="num">Timmar</th><th class="num">Belopp exkl. moms</th></tr></thead>
        <tbody>
          ${cats.map(c => `<tr><td>${esc(c.label)}</td><td class="num">${fmtDec(c.hours)} h</td><td class="num">${fmtKr(c.amount)}</td></tr>`).join('')}
          <tr style="font-weight:700;"><td>Summa OB (Morgon-OB + Vardags-OB + Helg-OB)</td><td class="num">${fmtDec(t.obHours)} h</td><td class="num">${fmtKr(t.obAmount)}</td></tr>
          <tr style="font-weight:700;"><td>Summa övertid (Övertid + Kval. övertid)</td><td class="num">${fmtDec(t.otHours)} h</td><td class="num">${fmtKr(t.otAmount)}</td></tr>
        </tbody>
      </table>
    </div>` : '';
  const rows = co.byCustomer.map(c => `
    <tr>
      <td>${esc(c.name)}</td>
      <td class="num">${c.entries}</td>
      <td class="num">${fmtDec(c.hours)} h</td>
      <td class="num">${c.obHours > 0 ? `${fmtDec(c.obHours)} h` : '—'}</td>
      <td class="num">${fmtKr(c.obAmount)}</td>
      <td class="num">${c.otHours > 0 ? `${fmtDec(c.otHours)} h · ${fmtKr(c.otAmount)}` : '—'}</td>
      <td class="num">${fmtKr(c.totalAmount)}</td>
    </tr>`).join('');
  return `
    ${catTable}
    <div class="table-wrap">
      <table>
        <thead><tr><th>Kund</th><th class="num">Pass</th><th class="num">Timmar</th><th class="num">OB-timmar</th><th class="num">OB-belopp</th><th class="num">Övertid</th><th class="num">Totalt exkl. moms</th></tr></thead>
        <tbody>
          ${rows}
          <tr style="background:var(--surface-muted); font-weight:700;">
            <td>Summa företagets OB</td>
            <td class="num">${t.entries}</td>
            <td class="num">${fmtDec(t.hours)} h</td>
            <td class="num">${fmtDec(t.obHours)} h</td>
            <td class="num">${fmtKr(t.obAmount)}</td>
            <td class="num">${t.otHours > 0 ? `${fmtDec(t.otHours)} h · ${fmtKr(t.otAmount)}` : '—'}</td>
            <td class="num">${fmtKr(t.totalAmount)}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p style="font-size:12px; color:var(--text-muted); margin:8px 0 0;">Företagets egen OB (utdebiterad OB till kunder) beräknas med kundernas egna OB- och övertidspriser från Tidsrapport – per typ (Morgon-OB, Vardags-OB, Helg-OB, Övertid, Kval. övertid) och per kund. Vid fakturering blir varje typ en egen fakturarad.</p>`;
}

function annualTaxSectionHtml(d) {
  if (d.form === 'AB') {
    return `
      <table>
        <thead><tr><th>Post</th><th class="num">Belopp</th></tr></thead>
        <tbody>
          <tr><td>Resultat före skatt (intäkter − kostnader)</td><td class="num"><strong>${fmtKr(d.tax.profit)}</strong></td></tr>
          <tr><td>Beräknad bolagsskatt (${d.tax.corpTaxRate}%, konto 8910 / 2512)</td><td class="num">−${fmtKr(d.tax.corpTax)}</td></tr>
          <tr style="background:var(--surface-muted); font-weight:700;"><td>Resultat efter bolagsskatt (utdelning / balanseras på 2091)</td><td class="num">${fmtKr(d.tax.netProfit)}</td></tr>
        </tbody>
      </table>
      <p style="font-size:12px; color:var(--text-muted); margin:10px 0 0;">I ett aktiebolag bokförs ägarens lön som vanlig lön (7010 + arbetsgivaravgifter 31,42%) och uttag är inte tillåtna.</p>
    `;
  }
  const ownerWord = d.form === 'EF' ? 'Innehavare' : 'Delägare';
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>${ownerWord}</th><th class="num">Andel</th><th class="num">Resultatandel</th><th class="num">Schablonavdrag</th>
            <th class="num">Egenavgifter</th><th class="num">Uppsk. skatt</th><th class="num">Netto efter skatt</th>
            <th class="num">Uttag</th><th class="num">F-skatt</th><th class="num">Insättn.</th>
          </tr>
        </thead>
        <tbody>
          ${d.tax.partners.map(p => `
            <tr>
              <td><strong>${esc(p.name)}</strong></td>
              <td class="num">${p.share}%</td>
              <td class="num">${fmtKr(p.profitShare)}</td>
              <td class="num">${fmtKr(p.schablon)}</td>
              <td class="num">${fmtKr(p.egenavgifter)}</td>
              <td class="num">${fmtKr(p.estIncomeTax)}</td>
              <td class="num"><strong>${fmtKr(p.netAfterTax)}</strong></td>
              <td class="num">${fmtKr(p.withdrawals)}</td>
              <td class="num">${fmtKr(p.taxWithdrawals)}</td>
              <td class="num">${fmtKr(p.deposits)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
    <p style="font-size:12px; color:var(--text-muted); margin:10px 0 0;">
      Beräknat på årets resultat <strong>${fmtKr(d.ledger.profit)}</strong> med 25% schablonavdrag, 28,97% egenavgifter och 32% kommunalskatt.
      Egna uttag (2013/2023), F-skatt (2012/2022) och insättningar (2018/2028) påverkar inte resultatet. Kontrollera alltid mot Skatteverket.
    </p>
  `;
}

function renderAnnualView() {
  const select = document.getElementById('annual-year-select');
  const wrap = document.getElementById('annual-report-wrap');
  if (!select || !wrap) return;

  const years = getAnnualYears();
  if (!years.includes(annualYear)) annualYear = years[0];
  select.innerHTML = years.map(y => `<option value="${y}"${y === annualYear ? ' selected' : ''}>${y}</option>`).join('');
  select.value = String(annualYear);

  const subEl = document.getElementById('annual-subtitle');
  if (subEl) {
    subEl.textContent = `Resultaträkning, balansräkning, moms och skatt för ${COMPANY_FORM_POSSESSIVE[state.company.form || 'HB']} — färdig att skriva ut eller spara som PDF.`;
  }

  const d = getAnnualSummaryData(annualYear);

  if (d.yearVouchers.length === 0) {
    wrap.innerHTML = `
      <div class="card">
        <div class="empty-state">
          Inga verifikationer bokförda för <strong>${d.year}</strong>.<br>
          Byt år i listan ovan eller bokför fakturor, utlägg och uttag under <strong>Bokföring</strong>, så fylls årssammanställningen i automatiskt.
        </div>
      </div>
    `;
    return;
  }

  const months = annualMonthSeries(d);
  const incomeRows = d.incomeAccounts.length > 0
    ? d.incomeAccounts.map(a => `<tr><td><code>${esc(a.code)}</code> ${esc(a.name)}</td><td class="num">${fmtKr(a.amount)}</td></tr>`).join('')
    : '<tr><td colspan="2" style="color:var(--text-muted);">Inga intäkter bokförda</td></tr>';
  const expenseRows = d.expenseAccounts.length > 0
    ? d.expenseAccounts.map(a => `<tr><td><code>${esc(a.code)}</code> ${esc(a.name)}</td><td class="num">${fmtKr(a.amount)}</td></tr>`).join('')
    : '<tr><td colspan="2" style="color:var(--text-muted);">Inga kostnader bokförda</td></tr>';
  const assetRows = d.assets.length > 0
    ? d.assets.map(a => `<tr><td><code>${esc(a.code)}</code> ${esc(a.name)}</td><td class="num">${fmtKr(a.balance)}</td></tr>`).join('')
    : '<tr><td colspan="2" style="color:var(--text-muted);">Inga tillgångar</td></tr>';
  const liabRows = d.liabilities.length > 0
    ? d.liabilities.map(a => `<tr><td><code>${esc(a.code)}</code> ${esc(a.name)}</td><td class="num">${fmtKr(-a.balance)}</td></tr>`).join('')
    : '<tr><td colspan="2" style="color:var(--text-muted);">Inga skulder eller eget kapital</td></tr>';

  wrap.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Intäkter ${d.year}</div>
        <div class="kpi-value">${fmtKr(d.ledger.income)}</div>
        <div class="kpi-sub">Kontoklass 3</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Kostnader ${d.year}</div>
        <div class="kpi-value">${fmtKr(d.ledger.expenses)}</div>
        <div class="kpi-sub">Kontoklass 4–7</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Årets resultat</div>
        <div class="kpi-value ${d.ledger.profit >= 0 ? 'positive' : 'negative'}">${fmtKr(d.ledger.profit)}</div>
        <div class="kpi-sub">Intäkter − kostnader</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Moms (${d.vat.netVat >= 0 ? 'att betala' : 'att få tillbaka'})</div>
        <div class="kpi-value">${fmtKr(Math.abs(d.vat.netVat))}</div>
        <div class="kpi-sub">Ruta 49 · helår</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h2 class="card-title">📈 Resultaträkning ${d.year}</h2></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Konto</th><th class="num">Belopp</th></tr></thead>
          <tbody>
            <tr><td colspan="2" style="background:var(--surface-muted); font-weight:700;">Intäkter</td></tr>
            ${incomeRows}
            <tr style="font-weight:700;"><td>Summa intäkter</td><td class="num">${fmtKr(d.ledger.income)}</td></tr>
            <tr><td colspan="2" style="background:var(--surface-muted); font-weight:700;">Kostnader</td></tr>
            ${expenseRows}
            <tr style="font-weight:700;"><td>Summa kostnader</td><td class="num">${fmtKr(d.ledger.expenses)}</td></tr>
            <tr style="background:var(--surface-muted); font-weight:700; font-size:15px;">
              <td>Årets resultat</td><td class="num">${fmtKr(d.ledger.profit)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">⚖️ Balansräkning per ${d.year}-12-31</h2>
        <span style="font-size:12.5px; color:var(--text-muted);">Balanscheck: ${fmtKr(d.balanceCheck)}</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Konto</th><th class="num">Belopp</th></tr></thead>
          <tbody>
            <tr><td colspan="2" style="background:var(--surface-muted); font-weight:700;">Tillgångar</td></tr>
            ${assetRows}
            <tr style="font-weight:700;"><td>Summa tillgångar</td><td class="num">${fmtKr(d.assetsSum)}</td></tr>
            <tr><td colspan="2" style="background:var(--surface-muted); font-weight:700;">Skulder &amp; eget kapital</td></tr>
            ${liabRows}
            <tr><td>Ackumulerat resultat t.o.m. ${d.year}-12-31 (varav årets ${fmtKr(d.ledger.profit)})</td><td class="num">${fmtKr(d.accumulatedResult)}</td></tr>
            <tr style="background:var(--surface-muted); font-weight:700;">
              <td>Summa skulder &amp; eget kapital</td><td class="num">${fmtKr(d.liabilitiesSum + d.accumulatedResult)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h2 class="card-title">🏛️ Moms ${d.year} per kvartal</h2></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Period</th><th class="num">Momspliktig försäljning</th><th class="num">Utgående moms</th><th class="num">Ingående moms</th><th class="num">Ruta 49</th></tr>
          </thead>
          <tbody>
            ${d.vatQuarters.map((q, i) => `
              <tr>
                <td>Q${i + 1}</td>
                <td class="num">${fmtKr(q.sales25 + q.sales12 + q.sales6)}</td>
                <td class="num">${fmtKr(q.totalOutVat)}</td>
                <td class="num">${fmtKr(q.inVat)}</td>
                <td class="num"><strong>${fmtKr(q.netVat)}</strong></td>
              </tr>
            `).join('')}
            <tr style="background:var(--surface-muted); font-weight:700;">
              <td>Helår</td>
              <td class="num">${fmtKr(d.vat.sales25 + d.vat.sales12 + d.vat.sales6)}</td>
              <td class="num">${fmtKr(d.vat.totalOutVat)}</td>
              <td class="num">${fmtKr(d.vat.inVat)}</td>
              <td class="num">${fmtKr(d.vat.netVat)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h2 class="card-title">📅 Månadsvis sammanställning ${d.year}</h2></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Månad</th><th class="num">Intäkter</th><th class="num">Kostnader</th><th class="num">Resultat</th></tr></thead>
          <tbody>
            ${months.map(m => `
              <tr>
                <td>${m.month}</td>
                <td class="num">${fmtKr(m.income)}</td>
                <td class="num">${fmtKr(m.expenses)}</td>
                <td class="num" style="color:${m.result < 0 ? 'var(--danger)' : 'inherit'};">${fmtKr(m.result)}</td>
              </tr>
            `).join('')}
            <tr style="background:var(--surface-muted); font-weight:700;">
              <td>Summa ${d.year}</td><td class="num">${fmtKr(d.ledger.income)}</td><td class="num">${fmtKr(d.ledger.expenses)}</td><td class="num">${fmtKr(d.ledger.profit)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">👷 Lön, OB &amp; övertid (Transportavtalet) ${d.year}</h2>
      </div>
      ${annualPayrollSectionHtml(d)}
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">🏷️ Företagets OB – utdebiterat till kunder ${d.year}</h2>
      </div>
      ${annualCompanyObSectionHtml(d)}
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">💼 Skatt &amp; ${d.form === 'AB' ? 'bolagsskatt' : (d.form === 'EF' ? 'innehavare' : 'delägare')} ${d.year}</h2>
      </div>
      ${annualTaxSectionHtml(d)}
    </div>

    <div style="display:flex; justify-content:flex-end; margin-bottom:24px;">
      <button class="btn btn-primary" id="btn-print-annual-bottom">🖨️ Skriv ut / spara som PDF</button>
    </div>
  `;

  const bottomBtn = document.getElementById('btn-print-annual-bottom');
  if (bottomBtn) bottomBtn.onclick = printAnnualPDF;
}

/**
 * Fyller #print-area med en utskriftsvänlig A4-årssammanställning och öppnar utskriftsdialogen.
 */
function printAnnualPDF() {
  const d = getAnnualSummaryData(annualYear);
  const c = state.company || {};
  const months = annualMonthSeries(d);

  const sectionTable = (title, headHtml, bodyHtml) => `
    <div class="annual-print-section">
      <h3>${title}</h3>
      <table class="inv-print-table">
        <thead><tr>${headHtml}</tr></thead>
        <tbody>${bodyHtml}</tbody>
      </table>
    </div>
  `;

  const incomeRows = d.incomeAccounts.map(a => `<tr><td>${esc(a.code)} ${esc(a.name)}</td><td class="num">${fmtKr(a.amount)}</td></tr>`).join('');
  const expenseRows = d.expenseAccounts.map(a => `<tr><td>${esc(a.code)} ${esc(a.name)}</td><td class="num">${fmtKr(a.amount)}</td></tr>`).join('');
  const resultBody = `
    <tr><td colspan="2" style="font-weight:700; background:#f1f5f9;">Intäkter</td></tr>
    ${incomeRows || '<tr><td colspan="2">Inga intäkter</td></tr>'}
    <tr style="font-weight:700;"><td>Summa intäkter</td><td class="num">${fmtKr(d.ledger.income)}</td></tr>
    <tr><td colspan="2" style="font-weight:700; background:#f1f5f9;">Kostnader</td></tr>
    ${expenseRows || '<tr><td colspan="2">Inga kostnader</td></tr>'}
    <tr style="font-weight:700;"><td>Summa kostnader</td><td class="num">${fmtKr(d.ledger.expenses)}</td></tr>
    <tr style="font-weight:700; background:#f1f5f9;"><td>Årets resultat</td><td class="num">${fmtKr(d.ledger.profit)}</td></tr>
  `;

  const assetRows = d.assets.map(a => `<tr><td>${esc(a.code)} ${esc(a.name)}</td><td class="num">${fmtKr(a.balance)}</td></tr>`).join('');
  const liabRows = d.liabilities.map(a => `<tr><td>${esc(a.code)} ${esc(a.name)}</td><td class="num">${fmtKr(-a.balance)}</td></tr>`).join('');
  const balanceBody = `
    <tr><td colspan="2" style="font-weight:700; background:#f1f5f9;">Tillgångar</td></tr>
    ${assetRows || '<tr><td colspan="2">Inga tillgångar</td></tr>'}
    <tr style="font-weight:700;"><td>Summa tillgångar</td><td class="num">${fmtKr(d.assetsSum)}</td></tr>
    <tr><td colspan="2" style="font-weight:700; background:#f1f5f9;">Skulder &amp; eget kapital</td></tr>
    ${liabRows || '<tr><td colspan="2">Inga skulder eller eget kapital</td></tr>'}
    <tr><td>Ackumulerat resultat t.o.m. ${d.year}-12-31</td><td class="num">${fmtKr(d.accumulatedResult)}</td></tr>
    <tr style="font-weight:700;"><td>Summa skulder &amp; eget kapital</td><td class="num">${fmtKr(d.liabilitiesSum + d.accumulatedResult)}</td></tr>
  `;

  const vatBody = d.vatQuarters.map((q, i) => `
    <tr>
      <td>Q${i + 1}</td>
      <td class="num">${fmtKr(q.sales25 + q.sales12 + q.sales6)}</td>
      <td class="num">${fmtKr(q.totalOutVat)}</td>
      <td class="num">${fmtKr(q.inVat)}</td>
      <td class="num">${fmtKr(q.netVat)}</td>
    </tr>
  `).join('') + `
    <tr style="font-weight:700; background:#f1f5f9;">
      <td>Helår</td>
      <td class="num">${fmtKr(d.vat.sales25 + d.vat.sales12 + d.vat.sales6)}</td>
      <td class="num">${fmtKr(d.vat.totalOutVat)}</td>
      <td class="num">${fmtKr(d.vat.inVat)}</td>
      <td class="num">${fmtKr(d.vat.netVat)}</td>
    </tr>
  `;

  const monthBody = months.map(m => `
    <tr>
      <td>${m.month}</td>
      <td class="num">${fmtKr(m.income)}</td>
      <td class="num">${fmtKr(m.expenses)}</td>
      <td class="num">${fmtKr(m.result)}</td>
    </tr>
  `).join('') + `
    <tr style="font-weight:700; background:#f1f5f9;">
      <td>Summa ${d.year}</td><td class="num">${fmtKr(d.ledger.income)}</td><td class="num">${fmtKr(d.ledger.expenses)}</td><td class="num">${fmtKr(d.ledger.profit)}</td>
    </tr>
  `;

  const payrollData = d.payroll || { employees: [], totals: {}, unitemized: { count: 0, gross: 0 } };
  const payrollBody = payrollData.employees.length > 0
    ? payrollData.employees.map(e => `
        <tr>
          <td>${esc(e.name)}</td>
          <td class="num">${fmtDec(e.totalHours)} h</td>
          <td class="num">${fmtDec(e.simpleObHours)} h / ${fmtKr(e.obSimplePay)}</td>
          <td class="num">${fmtDec(e.qualifiedObHours)} h / ${fmtKr(e.obQualifiedPay)}</td>
          <td class="num">${fmtDec(e.overtimeHours)} h / ${fmtKr(e.overtimePay)}</td>
          <td class="num">${fmtKr(e.basePay)}</td>
          <td class="num">${vacationCell(e)}</td>
          <td class="num">${fmtKr(e.gross)}</td>
          <td class="num">${fmtKr(e.employerFee)}</td>
          <td class="num">${fmtKr(e.totalEmployerCost)}</td>
        </tr>`).join('') + `
        <tr style="font-weight:700; background:#f1f5f9;">
          <td>Summa</td>
          <td class="num">${fmtDec(payrollData.totals.totalHours || 0)} h</td>
          <td class="num">${fmtDec(payrollData.totals.simpleObHours || 0)} h / ${fmtKr(payrollData.totals.obSimplePay || 0)}</td>
          <td class="num">${fmtDec(payrollData.totals.qualifiedObHours || 0)} h / ${fmtKr(payrollData.totals.obQualifiedPay || 0)}</td>
          <td class="num">${fmtDec(payrollData.totals.overtimeHours || 0)} h / ${fmtKr(payrollData.totals.overtimePay || 0)}</td>
          <td class="num">${fmtKr(payrollData.totals.basePay || 0)}</td>
          <td class="num">${vacationCell(payrollData.totals)}</td>
          <td class="num">${fmtKr(payrollData.totals.gross || 0)}</td>
          <td class="num">${fmtKr(payrollData.totals.employerFee || 0)}</td>
          <td class="num">${fmtKr(payrollData.totals.totalEmployerCost || 0)}</td>
        </tr>
        ${payrollData.unitemized && payrollData.unitemized.count > 0 ? `<tr><td colspan="10">+ ${payrollData.unitemized.count} lönebesked utan OB-specifikation: bruttolön ${fmtKr(payrollData.unitemized.gross)}</td></tr>` : ''}
      `
    : '<tr><td colspan="10">Inga lönebesked med OB- och övertidsspecifikation bokförda</td></tr>';

  const companyObData = d.companyOb || { totals: {}, byCustomer: [], categories: [] };
  const companyObCats = (companyObData.categories || []).filter(c => c.hours > 0 || c.amount > 0);
  const companyObTypeBody = companyObCats.length > 0
    ? companyObCats.map(c => `<tr><td>${esc(c.label)}</td><td class="num">${fmtDec(c.hours)} h</td><td class="num">${fmtKr(c.amount)}</td></tr>`).join('') + `
        <tr style="font-weight:700; background:#f1f5f9;"><td>Summa OB (Morgon + Vardags + Helg)</td><td class="num">${fmtDec(companyObData.totals.obHours)} h</td><td class="num">${fmtKr(companyObData.totals.obAmount)}</td></tr>
        <tr style="font-weight:700; background:#f1f5f9;"><td>Summa övertid</td><td class="num">${fmtDec(companyObData.totals.otHours)} h</td><td class="num">${fmtKr(companyObData.totals.otAmount)}</td></tr>`
    : '<tr><td colspan="3">Inga OB- eller övertidsrader med typuppdelning under året</td></tr>';
  const companyObBody = companyObData.totals && companyObData.totals.entries > 0
    ? companyObData.byCustomer.map(c => `
        <tr>
          <td>${esc(c.name)}</td>
          <td class="num">${c.entries}</td>
          <td class="num">${fmtDec(c.hours)} h</td>
          <td class="num">${fmtDec(c.obHours)} h</td>
          <td class="num">${fmtKr(c.obAmount)}</td>
          <td class="num">${c.otHours > 0 ? `${fmtDec(c.otHours)} h / ${fmtKr(c.otAmount)}` : '—'}</td>
          <td class="num">${fmtKr(c.totalAmount)}</td>
        </tr>`).join('') + `
        <tr style="font-weight:700; background:#f1f5f9;">
          <td>Summa företagets OB</td>
          <td class="num">${companyObData.totals.entries}</td>
          <td class="num">${fmtDec(companyObData.totals.hours)} h</td>
          <td class="num">${fmtDec(companyObData.totals.obHours)} h</td>
          <td class="num">${fmtKr(companyObData.totals.obAmount)}</td>
          <td class="num">${companyObData.totals.otHours > 0 ? `${fmtDec(companyObData.totals.otHours)} h / ${fmtKr(companyObData.totals.otAmount)}` : '—'}</td>
          <td class="num">${fmtKr(companyObData.totals.totalAmount)}</td>
        </tr>`
    : '<tr><td colspan="7">Inga importerade pass med OB under året</td></tr>';

  let taxTitle = 'Skatt & ägare';
  let taxHead = '';
  let taxBody = '';
  if (d.form === 'AB') {
    taxTitle = 'Resultat & bolagsskatt (AB)';
    taxHead = '<th>Post</th><th class="num">Belopp</th>';
    taxBody = `
      <tr><td>Resultat före skatt</td><td class="num">${fmtKr(d.tax.profit)}</td></tr>
      <tr><td>Beräknad bolagsskatt (${d.tax.corpTaxRate}%, 8910 / 2512)</td><td class="num">−${fmtKr(d.tax.corpTax)}</td></tr>
      <tr style="font-weight:700; background:#f1f5f9;"><td>Resultat efter bolagsskatt</td><td class="num">${fmtKr(d.tax.netProfit)}</td></tr>
    `;
  } else {
    taxTitle = d.form === 'EF' ? 'Innehavare, skatt & egna uttag (EF)' : 'Delägare, skatt & egna uttag (HB)';
    taxHead = '<th>Ägare</th><th class="num">Andel</th><th class="num">Resultatandel</th><th class="num">Egenavgifter</th><th class="num">Uppsk. skatt</th><th class="num">Netto efter skatt</th><th class="num">Uttag</th><th class="num">F-skatt</th><th class="num">Insättn.</th>';
    taxBody = d.tax.partners.map(p => `
      <tr>
        <td>${esc(p.name)}</td>
        <td class="num">${p.share}%</td>
        <td class="num">${fmtKr(p.profitShare)}</td>
        <td class="num">${fmtKr(p.egenavgifter)}</td>
        <td class="num">${fmtKr(p.estIncomeTax)}</td>
        <td class="num">${fmtKr(p.netAfterTax)}</td>
        <td class="num">${fmtKr(p.withdrawals)}</td>
        <td class="num">${fmtKr(p.taxWithdrawals)}</td>
        <td class="num">${fmtKr(p.deposits)}</td>
      </tr>
    `).join('');
  }

  document.getElementById('print-area').innerHTML = `
    <div class="inv-print-head">
      <div>
        <h2 style="margin:0;">${esc(c.name || 'Ditt företag')}</h2>
        <div>${esc(c.address || '')} ${esc(c.zipCity || '')}</div>
        <div>Org.nr: ${esc(c.orgNr || '—')}${c.vatNr ? ` · Momsreg.nr: ${esc(c.vatNr)}` : ''}</div>
        <div>${[c.email, c.bg ? `Bankgiro: ${c.bg}` : '', c.swish ? `Swish: ${c.swish}` : ''].filter(Boolean).map(esc).join(' · ')}</div>
      </div>
      <div style="text-align:right;">
        <h1 style="margin:0; font-size:20pt;">ÅRSSAMMANSTÄLLNING</h1>
        <div><strong>Räkenskapsår:</strong> ${d.year}</div>
        <div><strong>Företagsform:</strong> ${esc(d.formLabel)} (${d.form})</div>
        <div><strong>Utskrivet:</strong> ${todayISO()}</div>
      </div>
    </div>

    <div class="annual-print-kpis">
      <div class="annual-print-kpi"><div>Intäkter</div><strong>${fmtKr(d.ledger.income)}</strong></div>
      <div class="annual-print-kpi"><div>Kostnader</div><strong>${fmtKr(d.ledger.expenses)}</strong></div>
      <div class="annual-print-kpi"><div>Årets resultat</div><strong>${fmtKr(d.ledger.profit)}</strong></div>
      <div class="annual-print-kpi"><div>Moms (ruta 49)</div><strong>${fmtKr(d.vat.netVat)}</strong></div>
    </div>

    ${sectionTable(`Resultaträkning ${d.year}`, '<th>Konto</th><th class="num">Belopp</th>', resultBody)}
    ${sectionTable(`Balansräkning per ${d.year}-12-31`, '<th>Konto</th><th class="num">Belopp</th>', balanceBody)}
    ${sectionTable(`Moms ${d.year} per kvartal`, '<th>Period</th><th class="num">Försäljning</th><th class="num">Utgående moms</th><th class="num">Ingående moms</th><th class="num">Ruta 49</th>', vatBody)}
    ${sectionTable(`Månadsvis sammanställning ${d.year}`, '<th>Månad</th><th class="num">Intäkter</th><th class="num">Kostnader</th><th class="num">Resultat</th>', monthBody)}
    ${sectionTable(`Lön, OB &amp; övertid (Transportavtalet) ${d.year}`, '<th>Anställd</th><th class="num">Timmar</th><th class="num">OB enkelt</th><th class="num">OB kvalificerat</th><th class="num">Övertid</th><th class="num">Grundlön</th><th class="num">Semesterersättning</th><th class="num">Bruttolön</th><th class="num">Arb.giv.avg.</th><th class="num">Totalkostnad</th>', payrollBody)}
    ${sectionTable(`Företagets OB per typ ${d.year} (kundernas egna priser)`, '<th>OB- / övertidstyp</th><th class="num">Timmar</th><th class="num">Belopp exkl. moms</th>', companyObTypeBody)}
    ${sectionTable(`Företagets OB – utdebiterat per kund ${d.year}`, '<th>Kund</th><th class="num">Pass</th><th class="num">Timmar</th><th class="num">OB-timmar</th><th class="num">OB-belopp</th><th class="num">Övertid</th><th class="num">Totalt exkl. moms</th>', companyObBody)}
    ${sectionTable(taxTitle, taxHead, taxBody)}

    <div class="inv-print-footer">
      <div><strong>Org.nr:</strong> ${esc(c.orgNr || '—')}<br>${esc(d.formLabel)}${c.form === 'AB' ? '' : '<br>Godkänd för F-skatt'}</div>
      <div><strong>Momsreg.nr:</strong> ${esc(c.vatNr || '—')}</div>
      <div><strong>Betalning:</strong> ${esc(c.bg || '—')}${c.swish ? `<br>Swish: ${esc(c.swish)}` : ''}</div>
    </div>
    <p style="margin-top:14px; font-size:8.5pt; color:#475569;">
      Sammanställningen är beräknad från bokförda verifikationer i Tidsrapport Ekonomi (${esc(getBasProfileLabel())}).
      Skatte- och momsbelopp är uppskattningar – kontrollera mot Skatteverket.
    </p>
  `;
  window.print();
}

function updateWithdrawalPreview() {
  const previewEl = document.getElementById('hb-w-preview');
  if (!previewEl) return;
  const idx = Number(document.getElementById('hb-w-partner')?.value) || 0;
  const type = document.getElementById('hb-w-type')?.value || 'withdrawal';
  const cashAcc = document.getElementById('hb-w-cash')?.value || '1930';
  const cashName = cashAcc === '1910' ? '1910 Kassa' : '1930 Företagskonto';
  const amt = Number(document.getElementById('hb-w-amount')?.value) || 0;
  const amtStr = amt > 0 ? `${fmtDec(amt)} kr` : 'belopp';

  let text = '';
  if (type === 'tax_withdrawal') {
    const eq = idx === 0 ? '2012 Egen skatt / F-skatt' : '2022 Egen skatt / F-skatt';
    text = `<strong>Kontering:</strong> Debet <code>${eq}</code> (${amtStr}) · Kredit <code>${cashName}</code> (${amtStr}). <em>Eget kapital — påverkar inte resultatet.</em>`;
  } else if (type === 'deposit') {
    const eq = idx === 0 ? '2018 Egna insättningar' : '2028 Egna insättningar';
    text = `<strong>Kontering:</strong> Debet <code>${cashName}</code> (${amtStr}) · Kredit <code>${eq}</code> (${amtStr}). <em>Ökar eget kapital — ingen skattepliktig intäkt.</em>`;
  } else {
    const eq = idx === 0 ? '2013 Egna uttag' : '2023 Egna uttag';
    text = `<strong>Kontering:</strong> Debet <code>${eq}</code> (${amtStr}) · Kredit <code>${cashName}</code> (${amtStr}). <em>Eget kapital (klass 2) — påverkar inte resultatet eller skatten.</em>`;
  }
  previewEl.innerHTML = `<div style="background:var(--surface-muted); border:1px solid var(--border); border-radius:7px; padding:8px 10px; font-size:12.5px;">${text}</div>`;
}

function renderHBView() {
  const form = state.company.form || 'HB';
  const hasEmp = state.company.hasEmployees !== false;
  const ledger = summarizeLedger(state.vouchers);
  const summary = calculateCompanyFormSummary(form, ledger.profit, state.company.partners, state.vouchers);

  const titleEl = document.getElementById('hb-view-title');
  const subEl = document.getElementById('hb-view-subtitle');
  const noticeEl = document.getElementById('hb-form-notice');
  const cardTitleEl = document.getElementById('hb-partners-card-title');
  const withdrawalCard = document.getElementById('hb-withdrawal-card');
  const historyCard = document.getElementById('hb-withdrawals-history-card');
  const payrollCard = document.getElementById('payroll-card');
  const payTitleEl = document.getElementById('payroll-card-title');
  const wrap = document.getElementById('hb-partners-wrap');

  // Visa lönekalkylator om företaget har anställda, eller alltid i AB (för ägarlön)
  if (payrollCard) {
    payrollCard.style.display = (hasEmp || form === 'AB') ? 'block' : 'none';
  }

  if (form === 'AB') {
    titleEl.textContent = hasEmp ? 'Aktiebolag (AB) — Bolagsskatt & Lön' : 'Aktiebolag (AB) — Bolagsskatt & Ägarlön';
    subEl.textContent = 'Beräkning av bolagsskatt (20,6%), resultat efter skatt samt lönekalkyl & lönespec.';
    noticeEl.innerHTML = '<strong>Aktiebolag-kom ihåg:</strong> I ett AB är <strong>eget uttag inte tillåtet</strong> (låneförbud). Ägare tar istället ut vanlig <strong>lön</strong> (7010 + 7510 arbetsgivaravgifter 31,42%) eller aktieutdelning ur vinst efter <strong>20,6% bolagsskatt</strong> (8910 / 2512).';
    cardTitleEl.textContent = 'Resultat & bolagsskatt (AB)';
    withdrawalCard.style.display = 'none';
    if (historyCard) historyCard.style.display = 'none';
    setText('hb-withdrawal-title', 'Registrera eget uttag / insättning (gäller ej AB)');
    setText('hb-w-partner-label', 'Ägare');
    setText('hb-withdrawals-history-title', 'Bokförda egna uttag, F-skatt & insättningar (Kontoklass 2)');
    payTitleEl.textContent = hasEmp ? 'Lönekalkylator & Lönespec (ägare & anställda i AB)' : 'Lönekalkylator & Lönespec (ägarlön i AB)';

    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead><tr><th>Post</th><th class="num">Belopp</th></tr></thead>
          <tbody>
            <tr><td>Resultat före skatt (intäkter − kostnader)</td><td class="num"><strong>${fmtKr(summary.profit)}</strong></td></tr>
            <tr><td>Beräknad bolagsskatt (${summary.corpTaxRate}%, konto 8910 / 2512)</td><td class="num">−${fmtKr(summary.corpTax)}</td></tr>
            <tr style="background:var(--surface-muted); font-weight:700;">
              <td>Resultat efter bolagsskatt (utdelning / balanseras på 2091)</td>
              <td class="num">${fmtKr(summary.netProfit)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    `;
  } else {
    withdrawalCard.style.display = 'block';
    if (historyCard) historyCard.style.display = 'block';
    if (form === 'EF') {
      titleEl.textContent = hasEmp ? 'Enskild firma (EF) — Eget uttag, Skatt & Lön' : 'Enskild firma (EF) — Resultat & Eget uttag';
      subEl.textContent = 'Resultatöversikt för innehavare (100%), korrekt bokföring av egna uttag (2013), F-skatt (2012) och egna insättningar (2018).';
      noticeEl.innerHTML = '<strong>Korrekt bokföring av eget uttag (EF):</strong> Egna uttag bokförs i <strong>kontoklass 2 (Eget kapital)</strong>: bankuttag på <code>2013</code>, egen F-skatt på <code>2012</code> och insättningar på <code>2018</code>. <strong>Eget uttag är ingen kostnad</strong> och minskar alltså inte det skattepliktiga resultatet — skatt och egenavgifter (28,97% efter 25% schablonavdrag) beräknas alltid på firmans resultat.';
      cardTitleEl.textContent = 'Innehavare, resultat & eget kapital';
      setText('hb-withdrawal-title', 'Registrera eget uttag / insättning (ägare i EF)');
      setText('hb-w-partner-label', 'Ägare (innehavare)');
      setText('hb-withdrawals-history-title', 'Bokförda egna uttag, F-skatt & insättningar (Kontoklass 2 – EF)');
      payTitleEl.textContent = 'Lönekalkylator & Lönespec (anställd personal i EF)';
    } else {
      titleEl.textContent = hasEmp ? 'Handelsbolag (HB) — Delägare, Eget uttag & Lön' : 'Handelsbolag (HB) — Delägare & Eget uttag';
      subEl.textContent = 'Resultatfördelning, korrekt bokföring av egna uttag (2013/2023), egen F-skatt (2012/2022) och insättningar (2018/2028).';
      noticeEl.innerHTML = '<strong>Korrekt bokföring av eget uttag (HB):</strong> Delägare tar inte vanlig lön utan bokför uttag mot <strong>eget kapital</strong> (<code>2013/2023</code> för uttag, <code>2012/2022</code> för egen F-skatt, <code>2018/2028</code> för insättning). <strong>Eget uttag påverkar inte resultatet</strong> — skatt och egenavgifter (28,97% efter 25% schablonavdrag) betalas på delägarens resultatandel.';
      cardTitleEl.textContent = 'Delägare, resultatandel & egna uttag';
      setText('hb-withdrawal-title', 'Registrera eget uttag / insättning (delägare i HB)');
      setText('hb-w-partner-label', 'Delägare');
      setText('hb-withdrawals-history-title', 'Bokförda egna uttag, F-skatt & insättningar (Kontoklass 2 – HB)');
      payTitleEl.textContent = 'Lönekalkylator & Lönespec (anställd personal i HB)';
    }

    const partners = summary.partners;
    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>${form === 'EF' ? 'Innehavare' : 'Delägare'}</th><th class="num">Andel</th><th class="num">Resultatandel</th>
              <th class="num">Egenavgifter</th><th class="num">Uppsk. skatt</th>
              <th class="num">Uttag (2013/23)</th><th class="num">F-skatt (2012/22)</th><th class="num">Insättn. (2018/28)</th>
            </tr>
          </thead>
          <tbody>
            ${partners.map(p => `
              <tr>
                <td><strong>${esc(p.name)}</strong></td>
                <td class="num">${p.share}%</td>
                <td class="num">${fmtKr(p.profitShare)}</td>
                <td class="num">${fmtKr(p.egenavgifter)}</td>
                <td class="num">${fmtKr(p.estIncomeTax)}</td>
                <td class="num">${fmtKr(p.withdrawals)}</td>
                <td class="num">${fmtKr(p.taxWithdrawals)}</td>
                <td class="num">${fmtKr(p.deposits)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      <p style="font-size:12px; color:var(--text-muted); margin:10px 0 0;">
        Resultat före eget uttag: <strong>${fmtKr(ledger.profit)}</strong> (påverkas aldrig av egna uttag). Bank/kassa (1930/1910): <strong>${fmtKr(ledger.bank)}</strong>.
      </p>
    `;

    const sel = document.getElementById('hb-w-partner');
    const prev = sel.value;
    sel.innerHTML = partners.map(p => `<option value="${p.index}">${esc(p.name)} (konton ${p.index === 0 ? '2012 / 2013 / 2018' : '2022 / 2023 / 2028'})</option>`).join('');
    if (prev && partners.some(p => String(p.index) === String(prev))) sel.value = prev;

    const wDate = document.getElementById('hb-w-date');
    if (!wDate.value) wDate.value = todayISO();
    updateWithdrawalPreview();

    // Visa historik över bokförda egna uttag / F-skatt / insättningar
    const equityCodes = new Set(['2012', '2013', '2018', '2022', '2023', '2028']);
    const equityVouchers = [...state.vouchers]
      .filter(v => (v.lines || []).some(l => equityCodes.has(String(l.account))))
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.number - a.number);

    const histWrap = document.getElementById('hb-withdrawals-history-wrap');
    if (histWrap) {
      if (equityVouchers.length === 0) {
        histWrap.innerHTML = `<div class="empty-state">Inga egna uttag, F-skatteuttag eller insättningar bokförda ännu.</div>`;
      } else {
        histWrap.innerHTML = `
          <table>
            <thead>
              <tr><th>Ver.nr</th><th>Datum</th><th>Beskrivning</th><th>Kontering</th><th class="num">Belopp</th></tr>
            </thead>
            <tbody>
              ${equityVouchers.map(v => {
                const eqLine = v.lines.find(l => equityCodes.has(String(l.account)));
                const bankLine = v.lines.find(l => l !== eqLine);
                const amt = eqLine ? Math.max(Number(eqLine.debit) || 0, Number(eqLine.credit) || 0) : 0;
                const isDep = eqLine && (Number(eqLine.credit) || 0) > 0;
                const kontering = eqLine && bankLine
                  ? (isDep
                    ? `D <code>${esc(bankLine.account)}</code> / K <code>${esc(eqLine.account)}</code>`
                    : `D <code>${esc(eqLine.account)}</code> / K <code>${esc(bankLine.account)}</code>`)
                  : '';
                return `
                  <tr>
                    <td><strong>${esc(v.series || 'A')}${v.number}</strong></td>
                    <td>${esc(v.date)}</td>
                    <td>${esc(v.description)}</td>
                    <td>${kontering}</td>
                    <td class="num"><strong>${isDep ? '+' : '−'}${fmtKr(amt)}</strong></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        `;
      }
    }
  }

  updatePayrollSummary();
}

function getPayrollRulesFromForm() {
  const num = (id, fallback) => {
    const el = document.getElementById(id);
    if (!el) return fallback;
    const raw = el.value;
    if (raw === '' || raw == null) return fallback;
    const v = Number(raw);
    return Number.isFinite(v) ? v : fallback;
  };
  return {
    weeklyHours: Math.max(0, num('pay-weekly-hours', TRANSPORT_AVTAL_2026.weeklyHours)),
    obSimpleRate: Math.max(0, num('pay-ob-simple', TRANSPORT_AVTAL_2026.obSimpleRate)),
    obQualifiedRate: Math.max(0, num('pay-ob-qualified', TRANSPORT_AVTAL_2026.obQualifiedRate)),
    overtimePercent: Math.max(0, num('pay-ot-percent', TRANSPORT_AVTAL_2026.overtimePercent)),
    vacationPercent: Math.max(0, Math.min(100, num('pay-vacation-pct', SEMESTERLAGEN.percent))),
    version: TRANSPORT_AVTAL_2026.version
  };
}

function findEmployeeForPayroll(name) {
  const norm = s => String(s || '').trim().toLowerCase();
  const key = norm(name);
  if (!key) return null;
  return (state.employees || []).find(e => norm(e.name) === key) || null;
}

/**
 * Beräknar lönen från passen i perioden utifrån den anställdes anställningsform:
 *  - Timanställd utan OB/övertid: arbetade timmar × timlön
 *  - Timanställd med OB/övertid eller tillsvidare: Transportavtalet (grundlön + OB + övertid)
 *  - Ingen anställd hittad: räknas som tillsvidare (Transportavtalet)
 * Semesterersättning (regler.vacationPercent, standard 12 %) betalas ut i perioden för
 * timanställda (payVacation) och sparas som semesterlöneskuld för tillsvidare.
 */
function calculateEmployeeSpec(emp, { wage = 0, period = '', taxPct = 30, rules = {} } = {}) {
  const model = getEmployeePayModel(emp || {});
  return calculateHourlyPayroll({
    shifts: emp ? (emp.shifts || []) : [],
    hourlyWage: wage,
    period,
    taxPct,
    rules,
    includeObOvertime: model.obOvertime,
    payVacation: model.type === 'hourly',
    vacationPercent: rules.vacationPercent
  });
}

/**
 * Samlar löneberäkning från formuläret. Är timlön ifylld och den anställde har
 * arbetspass i löneperioden beräknas lön utifrån anställningsformen (timlön eller
 * Transportavtalets OB & övertid), annars används den manuella bruttolönen.
 * Fungerar även för ägarlön i AB (namn utanför Personal → manuell bruttolön/tillsvidare).
 */
function getPayrollFormData() {
  const nameEl = document.getElementById('pay-name');
  const periodEl = document.getElementById('pay-period');
  const name = (nameEl ? nameEl.value.trim() : '') || 'Anställd';
  const period = periodEl ? periodEl.value.trim() : '';
  const taxPct = Number(document.getElementById('pay-tax-pct')?.value) || 30;
  const wage = Math.max(0, Number(document.getElementById('pay-wage')?.value) || 0);
  const rules = getPayrollRulesFromForm();
  const manualGross = Math.max(0, Number(document.getElementById('pay-gross')?.value) || 0);

  let spec = null;
  let emp = null;
  let model = null;
  if (wage > 0) {
    emp = findEmployeeForPayroll(name);
    model = getEmployeePayModel(emp || {});
    const candidate = calculateEmployeeSpec(emp, { wage, period, taxPct, rules });
    if (candidate.hours.total > 0) spec = candidate;
  }
  const calc = spec || calculatePayroll({ gross: manualGross, taxPct });
  return { name, period, taxPct, wage, rules, manualGross, spec, emp, model, gross: calc.gross, calc };
}

/**
 * Fyller löneformuläret från en anställd i Personal (används av väljaren i
 * lönepanelen och av "Förbered lönespec" i personalmappen). Returnerar beräkningen.
 */
function prefillPayrollFromEmployee(emp, period) {
  if (!emp) return null;
  const model = getEmployeePayModel(emp);
  const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
  const ym = period || ((document.getElementById('pay-period')?.value || '').trim()) || todayISO().slice(0, 7);
  const wage = Math.max(0, Number(emp.hourlyWage) || 0);
  const taxPct = Number(emp.taxPct) || 30;
  const rules = getPayrollRulesFromForm();
  const spec = calculateEmployeeSpec(emp, { wage, period: ym, taxPct, rules });

  setVal('pay-name', emp.name);
  setVal('pay-period', ym);
  setVal('pay-wage', wage || '');
  setVal('pay-tax-pct', taxPct);
  setVal('pay-gross', spec.gross > 0 ? spec.gross : 32000);
  // Fyll i avtalssatser endast om fälten är tomma så egna ändringar bevaras
  const setDefault = (id, val) => { const el = document.getElementById(id); if (el && el.value === '') el.value = val; };
  setDefault('pay-weekly-hours', '40');
  setDefault('pay-ob-simple', '38.39');
  setDefault('pay-ob-qualified', '76.78');
  setDefault('pay-ot-percent', '50');
  setDefault('pay-vacation-pct', '12');
  const pick = document.getElementById('pay-employee-pick');
  if (pick && [...(pick.options || [])].some(o => o.value === emp.id)) pick.value = emp.id;
  updatePayrollSummary();
  renderHourlyPayrollList();
  return { spec, model, ym, wage, hours: spec.hours.total };
}

/** Lista över timanställda med beräknad lön för löneperioden (så flera kan hanteras på en gång). */
function renderHourlyPayrollList() {
  const wrap = document.getElementById('hourly-payroll-wrap');
  const body = document.getElementById('hourly-payroll-body');
  if (!wrap || !body) return;
  const hourly = (state.employees || []).filter(e => getEmployeePayModel(e).type === 'hourly');
  if (hourly.length === 0) { wrap.style.display = 'none'; body.innerHTML = ''; return; }
  wrap.style.display = 'block';
  const period = ((document.getElementById('pay-period')?.value || '').trim()) || todayISO().slice(0, 7);
  const rules = getPayrollRulesFromForm();

  const rows = hourly.map(emp => {
    const model = getEmployeePayModel(emp);
    const wage = Math.max(0, Number(emp.hourlyWage) || 0);
    const taxPct = Number(emp.taxPct) || 30;
    const spec = wage > 0
      ? calculateEmployeeSpec(emp, { wage, period, taxPct, rules })
      : null;
    const hours = spec ? spec.hours.total : 0;
    const pay = spec && hours > 0 ? spec : null;
    return { emp, model, wage, taxPct, hours, pay };
  });

  body.innerHTML = `
    <div style="font-size:12.5px; color:var(--text-muted); margin-bottom:8px;">Period <strong>${esc(period)}</strong> · timlön × arbetade timmar i perioden. Timanställda med OB &amp; övertid får även det enligt Transportavtalet.
    <strong>Semesterersättning ${fmtDec(rules.vacationPercent)} % betalas ut varje månad</strong> (till skillnad från tillsvidareanställda, där den sparas). Klicka på <strong>Välj</strong> för att fylla i lönepanelen ovan.</div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Timanställd</th><th class="num">Timlön</th><th class="num">Timmar</th><th class="num">Grundlön</th><th class="num">OB</th><th class="num">Övertid</th><th class="num">Semesterersättning</th><th class="num">Bruttolön</th><th class="num">Nettolön</th><th></th></tr></thead>
        <tbody>
          ${rows.map(r => `
            <tr>
              <td><strong>${esc(r.emp.name)}</strong>${r.model.obOvertime ? ' <span class="badge badge-sent">OB &amp; övertid</span>' : ' <span class="badge badge-draft">Endast timlön</span>'}</td>
              <td class="num">${r.wage > 0 ? `${fmtDec(r.wage)} kr/h` : '—'}</td>
              <td class="num">${r.hours > 0 ? fmtDec(r.hours) + ' h' : (r.wage > 0 ? '0 h' : '—')}</td>
              <td class="num">${r.pay ? fmtKr(r.pay.basePay) : '—'}</td>
              <td class="num">${r.pay ? fmtKr(r.pay.obPay) : '—'}</td>
              <td class="num">${r.pay ? fmtKr(r.pay.overtimePay) : '—'}</td>
              <td class="num">${r.pay ? fmtKr(r.pay.vacationPay) : '—'}</td>
              <td class="num"><strong>${r.pay ? fmtKr(r.pay.gross) : '—'}</strong></td>
              <td class="num">${r.pay ? fmtKr(r.pay.net) : '—'}</td>
              <td><button type="button" class="btn btn-secondary btn-sm" data-pick-emp="${esc(r.emp.id)}">Välj</button></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
    ${rows.every(r => r.pay) ? '' : '<div style="font-size:12px; color:var(--text-muted); margin-top:8px;">— betyder att timlön saknas eller att det inte finns några arbetspass i perioden ännu. Importera tidrapporten eller lägg in pass i kalendern.</div>'}
  `;
}

/** Väljare i lönepanelen: fyller namn, timlön och skatt från en anställd i Personal. */
function renderPayrollEmployeePicker() {
  const sel = document.getElementById('pay-employee-pick');
  if (!sel) return;
  const current = sel.value;
  const emps = state.employees || [];
  sel.innerHTML = '<option value="">— Välj ur Personal —</option>' + emps.map(e => {
    const m = getEmployeePayModel(e);
    const kind = m.type === 'hourly' ? (m.obOvertime ? 'Timanställd, OB & övertid' : 'Timanställd, bara timlön') : 'Tillsvidare';
    return `<option value="${esc(e.id)}">${esc(e.name)} (${esc(kind)})</option>`;
  }).join('');
  if (current && emps.some(e => e.id === current)) sel.value = current;
}

function updatePayrollSummary() {
  const fd = getPayrollFormData();
  const c = fd.calc;
  const form = state.company.form || 'HB';
  let specHtml = '';
  // Anställningsform (timanställd / tillsvidare) för den vars namn står i fältet
  if (fd.emp && fd.model) {
    const m = fd.model;
    const modelText = m.type === 'hourly'
      ? `Timanställd – lön för arbetade timmar × timlön. OB &amp; övertid enligt Transportavtalet: <strong>${m.obOvertime ? 'ja' : 'nej'}</strong>. Semesterersättning: <strong>utbetalas månadsvis</strong>.`
      : 'Tillsvidare / månadslön – timlön från passen räknas med OB &amp; övertid enligt Transportavtalet. Semesterersättning: <strong>sparas som semesterlöneskuld</strong> och betalas ut vid semester.';
    specHtml += `
      <div style="margin-top:8px; font-size:12.5px; background:var(--surface-muted); border:1px solid var(--border); border-radius:7px; padding:8px 10px;">
        <strong>${esc(fd.emp.name)}</strong> · ${modelText}
      </div>`;
  }
  if (fd.spec) {
    const s = fd.spec;
    const h = s.hours;
    const straight = s.hourlyModel === 'straight';
    const vacPaid = s.vacationMode === 'paid';
    const vacAccrued = s.vacationMode === 'accrued';
    const row = (label, detail, amount) => `
      <tr>
        <td>${label}${detail ? ` <span style="color:var(--text-muted);">(${detail})</span>` : ''}</td>
        <td class="num">${fmtKr(amount)}</td>
      </tr>`;
    specHtml += `
      <table style="margin-top:8px; font-size:12.5px;">
        <thead><tr><th>Löneart – ${esc(straight ? 'Timanställd (bara timlön)' : s.version)}</th><th class="num">Belopp</th></tr></thead>
        <tbody>
          ${row('Grundlön', `${fmtDec(h.total)} h × ${fmtDec(s.hourlyWage)} kr/h`, s.basePay)}
          ${straight ? '' : row('OB-tillägg enkelt', `${fmtDec(h.simpleOb)} h × ${fmtDec(s.rules.obSimpleRate)} kr/h`, s.obSimplePay)}
          ${straight ? '' : row('OB-tillägg kvalificerat', `${fmtDec(h.qualifiedOb)} h × ${fmtDec(s.rules.obQualifiedRate)} kr/h`, s.obQualifiedPay)}
          ${straight ? '' : row('Övertidstillägg', `${fmtDec(h.overtime)} h över ${fmtDec(s.rules.weeklyHours)} h/vecka × ${fmtDec(s.rules.overtimePercent)} %`, s.overtimePay)}
          ${vacPaid ? row('Semesterersättning', `${fmtDec(s.vacationPercent)} % av intjänad lön (utbetalas månadsvis)`, s.vacationPay) : ''}
          <tr style="font-weight:700;"><td>Bruttolön${straight ? ' (varav OB 0 h – ingen OB eller övertid)' : ` (varav OB totalt ${fmtDec(h.obTotal)} h)`}</td><td class="num">${fmtKr(s.gross)}</td></tr>
        </tbody>
      </table>
      ${vacAccrued ? `
      <div style="margin-top:8px; background:#eff6ff; border:1px solid #bfdbfe; border-radius:7px; padding:8px 10px; font-size:12.5px;">
        <strong>Semesterersättning ${fmtDec(s.vacationPercent)} % sparas</strong> som semesterlöneskuld (2920): <strong>${fmtKr(s.vacationPay)}</strong>
        + arbetsgivaravgift 31,42 % (2941): ${fmtKr(s.vacationEmployerFee)} = <strong>${fmtKr(s.vacationPay + s.vacationEmployerFee)}</strong>.
        Det ingår inte i bruttolönen ovan utan betalas ut när den anställde tar semester (konto 7090 / 7519).
      </div>` : ''}
      ${s.vacationMode === 'none' && Number(s.vacationPercent) === 0 ? `
      <div style="margin-top:8px; font-size:12px; color:var(--text-muted);">Semesterersättning är avstängd (0 %) – ändra procentsatsen om den ska räknas med.</div>` : ''}
      ${s.notes.length ? `<ul style="margin:8px 0 0 18px; padding:0; font-size:12px; color:var(--text-muted);">${s.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    `;
  } else if (fd.wage > 0) {
    specHtml += `
      <div style="margin-top:8px; background:#fef9c3; border:1px solid #fde68a; border-radius:7px; padding:8px 10px; font-size:12.5px;">
        Inga arbetspass hittades för <strong>${esc(fd.name)}</strong> i perioden <strong>${esc(fd.period || '—')}</strong>.
        Kontrollera namnet (samma som i Personal), löneperioden (ÅÅÅÅ-MM) eller registrera/importera pass – tills dess används bruttolönen manuellt.
      </div>
    `;
  }
  const vacAccruedTotal = fd.spec && fd.spec.vacationMode === 'accrued'
    ? `<span>Semesterersättning ${fmtDec(fd.spec.vacationPercent)} % sparad (2920): <strong>${fmtKr(fd.spec.vacationPay)}</strong> + avgift ${fmtKr(fd.spec.vacationEmployerFee)}</span>`
    : '';
  document.getElementById('payroll-summary').innerHTML = `
    <div style="display:flex; gap:16px; flex-wrap:wrap; background:var(--surface-muted); padding:10px 14px; border-radius:8px; border:1px solid var(--border); font-size:13px;">
      <span>Nettolön utbetalas: <strong>${fmtKr(c.net)}</strong></span>
      <span>Preliminärskatt (2710): <strong>${fmtKr(c.tax)}</strong></span>
      <span>Arbetsgivaravgift 31,42% (7510/2731): <strong>${fmtKr(c.employerFee)}</strong></span>
      ${vacAccruedTotal}
      <span>Total kostnad för ${esc(form)}: <strong>${fmtKr(c.totalEmployerCost)}</strong></span>
    </div>
    ${specHtml}
  `;
}

function syncSettingsFormVisibility(form) {
  document.querySelectorAll('.set-partner-1').forEach(el => {
    el.style.display = form === 'AB' ? 'none' : 'flex';
  });
  document.querySelectorAll('.set-partner-hb').forEach(el => {
    el.style.display = form === 'HB' ? 'flex' : 'none';
  });
  const lbl = document.getElementById('lbl-p1-name');
  if (lbl) lbl.textContent = form === 'EF' ? 'Innehavare (namn)' : 'Delägare 1 (namn)';
}

function renderSettingsView() {
  const c = state.company;
  const form = c.form || 'HB';
  const hasEmp = c.hasEmployees !== false;
  const p = c.partners || [{ name: 'Delägare 1', share: 50 }, { name: 'Delägare 2', share: 50 }];
  document.getElementById('set-company-form').value = form;
  document.getElementById('set-industry').value = c.industry || 'transport';
  document.getElementById('set-has-employees').value = hasEmp ? 'yes' : 'no';
  document.getElementById('set-name').value = c.name || '';
  document.getElementById('set-orgnr').value = c.orgNr || '';
  document.getElementById('set-vatnr').value = c.vatNr || '';
  document.getElementById('set-bg').value = c.bg || '';
  document.getElementById('set-swish').value = c.swish || '';
  document.getElementById('set-email').value = c.email || '';
  document.getElementById('set-address').value = c.address || '';
  document.getElementById('set-zipcity').value = c.zipCity || '';
  document.getElementById('set-p1-name').value = p[0]?.name || 'Delägare 1';
  document.getElementById('set-p1-share').value = p[0]?.share ?? 50;
  document.getElementById('set-p2-name').value = p[1]?.name || 'Delägare 2';
  document.getElementById('set-p2-share').value = p[1]?.share ?? 50;
  syncSettingsFormVisibility(form);
}

/* ==================== FAKTURA-MODAL & PDF ==================== */
function addInvoiceRow(desc = '', qty = 1, price = 0) {
  const wrap = document.getElementById('inv-rows-container');
  const row = document.createElement('div');
  row.className = 'inv-row-item';
  row.style.cssText = 'display:grid; grid-template-columns: 2fr 80px 110px 36px; gap:6px; align-items:center;';
  row.innerHTML = `
    <input type="text" class="ir-desc" value="${esc(desc)}" placeholder="Beskrivning (t.ex. Transport / timmar)" required>
    <input type="number" class="ir-qty" value="${qty}" step="0.25" min="0" placeholder="Antal" required>
    <input type="number" class="ir-price" value="${price}" step="1" min="0" placeholder="Á-pris" required>
    <button type="button" class="btn btn-danger btn-sm ir-del">✕</button>
  `;
  row.querySelector('.ir-del').onclick = () => { row.remove(); recalcInvoiceModal(); };
  row.querySelectorAll('input').forEach(inp => inp.addEventListener('input', recalcInvoiceModal));
  wrap.appendChild(row);
  recalcInvoiceModal();
}

function recalcInvoiceModal() {
  let subtotal = 0;
  document.querySelectorAll('.inv-row-item').forEach(r => {
    const q = Number(r.querySelector('.ir-qty').value) || 0;
    const p = Number(r.querySelector('.ir-price').value) || 0;
    subtotal += q * p;
  });
  const vatRate = Number(document.getElementById('inv-vat').value) || 0;
  const vatAmount = round2(subtotal * (vatRate / 100));
  const total = round2(subtotal + vatAmount);
  document.getElementById('inv-modal-totals').textContent =
    `Netto: ${fmtKr(subtotal)}  ·  Moms (${vatRate}%): ${fmtKr(vatAmount)}  ·  Att betala: ${fmtKr(total)}`;
}

function openInvoiceModal(prefill = null) {
  pendingInvoiceEntryIds = prefill?.entryIds || [];
  document.getElementById('inv-customer').value = prefill?.customerName || '';
  document.getElementById('inv-customer-addr').value = prefill?.customerAddr || '';
  document.getElementById('inv-date').value = todayISO();
  document.getElementById('inv-terms').value = 30;
  document.getElementById('inv-vat').value = '25';
  document.getElementById('inv-ref').value = prefill?.ref || '';
  document.getElementById('inv-rows-container').innerHTML = '';

  if (prefill?.rows && prefill.rows.length > 0) {
    prefill.rows.forEach(r => addInvoiceRow(r.desc, r.qty, r.price));
  } else {
    addInvoiceRow('', 1, 0);
  }
  document.getElementById('invoice-modal').showModal();
}

function printInvoicePDF(inv) {
  const c = state.company;
  const printEl = document.getElementById('print-area');
  printEl.innerHTML = `
    <div class="inv-print-head">
      <div>
        <h2 style="margin:0;">${esc(c.name || 'Ditt företag')}</h2>
        <div>${esc(c.address || '')} ${esc(c.zipCity || '')}</div>
        <div>${esc(c.email || '')}</div>
      </div>
      <div style="text-align:right;">
        <h1 style="margin:0; font-size:22pt;">FAKTURA</h1>
        <div><strong>Fakturanr:</strong> #${inv.number}</div>
        <div><strong>OCR:</strong> ${esc(inv.ocr)}</div>
        <div><strong>Fakturadatum:</strong> ${esc(inv.date)}</div>
        <div><strong>Förfallodatum:</strong> ${esc(inv.dueDate)}</div>
      </div>
    </div>

    <div class="inv-print-meta">
      <div>
        <strong>Fakturamottagare:</strong><br>
        ${esc(inv.customerName)}<br>
        ${esc(inv.customerAddr || '')}
      </div>
      <div>
        <strong>Betalningsinformation:</strong><br>
        ${c.bg ? `Bankgiro/PG: ${esc(c.bg)}<br>` : ''}
        ${c.swish ? `Swish: ${esc(c.swish)}<br>` : ''}
        ${inv.ref ? `Er referens: ${esc(inv.ref)}` : ''}
      </div>
    </div>

    <table class="inv-print-table">
      <thead>
        <tr><th>Beskrivning</th><th class="num">Antal</th><th class="num">Á-pris</th><th class="num">Belopp</th></tr>
      </thead>
      <tbody>
        ${inv.rows.map(r => `
          <tr>
            <td>${esc(r.desc)}</td>
            <td class="num">${r.qty}</td>
            <td class="num">${fmtDec(r.price)} kr</td>
            <td class="num">${fmtDec(r.qty * r.price)} kr</td>
          </tr>
        `).join('')}
      </tbody>
    </table>

    <div class="inv-print-totals">
      <div style="display:flex; justify-content:space-between; padding:4px 0;"><span>Summa exkl. moms:</span><span>${fmtDec(inv.subtotal)} kr</span></div>
      <div style="display:flex; justify-content:space-between; padding:4px 0;"><span>Moms (${inv.vatRate}%):</span><span>${fmtDec(inv.vatAmount)} kr</span></div>
      <div style="display:flex; justify-content:space-between; padding:8px 0; border-top:2px solid #000; font-weight:700; font-size:13pt;">
        <span>Att betala:</span><span>${fmtKr(inv.total)}</span>
      </div>
    </div>

    <div class="inv-print-footer">
      <div><strong>Org.nr:</strong> ${esc(c.orgNr || '—')}<br>Godkänd för F-skatt</div>
      <div><strong>Momsreg.nr:</strong> ${esc(c.vatNr || '—')}</div>
      <div><strong>Betalning:</strong> ${esc(c.bg || '—')}</div>
    </div>
  `;
  window.print();
}

/* ==================== GNU CASH-EXPORT UTAN DUBBLETTER ==================== */

/**
 * Visar status för GnuCash-exporten: hur många verifikationer som redan exporterats,
 * hur många som är nya och om någon ändrats sedan förra exporten.
 */
function renderGnucashExportStatus() {
  const el = document.getElementById('gnucash-export-status');
  if (!el) return;
  const log = (state.gnucashExport && typeof state.gnucashExport === 'object') ? state.gnucashExport : {};
  const vouchers = state.vouchers || [];
  const res = filterGnucashNewVouchers(vouchers, log);
  const keys = Object.keys(log);
  const onlyNewEl = document.getElementById('gnucash-only-new');
  const onlyNew = onlyNewEl ? onlyNewEl.checked !== false : true;

  if (keys.length === 0) {
    el.innerHTML = `Ingen GnuCash-export gjord ännu. <strong>${vouchers.length}</strong> verifikationer finns att exportera.`;
    return;
  }
  const lastAt = keys.map(k => log[k] && log[k].at ? log[k].at : '').sort().pop() || '';
  const parts = [
    `Senast exporterad: <strong>${esc(lastAt.slice(0, 10))}</strong>`,
    `${keys.length} verifikationer i exporthistoriken`,
    `<strong>${res.added.length} nya</strong> att exportera`
  ];
  if (res.changed.length > 0) parts.push(`<strong>${res.changed.length} ändrade</strong> sedan exporten (${res.changed.slice(0, 6).map(c => esc(c.key)).join(', ')}${res.changed.length > 6 ? ' …' : ''})`);
  let html = parts.join(' · ') + '.';
  if (!onlyNew) html += ' <em>Alla verifikationer exporteras (hela historiken) – risk för dubbletter i GnuCash om de redan importerats.</em>';
  else if (res.changed.length > 0) html += ' Ändrade verifikationer hoppas över för att inte dubblera – ändra dem direkt i GnuCash eller nollställ historiken och exportera alla.';
  el.innerHTML = html;
}

/**
 * Exporterar verifikationer till GnuCash (CSV eller QIF). Med "Endast nya" (standard)
 * hoppas redan exporterade och oförändrade verifikationer över, så att samma verifikation
 * aldrig importeras två gånger i GnuCash. Exportloggen sparas i state.gnucashExport.
 */
function exportGnucashVouchers(format = 'csv') {
  const vouchers = state.vouchers || [];
  if (vouchers.length === 0) { toast('Inga verifikationer att exportera ännu.'); return; }
  const log = getGnucashExportLog();
  const onlyNewEl = document.getElementById('gnucash-only-new');
  const onlyNew = onlyNewEl ? onlyNewEl.checked !== false : true;
  const all = vouchers;
  let list = all;
  let skippedCount = 0;
  let changedCount = 0;

  if (onlyNew) {
    const res = filterGnucashNewVouchers(all, log);
    list = res.added;
    skippedCount = res.unchanged.length;
    changedCount = res.changed.length;
    if (list.length === 0) {
      renderGnucashExportStatus();
      if (changedCount > 0) {
        toast(`Inga nya verifikationer. ${changedCount} ändrad(e) sedan förra exporten hoppades över för att inte dubblera i GnuCash.`);
      } else {
        toast('Alla verifikationer är redan exporterade – inget nytt att importera i GnuCash.');
      }
      return;
    }
  }

  const accounts = getActiveBasAccounts();
  const stamp = todayISO();
  const exportFileName = format === 'qif'
    ? `gnucash-bokforing-${companyFileSlug()}-${stamp}.qif`
    : `gnucash-transaktioner-${companyFileSlug()}-${stamp}.csv`;
  const exportText = format === 'qif'
    ? generateGnuCashQIF(list, accounts, state.company)
    : generateGnuCashCSV(list, accounts, state.company);
  downloadTextFile(
    exportText,
    exportFileName,
    format === 'qif' ? 'application/qif;charset=utf-8' : 'text/csv;charset=utf-8'
  );
  writeFileToCompanySubfolder('Bokforing', exportFileName, exportText);

  const at = new Date().toISOString();
  list.forEach(v => { log[voucherExportKey(v)] = { fp: voucherFingerprint(v), at, format }; });
  state.gnucashExport = log;
  saveState();
  renderGnucashExportStatus();

  const info = [`${list.length} ${format === 'qif' ? 'QIF' : 'CSV'}`];
  if (onlyNew && skippedCount > 0) info.push(`${skippedCount} redan exporterade hoppades över`);
  if (onlyNew && changedCount > 0) info.push(`${changedCount} ändrade hoppades över`);
  toast(`GnuCash-export klar: ${info.join(' · ')}.`);
}

/* ==================== LÖNESPEC TILL PERSONALAPPEN ==================== */

/**
 * Bygger en läsbar lönespecifikation (type "tidsrapport_pay_slip") från lönepanelens
 * uppgifter. Personalappen visar den read-only i fliken Lön – lönen räknas alltså
 * alltid ut här i ekonomisystemet och kan inte ändras av den anställde.
 */
function buildPaySlipObject() {
  const c = state.company || {};
  const fd = getPayrollFormData();
  const s = fd.spec;
  const period = fd.period || todayISO().slice(0, 7);
  const lines = [];

  if (s) {
    const h = s.hours;
    lines.push({
      label: 'Grundlön',
      detail: `${fmtDec(h.total)} h × ${fmtDec(s.hourlyWage)} kr/h`,
      hours: h.total, rate: s.hourlyWage, amount: s.basePay
    });
    if (s.obSimplePay > 0) {
      lines.push({
        label: 'OB-tillägg enkelt',
        detail: `${fmtDec(h.simpleOb)} h × ${fmtDec(s.rules.obSimpleRate)} kr/h`,
        hours: h.simpleOb, rate: s.rules.obSimpleRate, amount: s.obSimplePay
      });
    }
    if (s.obQualifiedPay > 0) {
      lines.push({
        label: 'OB-tillägg kvalificerat',
        detail: `${fmtDec(h.qualifiedOb)} h × ${fmtDec(s.rules.obQualifiedRate)} kr/h`,
        hours: h.qualifiedOb, rate: s.rules.obQualifiedRate, amount: s.obQualifiedPay
      });
    }
    if (s.overtimePay > 0) {
      lines.push({
        label: 'Övertidstillägg',
        detail: `${fmtDec(h.overtime)} h över ${fmtDec(s.rules.weeklyHours)} h/vecka × ${fmtDec(s.rules.overtimePercent)} %`,
        hours: h.overtime, rate: 0, amount: s.overtimePay
      });
    }
    // Semesterersättning som betalas ut (timanställd) är en egen rad i bruttolönen
    if (s.vacationMode === 'paid' && s.vacationPay > 0) {
      lines.push({
        label: 'Semesterersättning',
        detail: `${fmtDec(s.vacationPercent)} % av intjänad lön (utbetalas månadsvis)`,
        hours: 0, rate: s.vacationPercent, amount: s.vacationPay
      });
    }
  } else {
    lines.push({ label: 'Bruttolön', detail: '', hours: 0, rate: 0, amount: fd.calc.gross });
  }

  // Förklarande rader under lönespecen i personalappen
  let notes = [];
  if (s) {
    notes = s.hourlyModel === 'straight'
      ? [`Timanställd – lön för arbetade timmar × timlön. Ingen OB eller övertid ingår.${s.vacationMode === 'paid' ? ` Semesterersättning ${fmtDec(s.vacationPercent)} % är utbetald i denna lönespecifikation.` : ''}`]
      : s.notes.slice();
    // Sparad semesterersättning (tillsvidare) betalas inte ut nu utan ligger som semesterlöneskuld
    if (s.vacationMode === 'accrued' && s.vacationPay > 0) {
      notes.push(`Semesterersättning ${fmtDec(s.vacationPercent)} % (${fmtKr(s.vacationPay)}) sparas som semesterlöneskuld och betalas ut när du tar semester.`);
    }
  }

  return {
    type: PAY_SLIP_TYPE,
    version: PAY_SLIP_VERSION,
    exportedAt: new Date().toISOString(),
    employer: {
      name: c.name || '',
      orgNr: c.orgNr || '',
      email: c.email || '',
      phone: c.phone || ''
    },
    employee: { name: fd.name },
    period,
    // Semesterersättning: 'paid' = utbetald i denna lönespec (timanställd), 'accrued' = sparad som semesterlöneskuld
    vacationMode: s ? (s.vacationMode || 'none') : 'none',
    vacationPercent: s ? (Number(s.vacationPercent) || 0) : 0,
    vacationPay: s && s.vacationMode !== 'none' ? round2(s.vacationPay) : 0,
    // Timanställd med bara timlön räknas inte enligt Transportavtalets OB/övertid – då står ingen avtalsrad med,
    // utan en förklarande note i stället (som personalappen visar under lönespecen).
    agreement: s ? (s.hourlyModel === 'straight' ? '' : s.version) : '',
    hourlyWage: s ? s.hourlyWage : fd.wage,
    hours: s
      ? { normal: s.hours.normal, simpleOb: s.hours.simpleOb, qualifiedOb: s.hours.qualifiedOb, obTotal: s.hours.obTotal, overtime: s.hours.overtime, total: s.hours.total }
      : { normal: 0, simpleOb: 0, qualifiedOb: 0, obTotal: 0, overtime: 0, total: 0 },
    lines,
    gross: fd.calc.gross,
    taxPct: fd.taxPct,
    tax: fd.calc.tax,
    net: fd.calc.net,
    employerFee: fd.calc.employerFee,
    notes
  };
}

function paySlipFileName(slip) {
  const namePart = String(slip.employee.name || 'anstalld')
    .trim().toLowerCase()
    .replace(/[åä]/g, 'a').replace(/ö/g, 'o')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'anstalld';
  return `lonespec-${namePart}-${String(slip.period || todayISO().slice(0, 7)).replace(/[^0-9A-Za-z-]/g, '')}.json`;
}

/** Laddar ner lönespecen som fil och lägger samtidigt en kopia i personalens mapp om en mapp är kopplad. */
async function exportPaySlipToEmployeeApp() {
  const fd = getPayrollFormData();
  if (fd.gross <= 0) { toast('Ange en bruttolön eller timlön med arbetspass innan lönespecen exporteras.'); return; }
  if (!fd.name || fd.name === 'Anställd') { toast('Skriv den anställdes namn (samma som i Personal) så att lönespecen hamnar rätt.'); return; }

  const slip = buildPaySlipObject();
  const fileName = paySlipFileName(slip);
  downloadTextFile(JSON.stringify(slip, null, 2), fileName, 'application/json');

  let savedInFolder = false;
  try {
    savedInFolder = await writePaySlipToEmployeeFolder(slip, fileName);
  } catch { savedInFolder = false; }

  renderEmployeesView();
  if (savedInFolder) {
    toast(`Lönespec för ${slip.employee.name} (${slip.period}) sparad i personalmappen och nedladdad. Den anställde läser in den under Lön i personalappen.`);
  } else {
    toast(`Lönespec för ${slip.employee.name} (${slip.period}) nedladdad. Den anställde läser in den under Lön i personalappen.`);
  }
}

function printPayslipPDF() {
  const c = state.company;
  const fd = getPayrollFormData();
  const name = fd.name;
  const period = fd.period || todayISO().slice(0, 7);
  const taxPct = fd.taxPct;
  const calc = fd.calc;
  const s = fd.spec;

  let wageRows = '';
  let noteHtml = '';
  if (s) {
    const h = s.hours;
    const straight = s.hourlyModel === 'straight';
    const vacPaid = s.vacationMode === 'paid';
    const vacAccrued = s.vacationMode === 'accrued';
    // Timanställda får semesterersättning utbetald varje månad; tillsvidareanställda sparar den som semesterlöneskuld
    const hourlyNote = fd.model && fd.model.type === 'hourly'
      ? (straight
        ? `Timanställd – lön för arbetade timmar (${fmtDec(h.total)} h × ${fmtDec(s.hourlyWage)} kr/h). Ingen OB eller övertid ingår.`
        : `Timanställd med OB &amp; övertid enligt ${esc(s.version)}.`)
      : '';
    const vacationNote = vacPaid
      ? `Semesterersättning ${fmtDec(s.vacationPercent)} % (${fmtKr(s.vacationPay)}) är utbetald i denna lönespecifikation.`
      : (vacAccrued ? `Semesterersättning ${fmtDec(s.vacationPercent)} % (${fmtKr(s.vacationPay)}) sparas som semesterlöneskuld och betalas ut när semester tas ut.` : '');
    const employmentNote = (hourlyNote || vacationNote)
      ? `<p style="margin-top:10px; font-size:8.5pt; color:#475569;">${[hourlyNote, vacationNote].filter(Boolean).join(' ')}</p>`
      : '';
    wageRows = `
      <tr><td>Grundlön (${fmtDec(h.total)} h × ${fmtDec(s.hourlyWage)} kr/h)</td><td class="num">${fmtDec(s.basePay)} kr</td></tr>
      ${straight ? '' : `<tr><td>OB-tillägg enkelt (${fmtDec(h.simpleOb)} h × ${fmtDec(s.rules.obSimpleRate)} kr/h)</td><td class="num">${fmtDec(s.obSimplePay)} kr</td></tr>
      <tr><td>OB-tillägg kvalificerat (${fmtDec(h.qualifiedOb)} h × ${fmtDec(s.rules.obQualifiedRate)} kr/h)</td><td class="num">${fmtDec(s.obQualifiedPay)} kr</td></tr>
      <tr><td>Övertidstillägg (${fmtDec(h.overtime)} h över ${fmtDec(s.rules.weeklyHours)} h/vecka × ${fmtDec(s.rules.overtimePercent)} %)</td><td class="num">${fmtDec(s.overtimePay)} kr</td></tr>`}
      ${vacPaid ? `<tr><td>Semesterersättning (${fmtDec(s.vacationPercent)} % av intjänad lön, utbetalas månadsvis)</td><td class="num">${fmtDec(s.vacationPay)} kr</td></tr>` : ''}
      <tr style="font-weight:700;"><td>Bruttolön${straight ? '' : ` (varav OB totalt ${fmtDec(h.obTotal)} h = ${fmtDec(s.obPay)} kr)`}</td><td class="num">${fmtDec(calc.gross)} kr</td></tr>
    `;
    if (s.notes.length) {
      noteHtml = `${employmentNote}<p style="margin-top:10px; font-size:8.5pt; color:#475569;">${s.notes.map(esc).join('<br>')}<br>Löneberäkning enligt ${esc(s.version)}. Satserna kan ändras i ekonomisystemet.</p>`;
    } else {
      noteHtml = employmentNote;
    }
  } else {
    wageRows = `<tr><td>Bruttolön</td><td class="num">${fmtDec(calc.gross)} kr</td></tr>`;
  }

  document.getElementById('print-area').innerHTML = `
    <div class="inv-print-head">
      <div>
        <h2 style="margin:0;">${esc(c.name || 'Ditt företag')}</h2>
        <div>Org.nr: ${esc(c.orgNr || '—')}</div>
      </div>
      <div style="text-align:right;">
        <h1 style="margin:0; font-size:20pt;">LÖNESPECIFIKATION</h1>
        <div><strong>Period:</strong> ${esc(period)}</div>
        <div><strong>Anställd:</strong> ${esc(name)}</div>
      </div>
    </div>
    <table class="inv-print-table">
      <thead><tr><th>Löneart</th><th class="num">Belopp</th></tr></thead>
      <tbody>
        ${wageRows}
        <tr><td>Preliminärskatt (${taxPct}%)</td><td class="num">−${fmtDec(calc.tax)} kr</td></tr>
        <tr style="font-weight:700;"><td>Nettolön att utbetala</td><td class="num">${fmtDec(calc.net)} kr</td></tr>
        <tr><td style="color:#64748b;">Arbetsgivaravgift (31,42%, betalas av arbetsgivaren)</td><td class="num">${fmtDec(calc.employerFee)} kr</td></tr>
      </tbody>
    </table>
    ${noteHtml}
  `;
  window.print();
}

/* ==================== VERIFIKATION-MODAL ==================== */
function addVoucherRow(account = '1930', debit = '', credit = '', memo = '') {
  const wrap = document.getElementById('v-rows-container');
  const row = document.createElement('div');
  row.className = 'v-row-item';
  row.style.cssText = 'display:grid; grid-template-columns: 2fr 95px 95px 1.2fr 34px; gap:6px; align-items:center;';
  const activeAccounts = getActiveBasAccounts();
  const opts = activeAccounts.map(a => `<option value="${a.code}" ${a.code === account ? 'selected' : ''}>${a.code} ${esc(a.name)}</option>`).join('');
  row.innerHTML = `
    <select class="vr-acc">${opts}</select>
    <input type="number" class="vr-deb" value="${debit}" step="0.01" min="0" placeholder="Debet">
    <input type="number" class="vr-cred" value="${credit}" step="0.01" min="0" placeholder="Kredit">
    <input type="text" class="vr-memo" value="${esc(memo)}" placeholder="Notering">
    <button type="button" class="btn btn-danger btn-sm vr-del">✕</button>
  `;
  row.querySelector('.vr-del').onclick = () => { row.remove(); recalcVoucherBalance(); };
  row.querySelectorAll('input').forEach(i => i.addEventListener('input', recalcVoucherBalance));
  wrap.appendChild(row);
  recalcVoucherBalance();
}

function recalcVoucherBalance() {
  const lines = Array.from(document.querySelectorAll('.v-row-item')).map(r => ({
    account: r.querySelector('.vr-acc').value,
    debit: Number(r.querySelector('.vr-deb').value) || 0,
    credit: Number(r.querySelector('.vr-cred').value) || 0
  }));
  const res = validateVoucherLines(lines);
  const el = document.getElementById('v-balance-msg');
  if (res.ok) {
    el.style.color = 'var(--success)';
    el.textContent = `✓ Balanserar: Debet ${fmtDec(res.sumDebit)} kr = Kredit ${fmtDec(res.sumCredit)} kr`;
  } else {
    el.style.color = 'var(--danger)';
    el.textContent = res.error;
  }
}

/* ==================== EXEMPELDATA ==================== */
function loadSampleHBData() {
  const sample = buildSampleHBData();
  const keepForm = state.company.form || 'HB';
  const keepIndustry = state.company.industry || 'transport';
  const keepHasEmp = state.company.hasEmployees !== false;
  state.company = {
    form: keepForm,
    industry: keepIndustry,
    hasEmployees: keepHasEmp,
    name: keepForm === 'AB' ? 'Nordväst Transport AB' : (keepForm === 'EF' ? 'Nordväst Transport' : 'Nordväst Transport HB'),
    orgNr: keepForm === 'AB' ? '559123-4567' : '969712-3456',
    vatNr: 'SE969712345601',
    bg: 'BG 5412-8890',
    swish: '123 456 78 90',
    email: 'ekonomi@nordvast-hb.se',
    address: 'Åkerigatan 4',
    zipCity: '411 04 Göteborg',
    partners: [
      { name: 'Delägare 1', share: 50 },
      { name: 'Delägare 2', share: 50 }
    ]
  };
  state.customers = sample.customers;
  state.employees = sample.employees || [];
  state.importedEntries = sample.entries;
  state.importedExpenses = sample.expenses;
  state.invoices = [];
  state.vouchers = [];
  state.nextInvoiceNumber = 1001;
  state.nextVoucherNumber = 1;

  // Skapa en betald kundfaktura från de första två passen + bokför ett utlägg + ett eget uttag
  const inv1 = {
    id: 'inv_sample_1',
    number: state.nextInvoiceNumber++,
    ocr: generateOCR(1001),
    customerName: 'Nordlogistik AB',
    customerAddr: 'Industrivägen 12, 411 04 Göteborg · 556789-1234',
    date: '2026-11-05',
    dueDate: '2026-12-05',
    vatRate: 25,
    ref: 'Avtal 2026',
    rows: [
      { desc: '2026-11-03 Fjärrkörning — Göteborg–Jönköping (8.5 h)', qty: 8.5, price: 520 },
      { desc: '2026-11-04 Fjärrkörning — Jönköping–Göteborg (9 h)', qty: 9, price: 520 }
    ],
    subtotal: 9100,
    vatAmount: 2275,
    total: 11375,
    status: 'paid',
    paidDate: '2026-11-20'
  };
  state.invoices.push(inv1);
  state.vouchers.push(buildInvoiceVoucher(inv1, state.nextVoucherNumber++));
  state.vouchers.push(buildInvoicePaymentVoucher(inv1, inv1.paidDate, state.nextVoucherNumber++));
  state.vouchers.push(buildExpenseVoucher(sample.expenses[0], state.nextVoucherNumber++));
  if (keepForm !== 'AB') {
    state.vouchers.push(buildPartnerTransferVoucher({
      partnerIndex: 0, partnerName: 'Delägare 1', type: 'withdrawal',
      date: '2026-11-25', amount: 3000, note: 'Månadsuttag', nextNumber: state.nextVoucherNumber++
    }));
  }

  saveState();
  renderAll();
  toast('Exempeldata laddad inkl. 2 anställda med mappar och körkalender!');
}

/* ==================== HÄNDELSER ==================== */
function bindEvents() {
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.querySelectorAll('[data-goto]').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.goto));
  });

  // Byt företagsform direkt från sidomenyn eller inställningar
  document.getElementById('sidebar-form-select').onchange = e => {
    const newForm = e.target.value;
    if (!['HB', 'EF', 'AB'].includes(newForm)) return;
    state.company.form = newForm;
    saveState();
    renderAll();
    toast(`Bytte företagsform till ${COMPANY_FORM_LABELS[newForm]} (${newForm}) — BAS-kontoplanen uppdaterad.`);
  };
  document.getElementById('sidebar-industry-select').onchange = e => {
    state.company.industry = e.target.value || 'transport';
    saveState();
    renderAll();
    toast(`Bransch ändrad till ${getIndustryLabel(state.company.industry)} — BAS-kontoplanen uppdaterad.`);
  };
  document.getElementById('sidebar-has-employees').onchange = e => {
    state.company.hasEmployees = e.target.checked;
    saveState();
    renderAll();
    toast(state.company.hasEmployees ? 'Anställda aktiverat — visar personalmappar, körkalender & lön.' : 'Utan anställda — personalmappar och anställd lön döljs.');
  };
  document.getElementById('set-company-form').onchange = e => {
    syncSettingsFormVisibility(e.target.value);
  };

  document.getElementById('btn-load-sample').onclick = loadSampleHBData;
  document.getElementById('btn-sample-import').onclick = loadSampleHBData;

  // Import-dropzone
  const dz = document.getElementById('import-dropzone');
  const fileInp = document.getElementById('import-file-input');
  dz.onclick = () => fileInp.click();
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('dragover'); };
  dz.ondragleave = () => dz.classList.remove('dragover');
  dz.ondrop = e => {
    e.preventDefault();
    dz.classList.remove('dragover');
    if (e.dataTransfer.files[0]) handleTidsrapportFile(e.dataTransfer.files[0]);
  };
  fileInp.onchange = () => {
    if (fileInp.files[0]) handleTidsrapportFile(fileInp.files[0]);
    fileInp.value = '';
  };

  document.getElementById('import-customer-filter').onchange = renderImportView;

  // Skapa faktura från markerade importerade pass
  document.getElementById('btn-invoice-from-import').onclick = () => {
    const ids = Array.from(document.querySelectorAll('.imp-entry-cb:checked')).map(cb => cb.dataset.id);
    if (ids.length === 0) { toast('Markera minst ett ofakturerat pass.'); return; }
    const selected = state.importedEntries.filter(e => ids.includes(e.id));
    const firstCust = selected[0].customerName;
    const custObj = state.customers.find(c => c.name === firstCust);
    // Fakturarader byggs från Tidsrapports OB- och övertidsuppdelning (kundens egna priser):
    // en rad per typ – Arbete, Morgon-OB, Vardags-OB, Helg-OB, Övertid, Kval. övertid.
    const rows = [];
    const selectedOb = summarizeCompanyOb(selected);
    selected.forEach((e, i) => {
      const ob = selectedOb.rows[i];
      const base = `${e.date} ${e.project || 'Arbete'}${e.desc ? ' — ' + e.desc : ''}`;
      const segs = (ob && ob.segments) ? ob.segments.filter(s => s.hours > 0) : [];
      const onlyNormal = segs.length === 1 && segs[0].category === 'normal';
      if (segs.length > 0 && !onlyNormal) {
        segs.forEach(s => {
          rows.push({
            desc: `${base} – ${s.label} (${fmtDec(s.hours)} h × ${fmtDec(s.rate)} kr/h)`,
            qty: 1,
            price: s.amount
          });
        });
      } else {
        rows.push({
          desc: `${base} (${fmtDec(e.hours)} h)`,
          qty: 1,
          price: ob ? ob.totalAmount : e.amount
        });
      }
    });
    openInvoiceModal({
      customerName: firstCust,
      customerAddr: custObj ? [custObj.address, custObj.orgNr].filter(Boolean).join(' · ') : '',
      rows,
      entryIds: ids
    });
  };

  // Bokför enstaka eller alla utlägg
  document.getElementById('imported-expenses-wrap').onclick = e => {
    const btn = e.target.closest('[data-book-exp]');
    if (!btn) return;
    const exp = state.importedExpenses.find(x => x.id === btn.dataset.bookExp);
    if (!exp || exp.booked) return;
    state.vouchers.push(buildExpenseVoucher(exp, state.nextVoucherNumber++));
    exp.booked = true;
    saveState();
    renderAll();
    toast('Utlägg bokfört som verifikation!');
  };

  document.getElementById('btn-book-all-expenses').onclick = () => {
    const unbooked = state.importedExpenses.filter(x => !x.booked);
    if (unbooked.length === 0) { toast('Alla utlägg är redan bokförda.'); return; }
    unbooked.forEach(exp => {
      state.vouchers.push(buildExpenseVoucher(exp, state.nextVoucherNumber++));
      exp.booked = true;
    });
    saveState();
    renderAll();
    toast(`${unbooked.length} utlägg bokförda!`);
  };

  // Faktura-modal
  document.getElementById('btn-open-new-invoice').onclick = () => openInvoiceModal();
  document.getElementById('btn-close-invoice-modal').onclick = () => document.getElementById('invoice-modal').close();
  document.getElementById('btn-cancel-invoice').onclick = () => document.getElementById('invoice-modal').close();
  document.getElementById('btn-add-inv-row').onclick = () => addInvoiceRow();
  document.getElementById('inv-vat').onchange = recalcInvoiceModal;

  document.getElementById('invoice-form').onsubmit = e => {
    e.preventDefault();
    const rows = Array.from(document.querySelectorAll('.inv-row-item')).map(r => ({
      desc: r.querySelector('.ir-desc').value.trim(),
      qty: Number(r.querySelector('.ir-qty').value) || 0,
      price: Number(r.querySelector('.ir-price').value) || 0
    })).filter(r => r.desc && r.qty > 0);
    if (rows.length === 0) { toast('Lägg till minst en fakturarad.'); return; }

    const subtotal = round2(rows.reduce((s, r) => s + r.qty * r.price, 0));
    const vatRate = Number(document.getElementById('inv-vat').value) || 0;
    const vatAmount = round2(subtotal * (vatRate / 100));
    const total = round2(subtotal + vatAmount);
    const num = state.nextInvoiceNumber++;
    const date = document.getElementById('inv-date').value || todayISO();
    const terms = Number(document.getElementById('inv-terms').value) || 30;

    const inv = {
      id: `inv_${num}_${Date.now()}`,
      number: num,
      ocr: generateOCR(num),
      customerName: document.getElementById('inv-customer').value.trim(),
      customerAddr: document.getElementById('inv-customer-addr').value.trim(),
      date,
      dueDate: addDaysISO(date, terms),
      vatRate,
      ref: document.getElementById('inv-ref').value.trim(),
      rows,
      subtotal,
      vatAmount,
      total,
      status: 'sent'
    };

    state.invoices.unshift(inv);
    state.vouchers.push(buildInvoiceVoucher(inv, state.nextVoucherNumber++));
    if (pendingInvoiceEntryIds.length > 0) {
      state.importedEntries.forEach(ent => {
        if (pendingInvoiceEntryIds.includes(ent.id)) ent.invoiced = true;
      });
      pendingInvoiceEntryIds = [];
    }
    saveState();
    document.getElementById('invoice-modal').close();
    renderAll();
    toast(`Faktura #${inv.number} skapad och bokförd!`);
  };

  // Fakturalista-åtgärder (PDF + Betald)
  document.getElementById('invoices-table-wrap').onclick = e => {
    const printBtn = e.target.closest('[data-print-inv]');
    if (printBtn) {
      const inv = state.invoices.find(i => i.id === printBtn.dataset.printInv);
      if (inv) printInvoicePDF(inv);
      return;
    }
    const payBtn = e.target.closest('[data-pay-inv]');
    if (payBtn) {
      const inv = state.invoices.find(i => i.id === payBtn.dataset.payInv);
      if (!inv || inv.status === 'paid') return;
      inv.status = 'paid';
      inv.paidDate = todayISO();
      state.vouchers.push(buildInvoicePaymentVoucher(inv, inv.paidDate, state.nextVoucherNumber++));
      saveState();
      renderAll();
      toast(`Faktura #${inv.number} markerad som betald & bokförd!`);
    }
  };

  // Manuell verifikation
  document.getElementById('btn-open-new-voucher').onclick = () => {
    document.getElementById('v-date').value = todayISO();
    document.getElementById('v-desc').value = '';
    document.getElementById('v-rows-container').innerHTML = '';
    addVoucherRow('5611', '', '', '');
    addVoucherRow('1930', '', '', '');
    document.getElementById('voucher-modal').showModal();
  };
  document.getElementById('btn-close-voucher-modal').onclick = () => document.getElementById('voucher-modal').close();
  document.getElementById('btn-cancel-voucher').onclick = () => document.getElementById('voucher-modal').close();
  document.getElementById('btn-add-v-row').onclick = () => addVoucherRow();

  document.getElementById('voucher-form').onsubmit = e => {
    e.preventDefault();
    const lines = Array.from(document.querySelectorAll('.v-row-item')).map(r => ({
      account: r.querySelector('.vr-acc').value,
      debit: round2(r.querySelector('.vr-deb').value),
      credit: round2(r.querySelector('.vr-cred').value),
      memo: r.querySelector('.vr-memo').value.trim()
    }));
    const check = validateVoucherLines(lines);
    if (!check.ok) { toast(check.error); return; }
    state.vouchers.push({
      id: `v_man_${Date.now()}`,
      series: 'A',
      number: state.nextVoucherNumber++,
      date: document.getElementById('v-date').value || todayISO(),
      description: document.getElementById('v-desc').value.trim(),
      lines: check.lines
    });
    saveState();
    document.getElementById('voucher-modal').close();
    renderAll();
    toast('Verifikation sparad!');
  };

  // GnuCash, SIE4 & dynamisk BAS-kontoplan exportknappar
  document.getElementById('btn-toggle-bas-preview').onclick = () => {
    const el = document.getElementById('bas-preview-wrap');
    if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
  };
  document.getElementById('btn-export-gnucash-csv').onclick = () => exportGnucashVouchers('csv');
  document.getElementById('btn-export-gnucash-qif').onclick = () => exportGnucashVouchers('qif');
  const gnucashOnlyNewEl = document.getElementById('gnucash-only-new');
  if (gnucashOnlyNewEl) gnucashOnlyNewEl.onchange = renderGnucashExportStatus;
  const gnucashResetEl = document.getElementById('btn-reset-gnucash-export');
  if (gnucashResetEl) {
    gnucashResetEl.onclick = () => {
      if (!confirm('Nollställ exporteringshistoriken? Då räknas alla verifikationer som nya igen och kan importeras på nytt i GnuCash (risk för dubbletter).')) return;
      state.gnucashExport = {};
      saveState();
      renderGnucashExportStatus();
      toast('Exporteringshistoriken för GnuCash är nollställd.');
    };
  }
  document.getElementById('btn-export-gnucash-accounts').onclick = () => {
    const accounts = getActiveBasAccounts();
    const form = (state.company.form || 'HB').toLowerCase();
    const ind = state.company.industry || 'transport';
    downloadTextFile(
      generateGnuCashAccountsCSV(accounts, `BAS 2024 ${getBasProfileLabel()}`, state.company),
      `gnucash-bas-${form}-${ind}.csv`,
      'text/csv;charset=utf-8'
    );
    toast(`GnuCash BAS-kontoplan (${accounts.length} konton) nedladdad – företagsuppgifterna följer med!`);
  };
  document.getElementById('btn-export-sie4-accounts').onclick = () => {
    const accounts = getActiveBasAccounts();
    const form = (state.company.form || 'HB').toLowerCase();
    const ind = state.company.industry || 'transport';
    const sie = generateSIE4ChartOfAccounts({ company: state.company, accounts, year: new Date().getFullYear() });
    downloadTextFile(sie, `bas-kontoplan-${form}-${ind}.se`, 'text/plain;charset=utf-8');
    toast(`SIE4 BAS-kontoplan (${accounts.length} konton) nedladdad för Fortnox/Visma/Bokio!`);
  };
  document.getElementById('btn-export-bas-csv').onclick = () => {
    const accounts = getActiveBasAccounts();
    const form = (state.company.form || 'HB').toLowerCase();
    const ind = state.company.industry || 'transport';
    downloadTextFile(
      generateStandardBasCSV(accounts, getBasProfileLabel()),
      `bas-kontoplan-${form}-${ind}.csv`,
      'text/csv;charset=utf-8'
    );
    toast(`BAS-kontoplan CSV (${accounts.length} konton) nedladdad!`);
  };
  document.getElementById('btn-export-sie4').onclick = () => {
    if (state.vouchers.length === 0) { toast('Inga verifikationer att exportera ännu.'); return; }
    const accounts = getActiveBasAccounts();
    const form = (state.company.form || 'HB').toLowerCase();
    const fileName = `bokforing-${form}-${todayISO()}.se`;
    const sie = generateSIE4({ company: state.company, vouchers: state.vouchers, year: new Date().getFullYear(), accounts });
    downloadTextFile(sie, fileName, 'text/plain;charset=utf-8');
    writeFileToCompanySubfolder('Bokforing', fileName, sie);
    toast(getCompanyFolderHandle() ? 'SIE4-fil (.se) nedladdad och sparad i Bokforing/!' : 'SIE4-fil (.se) nedladdad!');
  };

  // Momsperiod
  document.getElementById('vat-period-select').onchange = renderVatView;

  // Årssammanställning
  const annualSelect = document.getElementById('annual-year-select');
  if (annualSelect) {
    annualSelect.onchange = () => {
      annualYear = Number(annualSelect.value) || new Date().getFullYear();
      renderAnnualView();
    };
  }
  const btnPrintAnnual = document.getElementById('btn-print-annual');
  if (btnPrintAnnual) btnPrintAnnual.onclick = printAnnualPDF;

  // Eget uttag / egen F-skatt / egen insättning (EF & HB)
  ['hb-w-partner', 'hb-w-type', 'hb-w-cash', 'hb-w-amount'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', updateWithdrawalPreview);
    if (el) el.addEventListener('change', updateWithdrawalPreview);
  });

  document.getElementById('hb-withdrawal-form').onsubmit = e => {
    e.preventDefault();
    const idx = Number(document.getElementById('hb-w-partner').value) || 0;
    const partnerName = (state.company.partners[idx]?.name) || (state.company.form === 'EF' ? 'Innehavare' : `Delägare ${idx + 1}`);
    const type = document.getElementById('hb-w-type').value;
    const cashAccount = document.getElementById('hb-w-cash').value || '1930';
    const date = document.getElementById('hb-w-date').value || todayISO();
    const amount = Number(document.getElementById('hb-w-amount').value) || 0;
    const note = document.getElementById('hb-w-note').value.trim();
    if (amount <= 0) return;

    state.vouchers.push(buildPartnerTransferVoucher({
      partnerIndex: idx, partnerName, type, date, amount, note, cashAccount,
      nextNumber: state.nextVoucherNumber++
    }));
    saveState();
    document.getElementById('hb-w-amount').value = '';
    document.getElementById('hb-w-note').value = '';
    renderAll();
    const msg = type === 'tax_withdrawal' ? 'Egen F-skatt bokförd mot eget kapital!' : (type === 'deposit' ? 'Egen insättning bokförd!' : 'Eget uttag bokfört mot eget kapital!');
    toast(msg);
  };

  // Lönekalkylator & bokföring av anställd lön (inkl. OB & övertid enligt Transportavtalet)
  ['pay-gross', 'pay-tax-pct', 'pay-wage', 'pay-weekly-hours', 'pay-ob-simple', 'pay-ob-qualified', 'pay-ot-percent', 'pay-vacation-pct']
    .forEach(id => {
      const el = document.getElementById(id);
      if (el) el.oninput = updatePayrollSummary;
    });
  ['pay-name', 'pay-period'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.oninput = () => { updatePayrollSummary(); renderHourlyPayrollList(); };
  });
  // Välj anställd ur Personal → fyller namn, timlön, skatt och anställningsformens löneberäkning
  const payPick = document.getElementById('pay-employee-pick');
  if (payPick) {
    payPick.onchange = () => {
      const emp = (state.employees || []).find(e => e.id === payPick.value);
      if (emp) prefillPayrollFromEmployee(emp);
    };
  }
  // "Välj" i listan över timanställda
  const hourlyBody = document.getElementById('hourly-payroll-body');
  if (hourlyBody) {
    hourlyBody.onclick = e => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-pick-emp]') : null;
      if (!btn) return;
      const emp = (state.employees || []).find(x => x.id === btn.getAttribute('data-pick-emp'));
      if (emp) {
        prefillPayrollFromEmployee(emp);
        toast(`${emp.name} ifylld i lönepanelen – kontrollera och bokför eller exportera lönespecen.`);
      }
    };
  }
  document.getElementById('btn-print-payslip').onclick = printPayslipPDF;
  const btnExportPaySlip = document.getElementById('btn-export-payslip-app');
  if (btnExportPaySlip) btnExportPaySlip.onclick = exportPaySlipToEmployeeApp;
  document.getElementById('btn-book-payroll').onclick = () => {
    const fd = getPayrollFormData();
    if (fd.gross <= 0) { toast('Ange en bruttolön eller timlön med arbetspass.'); return; }
    const v = buildPayrollVoucher({
      employeeName: fd.name,
      period: fd.period,
      gross: fd.gross,
      taxPct: fd.taxPct,
      date: todayISO(),
      nextNumber: state.nextVoucherNumber++,
      spec: fd.spec
    });
    state.vouchers.push(v);
    saveState();
    renderAll();
    const s = fd.spec;
    let doneMsg;
    if (s && s.vacationMode === 'accrued' && s.vacationPay > 0) {
      doneMsg = `Lön bokförd (7010 / 7510) – semesterersättning ${fmtKr(s.vacationPay)} sparad som semesterlöneskuld (7090 / 2920)!`;
    } else if (s && s.vacationMode === 'paid' && s.vacationPay > 0) {
      doneMsg = `${s.hourlyModel === 'straight' ? 'Timlön' : 'Lön med OB & övertid'} + semesterersättning ${fmtKr(s.vacationPay)} utbetald och bokförd (7010 / 7082 / 7510)!`;
    } else if (s && (s.hours.obTotal > 0 || s.hours.overtime > 0)) {
      doneMsg = 'Lön med OB & övertid specad bokförd (7010 / 7510)!';
    } else {
      doneMsg = 'Lön + arbetsgivaravgift bokförd!';
    }
    toast(doneMsg);
  };

  // Inställningar
  document.getElementById('company-form').onsubmit = e => {
    e.preventDefault();
    const form = document.getElementById('set-company-form').value || 'HB';
    const industry = document.getElementById('set-industry').value || 'transport';
    const hasEmployees = document.getElementById('set-has-employees').value !== 'no';
    state.company = {
      form: ['HB', 'EF', 'AB'].includes(form) ? form : 'HB',
      industry,
      hasEmployees,
      name: document.getElementById('set-name').value.trim(),
      orgNr: document.getElementById('set-orgnr').value.trim(),
      vatNr: document.getElementById('set-vatnr').value.trim(),
      bg: document.getElementById('set-bg').value.trim(),
      swish: document.getElementById('set-swish').value.trim(),
      email: document.getElementById('set-email').value.trim(),
      address: document.getElementById('set-address').value.trim(),
      zipCity: document.getElementById('set-zipcity').value.trim(),
      partners: [
        { name: document.getElementById('set-p1-name').value.trim() || 'Delägare 1', share: Number(document.getElementById('set-p1-share').value) || 0 },
        { name: document.getElementById('set-p2-name').value.trim() || 'Delägare 2', share: Number(document.getElementById('set-p2-share').value) || 0 }
      ]
    };
    saveState();
    renderAll();
    toast('Bolagsinställningar sparade!');
  };

  // Backup av ekonomisystemet
  document.getElementById('btn-backup-export').onclick = () => {
    const fileName = `tidsrapport-ekonomi-backup-${todayISO()}.json`;
    const jsonText = JSON.stringify(state, null, 2);
    downloadTextFile(jsonText, fileName, 'application/json');
    writeFileToCompanySubfolder('Backuper', fileName, jsonText);
    toast(getCompanyFolderHandle() ? 'Ekonomibackup nedladdad och sparad i Backuper/!' : 'Ekonomibackup nedladdad!');
  };

  // Övergripande företagsmapp (hela verksamheten)
  onCompanyFolderChange(() => renderCompanyFolderUI());
  const linkExistingCompanyFolder = async () => {
    const status = getCompanyFolderStatus();
    if (!status.supported) {
      toast('Den här webbläsaren kan inte koppla mappar för skrivning (använd Chrome, Chromium, Edge eller Brave på datorn).');
      return;
    }
    try {
      if (status.pending && !status.connected) {
        const ok = await reactivateCompanyFolder();
        if (ok) {
          const counts = await ensureAllCompanySubfolders(companyEmployeeFolderNames());
          toast(`Återaktiverade företagsmappen "${getCompanyFolderHandle().name}" (${counts.subfolders} verksamhetsmappar, ${counts.employees} personalmappar).`);
          return;
        }
      }
      const res = await pickCompanyFolder({ employeeNames: companyEmployeeFolderNames() });
      toast(`Kopplade företagsmappen "${res.handle.name}" (${res.subfolders} verksamhetsmappar, ${res.employees} personalmappar).`);
    } catch (err) {
      if (err?.name !== 'AbortError') toast('Kunde inte koppla företagsmapp: ' + err.message);
    }
  };
  const cfLinkBtn = document.getElementById('btn-company-folder-link');
  if (cfLinkBtn) cfLinkBtn.onclick = linkExistingCompanyFolder;

  const cfCreateBtn = document.getElementById('btn-company-folder-create');
  if (cfCreateBtn) {
    cfCreateBtn.onclick = async () => {
      const status = getCompanyFolderStatus();
      if (!status.supported) {
        toast('Den här webbläsaren kan inte skapa mappar direkt (använd Chrome, Chromium, Edge eller Brave på datorn).');
        return;
      }
      const nameInput = document.getElementById('company-folder-new-name');
      const folderName = (nameInput?.value || state.company?.name || '').trim();
      if (!folderName) {
        toast('Skriv ett namn för den nya företagsmappen först.');
        if (nameInput && typeof nameInput.focus === 'function') nameInput.focus();
        return;
      }
      try {
        const res = await pickCompanyFolder({ createSubfolderName: folderName, employeeNames: companyEmployeeFolderNames() });
        toast(`Skapade företagsmappen "${res.handle.name}" med ${res.subfolders} undermappar och ${res.employees} personalmappar!`);
      } catch (err) {
        if (err?.name !== 'AbortError') toast('Kunde inte skapa företagsmapp: ' + err.message);
      }
    };
  }

  const cfEnsureBtn = document.getElementById('btn-company-folder-ensure');
  if (cfEnsureBtn) {
    cfEnsureBtn.onclick = async () => {
      if (!getCompanyFolderHandle()) return;
      const counts = await ensureAllCompanySubfolders(companyEmployeeFolderNames());
      toast(`Kontrollerade undermappar: ${counts.subfolders} verksamhetsmappar och ${counts.employees} personalmappar.`);
    };
  }

  const cfBackupBtn = document.getElementById('btn-company-folder-backup');
  if (cfBackupBtn) {
    cfBackupBtn.onclick = async () => {
      const fileName = `tidsrapport-ekonomi-backup-${todayISO()}.json`;
      const ok = await writeFileToCompanySubfolder('Backuper', fileName, JSON.stringify(state, null, 2));
      toast(ok ? `Sparade backup i Backuper/${fileName}!` : 'Kunde inte skriva backup till företagsmappen.');
    };
  }

  const cfDiscBtn = document.getElementById('btn-company-folder-disconnect');
  if (cfDiscBtn) {
    cfDiscBtn.onclick = async () => {
      await disconnectCompanyFolder();
      toast('Kopplade från företagsmappen. Dina filer på datorn finns kvar.');
    };
  }

  const sideFolderBtn = document.getElementById('btn-sidebar-link-company-folder');
  if (sideFolderBtn) {
    sideFolderBtn.onclick = () => {
      const status = getCompanyFolderStatus();
      if (status.connected) {
        switchView('settings');
      } else {
        linkExistingCompanyFolder();
      }
    };
  }
  document.getElementById('btn-backup-import').onclick = () => document.getElementById('backup-import-input').click();
  document.getElementById('backup-import-input').onchange = e => {
    const f = e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const base = defaultState();
        state = Object.assign(base, parsed);
        state.company = Object.assign(base.company, parsed.company || {});
        if (!Array.isArray(state.employees)) state.employees = [];
        saveState();
        renderAll();
        toast('Ekonomibackup inläst!');
      } catch (err) {
        toast('Kunde inte läsa backupfilen: ' + err.message);
      }
    };
    reader.readAsText(f);
    e.target.value = '';
  };
  document.getElementById('btn-reset-all').onclick = () => resetEconomyData();
  const resetSidebarBtn = document.getElementById('btn-reset-all-sidebar');
  if (resetSidebarBtn) resetSidebarBtn.onclick = () => resetEconomyData();

  initEmployeesUI({
    getState: () => state,
    saveState,
    renderAll,
    switchView,
    toast,
    downloadTextFile,
    esc,
    todayISO,
    updatePayrollSummary,
    prefillPayrollFromEmployee
  });
  initCustomersUI({
    getState: () => state,
    saveState,
    renderAll,
    switchView,
    toast,
    downloadTextFile,
    esc
  });
}

function handleTidsrapportFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = parseTidsrapportBackup(reader.result);
      // Slå ihop utan dubbletter på id
      const existingExpIds = new Set(state.importedExpenses.map(e => e.id));
      let addedE = 0, updatedE = 0, addedX = 0;

      // Kundernas timpris, OB-priser och övertidsinställningar följer med från Tidsrapport.
      // Finns kunden redan uppdateras inställningarna med de senaste från backupen.
      parsed.customers.forEach(c => {
        const existing = state.customers.find(x => x.id === c.id) || state.customers.find(x => x.name === c.name);
        if (existing) Object.assign(existing, c, { id: existing.id });
        else state.customers.push(c);
      });
      parsed.entries.forEach(e => {
        const idx = state.importedEntries.findIndex(x => x.id === e.id);
        if (idx === -1) { state.importedEntries.push(e); addedE++; return; }
        // Ofakturerade pass räknas om med de senaste OB-priserna/övertidsinställningarna
        const prev = state.importedEntries[idx];
        if (!prev.invoiced) {
          state.importedEntries[idx] = { ...prev, ...e, invoiced: false };
          updatedE++;
        }
      });
      parsed.expenses.forEach(x => {
        if (!existingExpIds.has(x.id)) { state.importedExpenses.push(x); addedX++; }
      });

      saveState();
      renderAll();
      toast(`Importerade ${addedE} pass${updatedE ? `, uppdaterade ${updatedE}` : ''} och ${addedX} utlägg från Tidsrapport!`);
    } catch (err) {
      toast('Importfel: ' + err.message);
    }
  };
  reader.readAsText(file);
}

bindEvents();
renderAll();
