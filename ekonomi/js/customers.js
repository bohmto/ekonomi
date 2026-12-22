// Kunder & prislistor: kundregister med timpris, OB- och övertidspriser.
// Kunderna ligger i state.customers i samma format som Tidsrapport-appen
// (se normalizeTidsrapportCustomer i import.js) så att kunder från
// Tidsrapport-importen, företagets OB-beräkning och personalappen fungerar ihop.
// Härifrån kan kundlistan även exporteras som "personalinställningar" till
// den anställdas app (samma filformat som arbetsgivarens Tidsrapport-app).
import { normalizeTidsrapportCustomer } from './import.js';
import { getTidsrapportObRates, getTidsrapportOvertimeRate } from './tidsrapport-ob.js';
import { writeFileToCompanySubfolder } from './company-folder.js';

export const EMPLOYER_SETTINGS_TYPE = 'tidsrapport_employer_settings';
export const EMPLOYER_SETTINGS_VERSION = '1.0';

let ctx = null;
let editingCustomerId = null;

/* ==================== HJÄLPARE ==================== */

function fmtNum(n) {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return v.toLocaleString('sv-SE', { maximumFractionDigits: 2 });
}

function fmtPrice(n) {
  return `${fmtNum(n)} kr/h`;
}

function fmtFactor(n) {
  return `${fmtNum(n)}×`;
}

function getCustomers() {
  const st = ctx.getState();
  if (!Array.isArray(st.customers)) st.customers = [];
  return st.customers;
}

function customerNotes(c) {
  return String((c && c.notes) || '').trim();
}

function describeRate(type, value, fixedLabel = 'fast') {
  if (type === 'addon') return `timpriset + ${fmtNum(value)} kr/h`;
  if (type === 'fixed_rate') return `${fixedLabel} ${fmtNum(value)} kr/h`;
  return `${fmtFactor(value)} av timpriset`;
}

/**
 * Kundens prislista: timpris + OB- och övertidspriser räknade till kronor per timme
 * med exakt samma regler som Tidsrapport-importen (tidsrapport-ob.js).
 */
export function buildCustomerPriceList(customer) {
  const c = normalizeTidsrapportCustomer(customer || {});
  const base = Number(c.hourly_rate) || 0;
  const { weekdayObRate, weekendObRate } = getTidsrapportObRates(c);
  const rows = [{ key: 'base', label: 'Timpris', detail: 'ordinarie timpris', rate: base }];

  if (c.ob_enabled) {
    rows.push({
      key: 'ob',
      label: 'Vardags-OB',
      detail: `${c.ob_start_time}–${c.ob_end_time} · ${describeRate(c.ob_rate_type, c.ob_rate_value)}`,
      rate: weekdayObRate
    });
    if (c.ob_weekend_enabled) {
      const period = c.ob_weekend_allday
        ? `hela dygnet, fre ${c.ob_weekend_friday_start}–mån ${c.ob_weekend_sunday_end}`
        : `${c.ob_weekend_start_time}–${c.ob_weekend_end_time} (fre ${c.ob_weekend_friday_start}–sön ${c.ob_weekend_sunday_end})`;
      rows.push({
        key: 'weekendOb',
        label: 'Helg-OB',
        detail: `${period} · ${describeRate(c.ob_weekend_rate_type, c.ob_weekend_rate_value)}`,
        rate: weekendObRate
      });
    }
  }

  if (c.ot_enabled) {
    rows.push({
      key: 'ot',
      label: 'Övertid',
      detail: `${describeRate(c.ot_rate_type, c.ot_simple_value)} · månadstak ${fmtNum(c.ot_monthly_cap)} h`,
      rate: getTidsrapportOvertimeRate(base, c, false)
    });
    rows.push({
      key: 'otQual',
      label: 'Kvalificerad övertid',
      detail: describeRate(c.ot_rate_type, c.ot_qual_value),
      rate: getTidsrapportOvertimeRate(base, c, true)
    });
  }

  return rows;
}

function priceListTableHtml(customer, esc) {
  const rows = buildCustomerPriceList(customer);
  const body = rows.map(r => `
    <tr>
      <td><strong>${esc(r.label)}</strong><div class="price-detail">${esc(r.detail)}</div></td>
      <td class="price-amount">${esc(fmtPrice(r.rate))}</td>
    </tr>`).join('');
  return `<table class="price-list"><tbody>${body}</tbody></table>`;
}

/* ==================== VYN KUNDER & PRISLISTOR ==================== */

function customerCardHtml(raw, esc) {
  const c = normalizeTidsrapportCustomer(raw);
  const badges = [
    c.ob_enabled ? '<span class="badge badge-sent">OB</span>' : '',
    c.ot_enabled ? '<span class="badge badge-sent">Övertid</span>' : '',
    !c.ob_enabled && !c.ot_enabled ? '<span class="badge badge-draft">Bara timpris</span>' : ''
  ].join('');
  const contact = [c.orgNr, c.email, c.address].filter(Boolean).map(esc).join(' · ');
  const notes = customerNotes(raw);
  const id = String(c.id || '');
  return `
    <div class="customer-card" data-customer-id="${esc(id)}">
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
        <strong>${esc(c.name)}</strong>
        <span style="display:flex; gap:4px; flex-wrap:wrap;">${badges}</span>
      </div>
      ${contact ? `<div style="font-size:12px; color:var(--text-muted);">${contact}</div>` : ''}
      ${priceListTableHtml(c, esc)}
      ${notes ? `<div style="font-size:12px; color:var(--text-muted); margin-top:6px;">📝 ${esc(notes)}</div>` : ''}
      <div style="display:flex; gap:6px; margin-top:8px; justify-content:flex-end;">
        <button type="button" class="btn btn-secondary btn-sm" data-edit-customer="${esc(id)}">✏️ Redigera</button>
        <button type="button" class="btn btn-danger btn-sm" data-delete-customer="${esc(id)}">🗑️ Ta bort</button>
      </div>
    </div>`;
}

export function renderCustomersView() {
  if (!ctx) return;
  const customers = getCustomers();
  const esc = ctx.esc;

  const countEl = document.getElementById('customer-count-label');
  if (countEl) countEl.textContent = `${customers.length} kund${customers.length === 1 ? '' : 'er'}`;

  const listEl = document.getElementById('customer-list');
  if (listEl) {
    listEl.innerHTML = customers.length === 0
      ? '<div class="empty-state" style="grid-column:1 / -1;">Inga kunder i registret ännu. Kunder följer med när du importerar en Tidsrapport-backup under <strong>Tidsrapport-import</strong>, eller så lägger du upp en med <strong>+ Ny kund</strong>.</div>'
      : customers.map(c => customerCardHtml(c, esc)).join('');
  }

  // Förslag till kundnamn i fakturamodalen
  const dl = document.getElementById('inv-customer-list');
  if (dl) dl.innerHTML = customers.map(c => `<option value="${esc(c.name)}"></option>`).join('');

  const exportInfo = document.getElementById('customer-export-info');
  if (exportInfo) {
    exportInfo.textContent = customers.length
      ? `${customers.length} kund${customers.length === 1 ? '' : 'er'} följer med i filen`
      : 'Inga kunder i registret ännu';
  }
}

/* ==================== MODAL: NY / REDIGERA KUND ==================== */

function setVal(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = value ?? '';
}

function setChecked(id, value) {
  const el = document.getElementById(id);
  if (el) el.checked = !!value;
}

function numVal(id, fallback) {
  const el = document.getElementById(id);
  const v = parseFloat(el ? el.value : '');
  return Number.isFinite(v) ? v : fallback;
}

/** Etiketter och på/av-känsla för prislistefälten utifrån valda pristyper. */
function syncCustomerFormFields() {
  const obOn = !!document.getElementById('cust-ob-enabled')?.checked;
  const obType = document.getElementById('cust-ob-type')?.value || 'multiplier';
  const weekendOn = obOn && !!document.getElementById('cust-ob-weekend-enabled')?.checked;
  const weekendType = document.getElementById('cust-ob-weekend-type')?.value || 'multiplier';
  const weekendAllday = !!document.getElementById('cust-ob-weekend-allday')?.checked;
  const otOn = !!document.getElementById('cust-ot-enabled')?.checked;
  const otType = document.getElementById('cust-ot-type')?.value || 'multiplier';

  const enable = (id, on) => { const el = document.getElementById(id); if (el) el.disabled = !on; };

  ['cust-ob-start', 'cust-ob-end', 'cust-ob-type', 'cust-ob-value'].forEach(id => enable(id, obOn));
  ['cust-ob-weekend-enabled', 'cust-ob-weekend-friday-start', 'cust-ob-weekend-sunday-end'].forEach(id => enable(id, obOn));
  ['cust-ob-weekend-allday', 'cust-ob-weekend-type', 'cust-ob-weekend-value'].forEach(id => enable(id, weekendOn));
  ['cust-ob-weekend-start', 'cust-ob-weekend-end'].forEach(id => enable(id, weekendOn && !weekendAllday));
  ['cust-ot-cap', 'cust-ot-type', 'cust-ot-simple', 'cust-ot-qual'].forEach(id => enable(id, otOn));

  const setLabel = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  setLabel('cust-ob-value-label', obType === 'addon' ? 'OB-tillägg (kr/h)' : 'OB-faktor (× timpriset)');
  setLabel('cust-ob-weekend-value-label', weekendType === 'addon' ? 'Helg-OB-tillägg (kr/h)' : 'Helg-OB-faktor (× timpriset)');
  if (otType === 'multiplier') {
    setLabel('cust-ot-simple-label', 'Övertidsfaktor (× timpriset)');
    setLabel('cust-ot-qual-label', 'Kvalificerad övertidsfaktor (× timpriset)');
  } else if (otType === 'addon') {
    setLabel('cust-ot-simple-label', 'Tillägg enkel övertid (kr/h)');
    setLabel('cust-ot-qual-label', 'Tillägg kvalificerad övertid (kr/h)');
  } else {
    setLabel('cust-ot-simple-label', 'Fast timlön enkel övertid (kr/h)');
    setLabel('cust-ot-qual-label', 'Fast timlön kvalificerad övertid (kr/h)');
  }

  updateCustomerPricePreview();
}

function updateCustomerPricePreview() {
  const el = document.getElementById('cust-price-preview');
  if (!el || !ctx) return;
  const esc = ctx.esc;
  el.innerHTML = `
    <div style="font-size:12.5px; font-weight:600; margin-bottom:4px; color:var(--text-muted);">Prislista som den anställda och faktureringen ser den</div>
    ${priceListTableHtml(readCustomerForm(), esc)}`;
}

function customerFormValues(c = null) {
  const norm = normalizeTidsrapportCustomer(c || {});
  return {
    'cust-id': c?.id || '',
    'cust-name': norm.name === 'Namnlös kund' ? '' : norm.name,
    'cust-rate': norm.hourly_rate || '',
    'cust-orgnr': norm.orgNr || '',
    'cust-email': norm.email || '',
    'cust-address': norm.address || '',
    'cust-notes': customerNotes(c),
    'cust-ob-start': norm.ob_start_time,
    'cust-ob-end': norm.ob_end_time,
    'cust-ob-type': norm.ob_rate_type,
    'cust-ob-value': norm.ob_rate_value,
    'cust-ob-weekend-friday-start': norm.ob_weekend_friday_start,
    // Time-fältet klarar inte 24:00 – visa midnatt som 00:00 (samma värde på sluttiden)
    'cust-ob-weekend-sunday-end': norm.ob_weekend_sunday_end === '24:00' ? '00:00' : norm.ob_weekend_sunday_end,
    'cust-ob-weekend-start': norm.ob_weekend_start_time,
    'cust-ob-weekend-end': norm.ob_weekend_end_time,
    'cust-ob-weekend-type': norm.ob_weekend_rate_type,
    'cust-ob-weekend-value': norm.ob_weekend_rate_value,
    'cust-ot-cap': norm.ot_monthly_cap,
    'cust-ot-type': norm.ot_rate_type,
    'cust-ot-simple': norm.ot_simple_value,
    'cust-ot-qual': norm.ot_qual_value
  };
}

function openCustomerModal(customer = null) {
  editingCustomerId = customer?.id || null;
  document.getElementById('customer-modal-title').textContent = customer ? `Redigera ${customer.name}` : 'Ny kund';
  const values = customerFormValues(customer);
  Object.entries(values).forEach(([id, v]) => setVal(id, v));
  const norm = normalizeTidsrapportCustomer(customer || {});
  setChecked('cust-ob-enabled', customer ? norm.ob_enabled : false);
  setChecked('cust-ob-weekend-enabled', customer ? norm.ob_weekend_enabled : false);
  setChecked('cust-ob-weekend-allday', customer ? norm.ob_weekend_allday : true);
  setChecked('cust-ot-enabled', customer ? norm.ot_enabled : false);
  const delBtn = document.getElementById('btn-delete-customer');
  if (delBtn) delBtn.style.display = customer ? '' : 'none';
  syncCustomerFormFields();
  document.getElementById('customer-modal').showModal();
}

function closeCustomerModal() {
  const modal = document.getElementById('customer-modal');
  if (modal && typeof modal.close === 'function') modal.close();
  editingCustomerId = null;
}

/** Läser modalens fält till ett kundobjekt i Tidsrapport-format. */
function readCustomerForm() {
  const raw = {
    id: document.getElementById('cust-id')?.value || '',
    name: String(document.getElementById('cust-name')?.value || '').trim(),
    hourly_rate: Math.max(0, numVal('cust-rate', 0)),
    orgNr: String(document.getElementById('cust-orgnr')?.value || '').trim(),
    email: String(document.getElementById('cust-email')?.value || '').trim(),
    address: String(document.getElementById('cust-address')?.value || '').trim(),
    notes: String(document.getElementById('cust-notes')?.value || '').trim(),
    ob_enabled: !!document.getElementById('cust-ob-enabled')?.checked,
    ob_start_time: document.getElementById('cust-ob-start')?.value || '18:00',
    ob_end_time: document.getElementById('cust-ob-end')?.value || '06:00',
    ob_rate_type: document.getElementById('cust-ob-type')?.value || 'multiplier',
    ob_rate_value: Math.max(0, numVal('cust-ob-value', 1.5)),
    ob_weekend_enabled: !!document.getElementById('cust-ob-weekend-enabled')?.checked,
    ob_weekend_allday: !!document.getElementById('cust-ob-weekend-allday')?.checked,
    ob_weekend_friday_start: document.getElementById('cust-ob-weekend-friday-start')?.value || '21:00',
    ob_weekend_sunday_end: document.getElementById('cust-ob-weekend-sunday-end')?.value || '24:00',
    ob_weekend_start_time: document.getElementById('cust-ob-weekend-start')?.value || '00:00',
    ob_weekend_end_time: document.getElementById('cust-ob-weekend-end')?.value || '23:59',
    ob_weekend_rate_type: document.getElementById('cust-ob-weekend-type')?.value || 'multiplier',
    ob_weekend_rate_value: Math.max(0, numVal('cust-ob-weekend-value', 2.0)),
    ot_enabled: !!document.getElementById('cust-ot-enabled')?.checked,
    ot_monthly_cap: Math.max(0, numVal('cust-ot-cap', 160)),
    ot_rate_type: document.getElementById('cust-ot-type')?.value || 'multiplier',
    ot_simple_value: Math.max(0, numVal('cust-ot-simple', 1.5)),
    ot_qual_value: Math.max(0, numVal('cust-ot-qual', 2.0))
  };
  // normalizeTidsrapportCustomer behåller bara pris- och kontaktfälten – anteckningarna läggs till här.
  return { ...normalizeTidsrapportCustomer(raw), notes: raw.notes };
}

function uniqueCustomerId(name, customers) {
  const slug = String(name || 'kund').toLowerCase()
    .replace(/[åä]/g, 'a').replace(/ö/g, 'o')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'kund';
  let id = `k_${slug}`;
  let i = 2;
  while (customers.some(c => c.id === id)) id = `k_${slug}-${i++}`;
  return id;
}

function saveCustomerFromForm() {
  const customers = getCustomers();
  const data = readCustomerForm();
  if (!data.name) {
    ctx.toast('Ange ett kundnamn.');
    return;
  }
  if (editingCustomerId) {
    const existing = customers.find(c => c.id === editingCustomerId);
    if (existing) {
      // Behåll id och eventuella extra fält som Tidsrapport lagt till på kunden.
      Object.assign(existing, data, { id: existing.id, notes: data.notes });
      ctx.saveState();
      ctx.renderAll();
      closeCustomerModal();
      ctx.toast(`Kunden ${existing.name} uppdaterad i kundregistret.`);
      return;
    }
  }
  const id = uniqueCustomerId(data.name, customers);
  customers.push({ ...data, id });
  ctx.saveState();
  ctx.renderAll();
  closeCustomerModal();
  ctx.toast(`Kunden ${data.name} tillagd i kundregistret (${fmtPrice(data.hourly_rate)}).`);
}

function deleteCustomer(id) {
  const customers = getCustomers();
  const idx = customers.findIndex(c => c.id === id);
  if (idx === -1) return;
  const name = customers[idx].name;
  if (typeof confirm === 'function' && !confirm(`Ta bort kunden "${name}" ur kundregistret?\n\nRedan importerade pass, fakturor och bokföring påverkas inte.`)) return;
  customers.splice(idx, 1);
  ctx.saveState();
  ctx.renderAll();
  closeCustomerModal();
  ctx.toast(`Kunden ${name} togs bort ur kundregistret.`);
}

/* ==================== EXPORT TILL DEN ANSTÄLLDAS APP ==================== */

/**
 * Personalinställningar till personalappen "Tidsrapport – Anställd":
 * företagsuppgifter + kundlistan med OB- och övertidspriser.
 * Samma format som pwa/index.html (buildEmployerSettingsObject) och läses in med
 * applyEmployerSettings() i pwa/anstalld/. Inga pass, utlägg eller löneuppgifter följer med.
 */
export function buildEmployerSettingsObject(st) {
  const company = (st && st.company) || {};
  return {
    type: EMPLOYER_SETTINGS_TYPE,
    version: EMPLOYER_SETTINGS_VERSION,
    exportDate: new Date().toISOString(),
    employer: {
      name: company.name || '',
      orgNr: company.orgNr || '',
      email: company.email || '',
      phone: company.phone || '',
      code: ''
    },
    customers: (Array.isArray(st && st.customers) ? st.customers : []).map(c => ({
      ...c,
      ...normalizeTidsrapportCustomer(c),
      notes: customerNotes(c)
    }))
  };
}

export function exportEmployerSettingsToEmployee() {
  if (!ctx) return null;
  const st = ctx.getState();
  const customers = getCustomers();
  if (customers.length === 0) {
    ctx.toast('Inga kunder att exportera ännu – lägg upp eller importera kunder först.');
    return null;
  }
  const obj = buildEmployerSettingsObject(st);
  const safeName = String(obj.employer.name || 'arbetsgivare').toLowerCase()
    .replace(/[åä]/g, 'a').replace(/ö/g, 'o')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'arbetsgivare';
  const fileName = `personalinstallningar_${safeName}.json`;
  const jsonText = JSON.stringify(obj, null, 2);
  ctx.downloadTextFile(jsonText, fileName, 'application/json');
  writeFileToCompanySubfolder('Kunder', fileName, jsonText).then(saved => {
    if (saved) ctx.toast(`Exporterade ${customers.length} kund${customers.length === 1 ? '' : 'er'} till ${fileName} (kopia sparad i Kunder/).`);
  });
  ctx.toast(`Exporterade ${customers.length} kund${customers.length === 1 ? '' : 'er'} + företagsuppgifter till ${fileName}. Den anställda läser in filen under Inställningar → ”Läs in personalinställningar från arbetsgivaren”.`);
  return { fileName, count: customers.length, object: obj };
}

/* ==================== HÄNDELSER ==================== */

export function resetCustomersUI() {
  closeCustomerModal();
}

export function initCustomersUI(context) {
  ctx = context;

  document.getElementById('btn-new-customer').onclick = () => openCustomerModal();
  document.getElementById('btn-close-customer-modal').onclick = () => closeCustomerModal();
  document.getElementById('btn-cancel-customer').onclick = () => closeCustomerModal();
  document.getElementById('btn-delete-customer').onclick = () => {
    if (editingCustomerId) deleteCustomer(editingCustomerId);
  };
  document.getElementById('btn-export-employer-settings').onclick = () => exportEmployerSettingsToEmployee();

  // Kundkortens knappar (delegerat på listan)
  const listEl = document.getElementById('customer-list');
  if (listEl) {
    listEl.onclick = e => {
      const target = e.target && typeof e.target.closest === 'function' ? e.target : null;
      const editBtn = target?.closest('[data-edit-customer]');
      if (editBtn) {
        const cust = getCustomers().find(c => c.id === editBtn.getAttribute('data-edit-customer'));
        if (cust) openCustomerModal(cust);
        return;
      }
      const delBtn = target?.closest('[data-delete-customer]');
      if (delBtn) deleteCustomer(delBtn.getAttribute('data-delete-customer'));
    };
  }

  // Formuläret sparas med submit (Enter i ett fält eller "Spara kund")
  document.getElementById('customer-form').onsubmit = e => {
    e.preventDefault();
    saveCustomerFromForm();
  };

  // Live-förhandsvisning av prislistan och på/av för fälten
  ['cust-ob-enabled', 'cust-ob-type', 'cust-ob-value', 'cust-ob-start', 'cust-ob-end',
    'cust-ob-weekend-enabled', 'cust-ob-weekend-allday', 'cust-ob-weekend-start', 'cust-ob-weekend-end',
    'cust-ob-weekend-friday-start', 'cust-ob-weekend-sunday-end', 'cust-ob-weekend-type', 'cust-ob-weekend-value',
    'cust-ot-enabled', 'cust-ot-type', 'cust-ot-cap', 'cust-ot-simple', 'cust-ot-qual', 'cust-rate'
  ].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.oninput = () => syncCustomerFormFields();
    el.onchange = () => syncCustomerFormFields();
  });
}
