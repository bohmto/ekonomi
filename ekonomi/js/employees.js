// Anställda, egna personalmappar (virtuella + valfri lokal dator-mapp via File System Access API),
// hämtning av Tidsrapport-JSON per person och interaktiv kör-/schemakalender.
import { parseTidsrapportBackup } from './import.js';
import { computeEmployeeRestDays, generateEmployeeScheduleICS, getEmployeePayModel, summarizePayrollVouchers } from './accounting.js';
import {
  getCompanyFolderHandle,
  getPendingCompanyFolderHandle,
  getEmployeeDirHandle,
  ensureAllCompanySubfolders,
  pickCompanyFolder,
  reactivateCompanyFolder,
  restoreCompanyFolder,
  writeFileToEmployeeDir,
  onCompanyFolderChange
} from './company-folder.js';

const MONTHS_SV = ['Jan', 'Feb', 'Mar', 'Apr', 'Maj', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dec'];
const WEEKDAYS_SV = ['Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör', 'Sön'];

let ctx = null;
let selectedEmployeeId = null;
let calFilter = 'all'; // 'all' eller employee.id
let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth(); // 0..11

function employeeNamesList() {
  return (ctx?.getState()?.employees || []).map(emp => emp.folderName?.split('/').pop() || emp.name);
}

/** Skapar en undermapp per anställd i företagsmappen (Personal/<namn>/). Returnerar antalet. */
async function prepareLocalSubfolders() {
  if (!getCompanyFolderHandle()) return 0;
  const counts = await ensureAllCompanySubfolders(employeeNamesList());
  return counts.employees;
}

/** Återställer sparad företagsmapp vid start (utan att fråga efter ny mapp). */
async function restoreLocalRootHandle() {
  await restoreCompanyFolder();
  renderEmployeesView();
}

function slugifyFolder(name) {
  return String(name || 'Anstalld')
    .trim()
    .replace(/[åäÅÄ]/g, 'a')
    .replace(/[öÖ]/g, 'o')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'Anstalld';
}

/** Enkel kronformatering för text i personalvyn (samma format som i löneöversikten). */
function fmtKrEmployee(n) {
  return `${Math.round(Number(n) || 0).toLocaleString('sv-SE')} kr`;
}

function defaultFolderPath(name) {
  return `Personal/${slugifyFolder(name)}`;
}

function calcShiftHours(startTime, endTime, breakMin = 30) {
  if (!startTime || !endTime || !startTime.includes(':') || !endTime.includes(':')) return 0;
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  let mins = (eh * 60 + em) - (sh * 60 + sm);
  if (mins <= 0) mins += 24 * 60;
  mins = Math.max(0, mins - (Number(breakMin) || 0));
  return Math.round((mins / 60) * 100) / 100;
}

function getISOWeek(d) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toISODate(y, m, d) {
  return `${y}-${pad2(m + 1)}-${pad2(d)}`;
}

async function ensureLocalSubfolder(emp, { create = true } = {}) {
  const subName = slugifyFolder(emp.folderName?.split('/').pop() || emp.name);
  return getEmployeeDirHandle(subName, { create });
}

/**
 * Lägger en lönespecifikation (från ekonomisystemet) i den anställdes undermapp under
 * företagsmappen (Personal/<namn>/) och antecknar den på den anställde.
 * Returnerar true om filen skrevs. Den anställde läser själv in filen i personalappens Lön-flik.
 */
export async function writePaySlipToEmployeeFolder(slip, fileName) {
  const state = ctx?.getState?.();
  const name = String(slip?.employee?.name || '').trim().toLowerCase();
  if (!state || !name || !Array.isArray(state.employees)) return false;
  const emp = state.employees.find(e => String(e.name || '').trim().toLowerCase() === name);
  if (!emp) return false;

  if (!Array.isArray(emp.paySlips)) emp.paySlips = [];
  const record = { name: fileName, period: slip.period || '', exportedAt: (slip.exportedAt || '').slice(0, 10) };
  emp.paySlips = emp.paySlips.filter(p => p.name !== fileName);
  emp.paySlips.unshift(record);

  if (!getCompanyFolderHandle()) return false;
  const subName = slugifyFolder(emp.folderName?.split('/').pop() || emp.name);
  return writeFileToEmployeeDir(subName, fileName, JSON.stringify(slip, null, 2));
}

function importTidsrapportJsonForEmployee(emp, jsonText, fileName) {
  const state = ctx.getState();
  const parsed = parseTidsrapportBackup(jsonText);
  if (!Array.isArray(emp.shifts)) emp.shifts = [];
  if (!Array.isArray(emp.files)) emp.files = [];

  const existingShiftKeys = new Set(emp.shifts.map(s => `${s.date}|${s.startTime}|${s.endTime}|${s.source}`));
  let addedShifts = 0;

  parsed.entries.forEach((e, idx) => {
    const startTime = e.startTime || '07:00';
    const endTime = e.endTime || '16:00';
    const key = `${e.date}|${startTime}|${endTime}|imported`;
    if (existingShiftKeys.has(key)) return;
    existingShiftKeys.add(key);
    // Rast och raster följer med från Tidsrapport-passet så att OB-beräkningen i lönen
    // (automatiskt utifrån arbetade timmar) stämmer med hur passet faktiskt såg ut.
    const breakMin = Number.isFinite(Number(e.breakMin)) ? Number(e.breakMin) : 30;
    emp.shifts.push({
      id: `imp_${emp.id}_${e.id || idx}_${Date.now()}`,
      date: e.date,
      startTime,
      endTime,
      breakMin,
      breaks: Array.isArray(e.breaks) ? e.breaks : [],
      hours: Number(e.hours) || calcShiftHours(startTime, endTime, breakMin),
      customerName: e.customerName || '',
      project: e.project || '',
      note: e.desc || '',
      source: 'imported',
      status: 'work'
    });
    addedShifts++;
  });

  // Lägg även in i huvudimporten för fakturering om de saknas där
  const existingEntryIds = new Set(state.importedEntries.map(x => x.id));
  parsed.customers.forEach(c => {
    const existing = state.customers.find(x => x.id === c.id) || state.customers.find(x => x.name === c.name);
    if (existing) Object.assign(existing, c, { id: existing.id });
    else state.customers.push(c);
  });
  parsed.entries.forEach(e => {
    const tagId = `${emp.id}_${e.id}`;
    if (!existingEntryIds.has(e.id) && !existingEntryIds.has(tagId)) {
      state.importedEntries.push({
        ...e,
        id: tagId,
        desc: `[${emp.name}] ${e.desc || ''}`.trim()
      });
    }
  });

  emp.files.unshift({
    name: fileName || 'tidrapport.json',
    importedAt: ctx.todayISO(),
    count: addedShifts
  });

  // Hoppa kalendern till senaste importerade passets månad om det finns pass
  if (parsed.entries.length > 0) {
    const latest = parsed.entries.map(e => e.date).filter(Boolean).sort().pop();
    if (latest && /^\d{4}-\d{2}/.test(latest)) {
      calYear = Number(latest.slice(0, 4));
      calMonth = Number(latest.slice(5, 7)) - 1;
    }
  }

  return addedShifts;
}

/* ==================== RENDERING ==================== */
export function renderEmployeesView() {
  if (!ctx) return;
  const state = ctx.getState();
  const employees = Array.isArray(state.employees) ? state.employees : [];
  const esc = ctx.esc;

  // Om vald anställd inte längre finns
  if (selectedEmployeeId && !employees.some(e => e.id === selectedEmployeeId)) {
    selectedEmployeeId = employees[0]?.id || null;
  }

  // Företagsmapp / lokal mapp-status
  const activeRoot = getCompanyFolderHandle();
  const pendingRoot = getPendingCompanyFolderHandle();
  const localBanner = document.getElementById('local-dir-status');
  if (localBanner) {
    if (activeRoot) {
      localBanner.style.display = 'block';
      localBanner.innerHTML = `📁 <strong>Kopplad företagsmapp:</strong> <code>${esc(activeRoot.name)}</code> — personalens undermappar skapas under <code>Personal/</code>. Är det en Google Drive-mapp (via Drive i datorn) synkas den automatiskt.`;
    } else if (pendingRoot) {
      localBanner.style.display = 'block';
      localBanner.innerHTML = `📁 <strong>Sparad företagsmapp:</strong> <code>${esc(pendingRoot.name)}</code> — klicka på <strong>Återaktivera mapp</strong> och tillåt åtkomst för att använda den igen.`;
    } else {
      localBanner.style.display = 'none';
    }
    const linkBtn = document.getElementById('btn-link-local-dir');
    if (linkBtn) {
      linkBtn.textContent = pendingRoot && !activeRoot ? '📁 Återaktivera mapp' : '📁 Koppla företagsmapp';
      linkBtn.title = 'Kopplar en gemensam företagsmapp med undermapparna Personal, Kunder, Fakturor, Bokforing, Backuper och Tidrapporter (Chrome/Chromium/Edge/Brave).';
    }
  }

  const countEl = document.getElementById('emp-count-label');
  if (countEl) countEl.textContent = `${employees.length} anställd${employees.length === 1 ? '' : 'a'}`;

  // Personalmappar
  const foldersWrap = document.getElementById('emp-folders-wrap');
  const ymPrefix = `${calYear}-${pad2(calMonth + 1)}`;

  if (employees.length === 0) {
    foldersWrap.innerHTML = `<div class="empty-state" style="grid-column:1 / -1;">Inga anställda tillagda ännu. Klicka på <strong>+ Lägg till anställd</strong> för att skapa första personalmappen, eller ladda exempeldata i sidomenyn.</div>`;
  } else {
    foldersWrap.innerHTML = employees.map(emp => {
      const shifts = Array.isArray(emp.shifts) ? emp.shifts : [];
      const monthShifts = shifts.filter(s => (s.date || '').startsWith(ymPrefix) && s.status === 'work');
      const workedH = monthShifts.filter(s => s.source === 'imported').reduce((sum, s) => sum + (Number(s.hours) || 0), 0);
      const plannedH = monthShifts.filter(s => s.source !== 'imported').reduce((sum, s) => sum + (Number(s.hours) || 0), 0);
      const fileCount = (emp.files || []).length;
      const active = emp.id === selectedEmployeeId ? 'active' : '';
      const payModel = getEmployeePayModel(emp);
      const payBadge = payModel.type === 'hourly'
        ? `<span class="badge badge-sent" title="Timanställd – lön per arbetad timme${payModel.obOvertime ? ' med OB & övertid' : ', ingen OB eller övertid'}">⏱️ Timanställd${payModel.obOvertime ? ' + OB' : ''}</span>`
        : '<span class="badge badge-draft">Tillsvidare</span>';
      return `
        <div class="emp-folder-card ${active}" data-emp-select="${esc(emp.id)}">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <strong style="display:flex; align-items:center; gap:6px;">
              <span style="display:inline-block; width:10px; height:10px; border-radius:999px; background:${esc(emp.color || '#1d4ed8')};"></span>
              📁 ${esc(emp.name)}
            </strong>
            <span style="display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end;">${payBadge}<span class="badge badge-draft">${fileCount} fil${fileCount === 1 ? '' : 'er'}</span></span>
          </div>
          <div class="emp-folder-path">${esc(emp.folderName || defaultFolderPath(emp.name))}</div>
          <div style="font-size:12px; color:var(--text-muted); margin-top:4px;">
            ${esc(emp.role || 'Anställd')} · ${MONTHS_SV[calMonth]}: <strong>${workedH.toFixed(1)}h</strong> kört, <strong>${plannedH.toFixed(1)}h</strong> planerat
          </div>
        </div>
      `;
    }).join('');
  }

  // Detaljkort för vald personalmapp
  const detailCard = document.getElementById('emp-selected-folder-card');
  const selectedEmp = employees.find(e => e.id === selectedEmployeeId);
  if (!selectedEmp) {
    detailCard.style.display = 'none';
  } else {
    detailCard.style.display = 'block';
    document.getElementById('emp-folder-title').textContent = `📁 ${selectedEmp.folderName || defaultFolderPath(selectedEmp.name)} — ${selectedEmp.name}`;
    const selPayModel = getEmployeePayModel(selectedEmp);
    const wageText = selectedEmp.hourlyWage
      ? (selPayModel.type === 'hourly'
        ? `${selectedEmp.hourlyWage} kr/h (${selPayModel.obOvertime ? 'OB & övertid enligt Transportavtalet' : 'bara timlön, ingen OB/övertid'})`
        : `${selectedEmp.hourlyWage} kr/h`)
      : null;
    // Semesterersättning: timanställda får den utbetald varje månad, tillsvidare sparar den.
    // Den sparade delen läses från bokförda lönebesked (state.vouchers) så att den alltid stämmer med bokföringen.
    let vacationText = 'Semesterersättning betalas ut månadsvis';
    if (selPayModel.type !== 'hourly') {
      const payrollSummary = summarizePayrollVouchers(state.vouchers || []);
      const empPay = payrollSummary.employees.find(e => e.name === selectedEmp.name);
      const saved = empPay ? Number(empPay.vacationAccrued) || 0 : 0;
      const savedFee = empPay ? Number(empPay.vacationEmployerFee) || 0 : 0;
      vacationText = saved > 0
        ? `Sparad semesterersättning: ${fmtKrEmployee(saved)} (+ arbetsgivaravgift ${fmtKrEmployee(savedFee)})`
        : 'Semesterersättning sparas som semesterlöneskuld vid lön';
    }
    document.getElementById('emp-folder-meta').textContent = [
      selectedEmp.role,
      selPayModel.label,
      wageText,
      vacationText,
      selectedEmp.email,
      selectedEmp.phone
    ].filter(Boolean).join(' · ');

    const syncLocalBtn = document.getElementById('btn-emp-sync-local');
    if (syncLocalBtn) syncLocalBtn.style.display = getCompanyFolderHandle() ? 'inline-flex' : 'none';

    const files = Array.isArray(selectedEmp.files) ? selectedEmp.files : [];
    const paySlips = Array.isArray(selectedEmp.paySlips) ? selectedEmp.paySlips : [];
    const filesEl = document.getElementById('emp-folder-files');
    const paySlipsHtml = paySlips.length > 0
      ? `
        <div style="font-weight:600; margin:10px 0 6px; font-size:12.5px; color:var(--text-muted);">Lönespecifikationer till personalappen:</div>
        <div style="display:flex; flex-wrap:wrap; gap:8px;">
          ${paySlips.map(p => `<span class="badge badge-sent">🧾 ${esc(p.name)} (period ${esc(p.period || '—')}, ${esc(p.exportedAt || '')})</span>`).join('')}
        </div>
      `
      : '';
    if (files.length === 0 && paySlips.length === 0) {
      filesEl.innerHTML = `<div style="color:var(--text-muted);">Mappen är tom. Klicka på <strong>📥 Hämta tidrapport (.json)</strong> för att läsa in ${esc(selectedEmp.name)}s tidrapport-fil hit.</div>`;
    } else {
      filesEl.innerHTML = `
        ${files.length > 0 ? `
        <div style="font-weight:600; margin-bottom:6px; font-size:12.5px; color:var(--text-muted);">Tidrapporter i mappen:</div>
        <div style="display:flex; flex-wrap:wrap; gap:8px;">
          ${files.map(f => `<span class="badge badge-sent">📄 ${esc(f.name)} (${esc(f.importedAt)}, +${f.count} pass)</span>`).join('')}
        </div>` : ''}
        ${paySlipsHtml}
      `;
    }
  }

  // Kalenderfilter
  const filterSel = document.getElementById('emp-cal-filter');
  filterSel.innerHTML = `<option value="all">Alla anställda (${employees.length})</option>` +
    employees.map(e => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('');
  if (calFilter !== 'all' && !employees.some(e => e.id === calFilter)) calFilter = 'all';
  filterSel.value = calFilter;

  renderCalendarGrid(employees);
}

function renderCalendarGrid(employees) {
  const esc = ctx.esc;
  const grid = document.getElementById('emp-calendar-grid');
  document.getElementById('emp-cal-title').textContent = `${MONTHS_SV[calMonth]} ${calYear}`;

  const firstDay = new Date(calYear, calMonth, 1);
  const startOffset = (firstDay.getDay() + 6) % 7; // 0 = mån
  const gridStart = new Date(calYear, calMonth, 1 - startOffset);
  const todayStr = ctx.todayISO();

  const visibleEmployees = calFilter === 'all'
    ? employees
    : employees.filter(e => e.id === calFilter);

  // Beräkna vilodagar när en enskild anställd är vald
  const restMap = (calFilter !== 'all' && visibleEmployees[0])
    ? computeEmployeeRestDays(visibleEmployees[0].shifts || [])
    : {};

  // Samla pass per datum
  const shiftsByDate = new Map();
  visibleEmployees.forEach(emp => {
    (emp.shifts || []).forEach(s => {
      if (!s.date) return;
      if (!shiftsByDate.has(s.date)) shiftsByDate.set(s.date, []);
      shiftsByDate.get(s.date).push({ emp, shift: s });
    });
  });

  let html = `<div class="ek-cal-head">V</div>` +
    WEEKDAYS_SV.map(w => `<div class="ek-cal-head">${w}</div>`).join('');

  for (let row = 0; row < 6; row++) {
    const rowStart = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + row * 7);
    if (row === 5 && rowStart.getMonth() !== calMonth) break;
    html += `<div class="ek-cal-week">${getISOWeek(rowStart)}</div>`;

    for (let col = 0; col < 7; col++) {
      const cellDate = new Date(rowStart.getFullYear(), rowStart.getMonth(), rowStart.getDate() + col);
      const dStr = toISODate(cellDate.getFullYear(), cellDate.getMonth(), cellDate.getDate());
      const isOther = cellDate.getMonth() !== calMonth;
      const isToday = dStr === todayStr;
      const rest = restMap[dStr];
      const dayItems = shiftsByDate.get(dStr) || [];

      const classes = ['ek-cal-cell'];
      if (isOther) classes.push('other-month');
      if (isToday) classes.push('today');
      if (rest) {
        if (rest.type === 'conflict') classes.push('rest-conflict');
        else if (rest.type === 'mandatory') classes.push('mandatory-rest');
        else if (rest.type === 'until') classes.push('rest-until');
      }

      const pills = dayItems.map(({ emp, shift }) => {
        const firstName = (emp.name || '').split(' ')[0];
        const prefix = calFilter === 'all' ? `${firstName}: ` : '';
        if (shift.status !== 'work') {
          const stLabel = shift.status === 'sick' ? 'Sjuk' : (shift.status === 'vacation' ? 'Semester' : 'Ledig');
          return `<div class="ek-shift-pill off" data-shift-emp="${esc(emp.id)}" data-shift-id="${esc(shift.id)}" title="${esc(emp.name)} — ${stLabel} (klicka för att redigera)">${esc(prefix + stLabel)}</div>`;
        }
        const timeStr = shift.startTime && shift.endTime ? `${shift.startTime}–${shift.endTime}` : `${shift.hours}h`;
        const isPlanned = shift.source !== 'imported';
        const style = isPlanned ? '' : `style="background:${esc(emp.color || '#1d4ed8')};"`;
        const title = `${emp.name}: ${timeStr} ${shift.customerName || ''} ${shift.project || ''} (${isPlanned ? 'Planerat' : 'Kört'}) — klicka för att redigera tider`;
        return `<div class="ek-shift-pill ${isPlanned ? 'planned' : ''}" data-shift-emp="${esc(emp.id)}" data-shift-id="${esc(shift.id)}" ${style} title="${esc(title)}">${esc(prefix + timeStr)}</div>`;
      }).join('');

      const restPill = rest
        ? `<div class="ek-rest-pill ${rest.type === 'until' ? 'until' : ''}" title="${esc(rest.detail)}">${esc(rest.label)}</div>`
        : '';

      html += `
        <div class="${classes.join(' ')}" data-cal-date="${dStr}">
          <div class="ek-cal-day">
            <span>${cellDate.getDate()}</span>
            ${dayItems.length > 0 ? `<span style="font-size:10px; font-weight:500;">${dayItems.filter(x => x.shift.status === 'work').reduce((a, b) => a + (Number(b.shift.hours) || 0), 0).toFixed(1)}h</span>` : ''}
          </div>
          ${restPill}
          ${pills}
        </div>
      `;
    }
  }

  grid.innerHTML = html;
}

/* ==================== MODALER ==================== */

/** Visar OB-/övertidsvalet bara för timanställda i anställdamodalen. */
function syncEmployeeEmploymentFields() {
  const typeEl = document.getElementById('emp-employment-type');
  const wrap = document.getElementById('emp-ob-wrap');
  if (!typeEl || !wrap) return;
  wrap.style.display = typeEl.value === 'hourly' ? 'block' : 'none';
}

function openEmployeeModal(emp = null) {
  document.getElementById('employee-modal-title').textContent = emp ? `Redigera ${emp.name}` : 'Lägg till anställd';
  document.getElementById('emp-id').value = emp?.id || '';
  document.getElementById('emp-name').value = emp?.name || '';
  document.getElementById('emp-role').value = emp?.role || '';
  document.getElementById('emp-employment-type').value = emp?.employmentType === 'hourly' ? 'hourly' : 'monthly';
  document.getElementById('emp-ob-overtime').checked = !!emp?.obOvertime;
  syncEmployeeEmploymentFields();
  document.getElementById('emp-folder').value = emp?.folderName || '';
  document.getElementById('emp-wage').value = emp?.hourlyWage ?? 210;
  document.getElementById('emp-tax').value = emp?.taxPct ?? 30;
  document.getElementById('emp-color').value = emp?.color || '#1d4ed8';
  document.getElementById('emp-email').value = emp?.email || '';
  document.getElementById('emp-phone').value = emp?.phone || '';
  document.getElementById('employee-modal').showModal();
}

function openShiftModal(dateStr, editShift = null, preselectEmpId = null) {
  const state = ctx.getState();
  const employees = Array.isArray(state.employees) ? state.employees : [];
  if (employees.length === 0) {
    ctx.toast('Lägg först till minst en anställd innan du lägger in pass.');
    openEmployeeModal();
    return;
  }

  const esc = ctx.esc;
  const empSel = document.getElementById('es-emp');
  empSel.innerHTML = employees.map(e => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('');

  const targetEmpId = preselectEmpId || (calFilter !== 'all' ? calFilter : (selectedEmployeeId || employees[0].id));
  empSel.value = employees.some(e => e.id === targetEmpId) ? targetEmpId : employees[0].id;

  document.getElementById('emp-shift-modal-title').textContent = editShift ? `Redigera pass (${dateStr})` : `Pass den ${dateStr}`;
  document.getElementById('es-id').value = editShift?.id || '';
  document.getElementById('es-date').value = dateStr;
  document.getElementById('es-status').value = editShift?.status || 'work';
  document.getElementById('es-source').value = editShift?.source || 'planned';
  document.getElementById('es-start').value = editShift?.startTime || '07:00';
  document.getElementById('es-end').value = editShift?.endTime || '16:00';
  document.getElementById('es-break').value = editShift?.breakMin ?? 30;
  document.getElementById('es-customer').value = editShift?.customerName || '';
  document.getElementById('es-project').value = editShift?.project || '';
  document.getElementById('es-note').value = editShift?.note || '';

  const delBtn = document.getElementById('btn-delete-emp-shift');
  delBtn.style.display = editShift ? 'inline-flex' : 'none';

  // Visa befintliga pass denna dag (så man kan klicka på ett för att redigera)
  const existingWrap = document.getElementById('es-existing-list');
  const dayShifts = [];
  employees.forEach(emp => {
    (emp.shifts || []).filter(s => s.date === dateStr).forEach(s => dayShifts.push({ emp, shift: s }));
  });

  if (dayShifts.length > 0 && !editShift) {
    existingWrap.innerHTML = `
      <div style="font-size:12px; font-weight:600; color:var(--text-muted); margin-bottom:6px;">Redan inlagda pass denna dag (klicka för att redigera):</div>
      <div style="display:flex; flex-direction:column; gap:6px;">
        ${dayShifts.map(({ emp, shift }) => `
          <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 10px; border:1px solid var(--border); border-radius:7px; background:var(--surface-muted); font-size:12.5px;">
            <span><strong>${esc(emp.name)}</strong>: ${shift.status === 'work' ? `${esc(shift.startTime)}–${esc(shift.endTime)} (${shift.hours}h)` : esc(shift.status)} ${shift.customerName ? '· ' + esc(shift.customerName) : ''} <em>(${shift.source === 'imported' ? 'Kört' : 'Planerat'})</em></span>
            <button type="button" class="btn btn-secondary btn-sm" data-edit-day-shift="${esc(shift.id)}" data-edit-day-emp="${esc(emp.id)}">Redigera</button>
          </div>
        `).join('')}
      </div>
    `;
  } else {
    existingWrap.innerHTML = '';
  }

  updateShiftModalRestWarning();
  document.getElementById('emp-shift-modal').showModal();
}

function updateShiftModalRestWarning() {
  const state = ctx.getState();
  const empId = document.getElementById('es-emp').value;
  const dateStr = document.getElementById('es-date').value;
  const warnEl = document.getElementById('es-rest-warning');
  const emp = (state.employees || []).find(e => e.id === empId);
  if (!emp || !dateStr) {
    warnEl.style.display = 'none';
    return;
  }
  const restMap = computeEmployeeRestDays(emp.shifts || []);
  const rest = restMap[dateStr];
  if (rest) {
    warnEl.style.display = 'block';
    warnEl.innerHTML = `<strong>${ctx.esc(rest.label)}:</strong> ${ctx.esc(rest.detail)}`;
  } else {
    warnEl.style.display = 'none';
  }
}

/**
 * Nollställer personalvyernas interna läge (vald anställd, filter, kopplad lokal mapp)
 * – används när hela ekonomisystemet rensas.
 */
export function resetEmployeesUI() {
  selectedEmployeeId = null;
  calFilter = 'all';
  const now = new Date();
  calYear = now.getFullYear();
  calMonth = now.getMonth();
}

/* ==================== HÄNDELSER ==================== */
export function initEmployeesUI(context) {
  ctx = context;

  // Automatiskt förslag på mappnamn när man skriver namn i ny anställd-modalen
  document.getElementById('emp-name').addEventListener('input', e => {
    if (!document.getElementById('emp-id').value) {
      document.getElementById('emp-folder').value = e.target.value.trim() ? defaultFolderPath(e.target.value) : '';
    }
  });

  document.getElementById('btn-open-new-employee').onclick = () => openEmployeeModal();
  document.getElementById('btn-close-employee-modal').onclick = () => document.getElementById('employee-modal').close();
  document.getElementById('btn-cancel-employee').onclick = () => document.getElementById('employee-modal').close();
  document.getElementById('emp-employment-type').onchange = syncEmployeeEmploymentFields;

  // Koppla företagsmapp på datorn (File System Access API i Chrome/Edge).
  // Fungerar även med en Google Drive-mapp när Drive i datorn är installerat.
  onCompanyFolderChange(() => renderEmployeesView());
  document.getElementById('btn-link-local-dir').onclick = async () => {
    if (typeof window.showDirectoryPicker !== 'function') {
      ctx.toast('Den här webbläsaren kan inte koppla mappar för skrivning (det finns i Chrome, Chromium, Edge och Brave på datorn). Använd "📂 Läs mapp via filhanteraren" för att läsa in en anställds mapp, eller "📥 Hämta tidrapport (.json)".');
      return;
    }
    try {
      const pendingRoot = getPendingCompanyFolderHandle();
      if (pendingRoot && !getCompanyFolderHandle()) {
        const ok = await reactivateCompanyFolder();
        if (ok) {
          const created = await prepareLocalSubfolders();
          renderEmployeesView();
          ctx.toast(`Återaktiverade "${getCompanyFolderHandle().name}" (${created} personalmappar under Personal/).`);
          return;
        }
      }
      const res = await pickCompanyFolder({ employeeNames: employeeNamesList() });
      renderEmployeesView();
      ctx.toast(`Kopplade företagsmappen "${res.handle.name}" (${res.subfolders} verksamhetsmappar, ${res.employees} personalmappar).`);
    } catch (err) {
      if (err?.name !== 'AbortError') ctx.toast('Kunde inte koppla lokal mapp: ' + err.message);
    }
  };

  // Återställ mappkopplingen som sparades förra gången (t.ex. en Drive-mapp).
  restoreLocalRootHandle();

  // Spara anställd + skapa mapp
  document.getElementById('employee-form').onsubmit = async e => {
    e.preventDefault();
    const state = ctx.getState();
    if (!Array.isArray(state.employees)) state.employees = [];

    const editId = document.getElementById('emp-id').value;
    const name = document.getElementById('emp-name').value.trim();
    if (!name) return;

    const folderName = document.getElementById('emp-folder').value.trim() || defaultFolderPath(name);
    const employmentType = document.getElementById('emp-employment-type').value === 'hourly' ? 'hourly' : 'monthly';
    const data = {
      name,
      role: document.getElementById('emp-role').value.trim(),
      employmentType,
      obOvertime: employmentType === 'hourly' ? !!document.getElementById('emp-ob-overtime').checked : false,
      folderName,
      hourlyWage: Number(document.getElementById('emp-wage').value) || 0,
      taxPct: Number(document.getElementById('emp-tax').value) || 30,
      color: document.getElementById('emp-color').value || '#1d4ed8',
      email: document.getElementById('emp-email').value.trim(),
      phone: document.getElementById('emp-phone').value.trim()
    };

    let savedEmp;
    if (editId) {
      savedEmp = state.employees.find(x => x.id === editId);
      if (savedEmp) Object.assign(savedEmp, data);
    } else {
      savedEmp = {
        id: `emp_${Date.now()}`,
        ...data,
        files: [],
        shifts: []
      };
      state.employees.push(savedEmp);
      selectedEmployeeId = savedEmp.id;
      calFilter = savedEmp.id;
    }

    if (getCompanyFolderHandle() && savedEmp) {
      await ensureLocalSubfolder(savedEmp);
    }

    ctx.saveState();
    document.getElementById('employee-modal').close();
    ctx.renderAll();
    ctx.toast(editId ? `Uppdaterade ${name}.` : `Skapade anställd ${name} och mappen ${folderName}!`);
  };

  // Klick på personalmapp
  document.getElementById('emp-folders-wrap').onclick = e => {
    const card = e.target.closest('[data-emp-select]');
    if (!card) return;
    selectedEmployeeId = card.dataset.empSelect;
    calFilter = selectedEmployeeId;
    renderEmployeesView();
  };

  // Åtgärder i vald personalmapp
  const empFileInput = document.getElementById('emp-report-file-input');
  document.getElementById('btn-emp-import-report').onclick = () => empFileInput.click();
  empFileInput.onchange = () => {
    const file = empFileInput.files[0];
    if (!file) return;
    const state = ctx.getState();
    const emp = (state.employees || []).find(x => x.id === selectedEmployeeId);
    if (!emp) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const added = importTidsrapportJsonForEmployee(emp, reader.result, file.name);
        ctx.saveState();
        ctx.renderAll();
        ctx.toast(`Hämtade ${added} pass till ${emp.name}s mapp!`);
      } catch (err) {
        ctx.toast('Importfel: ' + err.message);
      }
    };
    reader.readAsText(file);
    empFileInput.value = '';
  };

  // Läs alla .json-filer direkt från den lokala undermappen på datorn (Personal/<namn>/ eller äldre platt mapp)
  document.getElementById('btn-emp-sync-local').onclick = async () => {
    const state = ctx.getState();
    const emp = (state.employees || []).find(x => x.id === selectedEmployeeId);
    if (!emp || !getCompanyFolderHandle()) return;
    try {
      const sub = await ensureLocalSubfolder(emp, { create: false }) || await ensureLocalSubfolder(emp, { create: true });
      if (!sub) { ctx.toast('Hittade inte undermappen på datorn.'); return; }
      let filesRead = 0;
      let totalAdded = 0;
      for await (const [name, handle] of sub.entries()) {
        if (handle.kind === 'file' && name.toLowerCase().endsWith('.json')) {
          const f = await handle.getFile();
          const txt = await f.text();
          try {
            const peek = JSON.parse(txt);
            // Lönespecifikationer från ekonomin är inte tidrapporter – hoppa över dem.
            if (peek && peek.type === 'tidsrapport_pay_slip') continue;
          } catch { /* låt importen nedan ge felmeddelandet */ }
          try {
            totalAdded += importTidsrapportJsonForEmployee(emp, txt, name);
            filesRead++;
          } catch { /* hoppa över icke-tidsrapport JSON */ }
        }
      }
      ctx.saveState();
      ctx.renderAll();
      ctx.toast(filesRead > 0 ? `Läste ${filesRead} filer (+${totalAdded} nya pass) från ${emp.folderName}!` : `Inga nya .json-filer hittades i ${emp.folderName}.`);
    } catch (err) {
      ctx.toast('Kunde inte läsa mappen: ' + err.message);
    }
  };

  // Läs en anställds mapp via systemets filhanterare (valfri webbläsare, även Firefox).
  // <input type="file" webkitdirectory> öppnar filhanteraren och kan bara läsa filer – inte skriva.
  // Den som saknar mappkoppling (t.ex. Firefox) kan därför ändå hämta tidrapporter ur mappen,
  // och på Linux visar väljaren systemets egen filhanterare via xdg-desktop-portal.
  const empFolderInput = document.getElementById('emp-folder-input');
  document.getElementById('btn-emp-pick-folder').onclick = () => empFolderInput.click();
  empFolderInput.onchange = () => {
    const files = Array.from(empFolderInput.files || []);
    empFolderInput.value = '';
    if (files.length === 0) return;
    const state = ctx.getState();
    const emp = (state.employees || []).find(x => x.id === selectedEmployeeId);
    if (!emp) {
      ctx.toast('Välj en anställd i personalmapparna först.');
      return;
    }
    // Den anställdas mapp: sista mappnamnet i sökvägen (t.ex. Personal/Tim_Anstalld/fil.json)
    const slug = slugifyFolder(emp.folderName?.split('/').pop() || emp.name).toLowerCase();
    let filesRead = 0, totalAdded = 0, pending = 0, matched = 0;

    const finish = () => {
      if (pending > 0) return;
      if (matched === 0) {
        ctx.toast(`Hittade inga .json-filer för ${emp.name} i mappen du valde. Välj antingen ${emp.folderName || 'den anställdas mapp'} eller mappen ovanför (t.ex. Personal).`);
        return;
      }
      ctx.saveState();
      ctx.renderAll();
      ctx.toast(filesRead > 0
        ? `Läste ${filesRead} ${filesRead === 1 ? 'fil' : 'filer'} (+${totalAdded} ${totalAdded === 1 ? 'nytt pass' : 'nya pass'}) från ${emp.folderName || 'mappen'} via filhanteraren!`
        : `Inga nya tidrapporter hittades i ${emp.folderName || 'mappen'}.`);
    };

    files.forEach(f => {
      const rel = String(f.webkitRelativePath || f.name).split('\\').join('/');
      const parts = rel.split('/');
      const name = parts[parts.length - 1];
      const dirs = parts.slice(0, -1);
      if (!name.toLowerCase().endsWith('.json')) return;
      // Ta bara filer i den anställdas egen mapp – inte andra anställdas filer om man valde Personal.
      if ((dirs[dirs.length - 1] || '').toLowerCase() !== slug) return;
      matched++;
      pending++;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const peek = JSON.parse(reader.result);
          // Lönespecifikationer från ekonomin är inte tidrapporter – hoppa över dem.
          if (!(peek && peek.type === 'tidsrapport_pay_slip')) {
            totalAdded += importTidsrapportJsonForEmployee(emp, reader.result, name);
            filesRead++;
          }
        } catch { /* hoppa över icke-tidsrapport JSON */ }
        pending--;
        finish();
      };
      reader.onerror = () => { pending--; finish(); };
      reader.readAsText(f);
    });
    if (pending === 0) finish();
  };

  // Exportera schema som .ics till Tidsrapport-appen
  document.getElementById('btn-emp-export-ics').onclick = () => {
    const state = ctx.getState();
    const emp = (state.employees || []).find(x => x.id === selectedEmployeeId);
    if (!emp) return;
    const ics = generateEmployeeScheduleICS(emp, emp.shifts || []);
    ctx.downloadTextFile(ics, `schema-${slugifyFolder(emp.name)}-${calYear}-${pad2(calMonth + 1)}.ics`, 'text/calendar;charset=utf-8');
    ctx.toast(`Exporterade schema (.ics) för ${emp.name}!`);
  };

  // Förbered lönespec från månadens arbetade timmar utifrån anställningsformen:
  // timanställd = timmar × timlön (OB & övertid bara om det är ikryssat), tillsvidare = Transportavtalet.
  document.getElementById('btn-emp-to-payroll').onclick = () => {
    const state = ctx.getState();
    const emp = (state.employees || []).find(x => x.id === selectedEmployeeId);
    if (!emp) return;
    const ym = `${calYear}-${pad2(calMonth + 1)}`;
    const model = getEmployeePayModel(emp);
    ctx.switchView('hb');
    const res = typeof ctx.prefillPayrollFromEmployee === 'function' ? ctx.prefillPayrollFromEmployee(emp, ym) : null;
    if (!res) return;
    const spec = res.spec;
    const extra = [];
    if (model.type === 'hourly') {
      extra.push(model.obOvertime ? 'OB/övertid: ja' : 'bara timlön, ingen OB/övertid');
    } else {
      if (spec.hours.obTotal > 0) extra.push(`OB ${spec.hours.obTotal.toFixed(2)} h`);
      if (spec.hours.overtime > 0) extra.push(`övertid ${spec.hours.overtime.toFixed(2)} h`);
    }
    const how = model.type === 'hourly' && !model.obOvertime ? 'enligt timlön' : 'enligt Transportavtalet';
    // Semesterersättning: utbetald för timanställda, sparad för tillsvidare
    const vacText = spec.vacationMode === 'paid'
      ? ` + semesterersättning ${spec.vacationPay} kr utbetald`
      : (spec.vacationMode === 'accrued' ? `, semesterersättning ${spec.vacationPay} kr sparad` : '');
    ctx.toast(`Förifyllde lönespec för ${emp.name} (${spec.hours.total.toFixed(2)} h${extra.length ? ', ' + extra.join(', ') : ''} ${how} = ${spec.gross} kr${vacText}).`);
  };

  document.getElementById('btn-emp-edit').onclick = () => {
    const emp = (ctx.getState().employees || []).find(x => x.id === selectedEmployeeId);
    if (emp) openEmployeeModal(emp);
  };

  document.getElementById('btn-emp-delete').onclick = () => {
    const state = ctx.getState();
    const emp = (state.employees || []).find(x => x.id === selectedEmployeeId);
    if (!emp || !confirm(`Ta bort ${emp.name} och mappen ${emp.folderName}?`)) return;
    state.employees = state.employees.filter(x => x.id !== emp.id);
    selectedEmployeeId = state.employees[0]?.id || null;
    if (calFilter === emp.id) calFilter = 'all';
    ctx.saveState();
    ctx.renderAll();
    ctx.toast(`${emp.name} borttagen.`);
  };

  // Kalendernavigering & filter
  document.getElementById('btn-cal-prev').onclick = () => {
    calMonth--;
    if (calMonth < 0) { calMonth = 11; calYear--; }
    renderEmployeesView();
  };
  document.getElementById('btn-cal-next').onclick = () => {
    calMonth++;
    if (calMonth > 11) { calMonth = 0; calYear++; }
    renderEmployeesView();
  };
  document.getElementById('emp-cal-filter').onchange = e => {
    calFilter = e.target.value;
    if (calFilter !== 'all') selectedEmployeeId = calFilter;
    renderEmployeesView();
  };

  // Klick i kalendern: på ett pass = redigera passet direkt, annars nytt pass den dagen
  document.getElementById('emp-calendar-grid').onclick = e => {
    const pill = e.target.closest('.ek-shift-pill');
    if (pill && pill.dataset.shiftId && pill.dataset.shiftEmp) {
      const emp = (ctx.getState().employees || []).find(x => x.id === pill.dataset.shiftEmp);
      const shift = emp?.shifts?.find(s => s.id === pill.dataset.shiftId);
      if (emp && shift) {
        openShiftModal(shift.date, shift, emp.id);
        return;
      }
    }
    const cell = e.target.closest('[data-cal-date]');
    if (!cell) return;
    openShiftModal(cell.dataset.calDate);
  };

  // Redigera befintligt pass från listan i pass-modalen
  document.getElementById('es-existing-list').onclick = e => {
    const btn = e.target.closest('[data-edit-day-shift]');
    if (!btn) return;
    const emp = (ctx.getState().employees || []).find(x => x.id === btn.dataset.editDayEmp);
    const shift = emp?.shifts?.find(s => s.id === btn.dataset.editDayShift);
    if (emp && shift) openShiftModal(shift.date, shift, emp.id);
  };

  document.getElementById('es-emp').onchange = updateShiftModalRestWarning;
  document.getElementById('es-date').onchange = updateShiftModalRestWarning;
  document.getElementById('btn-close-shift-modal').onclick = () => document.getElementById('emp-shift-modal').close();
  document.getElementById('btn-cancel-shift').onclick = () => document.getElementById('emp-shift-modal').close();

  // Spara pass i kalendern
  document.getElementById('emp-shift-form').onsubmit = e => {
    e.preventDefault();
    const state = ctx.getState();
    const empId = document.getElementById('es-emp').value;
    const emp = (state.employees || []).find(x => x.id === empId);
    if (!emp) return;
    if (!Array.isArray(emp.shifts)) emp.shifts = [];

    const shiftId = document.getElementById('es-id').value;
    const status = document.getElementById('es-status').value;
    const startTime = document.getElementById('es-start').value || '07:00';
    const endTime = document.getElementById('es-end').value || '16:00';
    const breakMin = Number(document.getElementById('es-break').value) || 0;
    const hours = status === 'work' ? calcShiftHours(startTime, endTime, breakMin) : 0;

    const shiftObj = {
      id: shiftId || `sh_${Date.now()}`,
      date: document.getElementById('es-date').value,
      status,
      source: document.getElementById('es-source').value,
      startTime,
      endTime,
      breakMin,
      hours,
      customerName: document.getElementById('es-customer').value.trim(),
      project: document.getElementById('es-project').value.trim(),
      note: document.getElementById('es-note').value.trim()
    };

    // Om passet flyttades från annan anställd vid redigering, ta bort gamla kopian
    if (shiftId) {
      (state.employees || []).forEach(other => {
        if (other.id !== emp.id && Array.isArray(other.shifts)) {
          other.shifts = other.shifts.filter(s => s.id !== shiftId);
        }
      });
      const idx = emp.shifts.findIndex(s => s.id === shiftId);
      if (idx >= 0) emp.shifts[idx] = shiftObj;
      else emp.shifts.push(shiftObj);
    } else {
      emp.shifts.push(shiftObj);
    }

    ctx.saveState();
    document.getElementById('emp-shift-modal').close();
    ctx.renderAll();
    ctx.toast(`Pass sparat för ${emp.name} (${shiftObj.date})!`);
  };

  // Ta bort pass
  document.getElementById('btn-delete-emp-shift').onclick = () => {
    const shiftId = document.getElementById('es-id').value;
    if (!shiftId) return;
    if (!confirm('Vill du ta bort hela passet? Detta kan inte ångras.')) return;
    const state = ctx.getState();
    (state.employees || []).forEach(emp => {
      if (Array.isArray(emp.shifts)) emp.shifts = emp.shifts.filter(s => s.id !== shiftId);
    });
    ctx.saveState();
    document.getElementById('emp-shift-modal').close();
    ctx.renderAll();
    ctx.toast('Pass borttaget.');
  };
}
