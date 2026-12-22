// Övergripande företagsmapp för hela verksamheten (File System Access API + IndexedDB).
// Återanvänder samma IndexedDB-nyckel ('personal_root') som tidigare personalmapp-koppling
// så att befintliga kopplade mappar fortsätter fungera utan att användaren behöver välja om.

export const COMPANY_SUBFOLDERS = [
  'Personal',
  'Kunder',
  'Fakturor',
  'Bokforing',
  'Backuper',
  'Tidrapporter'
];

const HANDLE_DB = 'tidsrapport_ekonomi_handles';
const HANDLE_STORE = 'handles';
const HANDLE_KEY = 'personal_root';
const LOCAL_DIR_PICKER_ID = 'tidsrapport_personal';

let rootHandle = null;
let pendingHandle = null;
const listeners = new Set();

function notifyListeners() {
  const status = getCompanyFolderStatus();
  for (const fn of listeners) {
    try { fn(status); } catch { /* ignorera enskilda lyssnarfel */ }
  }
}

export function onCompanyFolderChange(fn) {
  if (typeof fn === 'function') listeners.add(fn);
  return () => listeners.delete(fn);
}

export function isCompanyFolderSupported() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export function getCompanyFolderHandle() {
  return rootHandle;
}

export function getPendingCompanyFolderHandle() {
  return pendingHandle;
}

export function getCompanyFolderStatus() {
  return {
    supported: isCompanyFolderSupported(),
    connected: Boolean(rootHandle),
    pending: Boolean(!rootHandle && pendingHandle),
    name: rootHandle?.name || pendingHandle?.name || ''
  };
}

export function slugifyFolderName(name, fallback = 'Mapp') {
  return String(name || fallback)
    .trim()
    .replace(/[åäÅÄ]/g, 'a')
    .replace(/[öÖ]/g, 'o')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || fallback;
}

function openHandleDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined' || !indexedDB) return reject(new Error('IndexedDB saknas'));
    const req = indexedDB.open(HANDLE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(HANDLE_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function handleStoreRequest(mode, fn) {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, mode);
    const req = fn(tx.objectStore(HANDLE_STORE));
    tx.oncomplete = () => { try { db.close(); } catch { /* ignorera */ } resolve(req ? req.result : undefined); };
    tx.onerror = () => { try { db.close(); } catch { /* ignorera */ } reject(tx.error); };
  });
}

async function saveStoredHandle(handle) {
  try { await handleStoreRequest('readwrite', s => s.put(handle, HANDLE_KEY)); } catch { /* frivilligt */ }
}

async function loadStoredHandle() {
  try { return (await handleStoreRequest('readonly', s => s.get(HANDLE_KEY))) || null; } catch { return null; }
}

async function clearStoredHandle() {
  try { await handleStoreRequest('readwrite', s => s.delete(HANDLE_KEY)); } catch { /* frivilligt */ }
}

/** Återställer sparad företagsmapp vid start (utan att visa filväljare). */
export async function restoreCompanyFolder() {
  const handle = await loadStoredHandle();
  if (!handle) {
    notifyListeners();
    return getCompanyFolderStatus();
  }
  let perm = 'granted';
  try {
    if (typeof handle.queryPermission === 'function') perm = await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    perm = 'prompt';
  }
  if (perm === 'granted') {
    rootHandle = handle;
    pendingHandle = null;
  } else {
    rootHandle = null;
    pendingHandle = handle;
  }
  notifyListeners();
  return getCompanyFolderStatus();
}

/** Försöker återaktivera en sparad mapp som kräver förnyat godkännande efter omladdning. */
export async function reactivateCompanyFolder() {
  if (!pendingHandle) return false;
  const prev = pendingHandle;
  let perm = 'denied';
  try {
    if (typeof prev.requestPermission === 'function') {
      perm = await prev.requestPermission({ mode: 'readwrite' });
    }
  } catch {
    perm = 'denied';
  }
  if (perm === 'granted') {
    rootHandle = prev;
    pendingHandle = null;
    notifyListeners();
    return true;
  }
  pendingHandle = null;
  notifyListeners();
  return false;
}

/** Hämtar eller skapar en av verksamhetens undermappar (t.ex. 'Personal', 'Backuper', 'Bokforing'). */
export async function ensureCompanySubfolder(subName) {
  if (!rootHandle || !subName) return null;
  try {
    return await rootHandle.getDirectoryHandle(subName, { create: true });
  } catch {
    return null;
  }
}

/** Hämtar eller skapar en anställds mapp under Personal/<namn>/. */
export async function getEmployeeDirHandle(empSlug, { create = true } = {}) {
  if (!rootHandle) return null;
  const clean = slugifyFolderName(empSlug, 'Anstalld');
  // Bakåtkompatibilitet: om en gammal platt personalmapp redan finns direkt i roten och inte i Personal/.
  if (!create) {
    try {
      const personal = await rootHandle.getDirectoryHandle('Personal', { create: false });
      return await personal.getDirectoryHandle(clean, { create: false });
    } catch {
      try {
        return await rootHandle.getDirectoryHandle(clean, { create: false });
      } catch {
        return null;
      }
    }
  }
  const personal = await ensureCompanySubfolder('Personal');
  if (!personal) return null;
  try {
    return await personal.getDirectoryHandle(clean, { create: true });
  } catch {
    return null;
  }
}

/** Skapar alla standardundermappar (Personal, Kunder, Fakturor, Bokforing, Backuper, Tidrapporter). */
export async function ensureAllCompanySubfolders(employeeNames = []) {
  if (!rootHandle) return { subfolders: 0, employees: 0 };
  let subfolders = 0;
  for (const name of COMPANY_SUBFOLDERS) {
    const dir = await ensureCompanySubfolder(name);
    if (dir) subfolders++;
  }
  let employees = 0;
  for (const empName of employeeNames) {
    const empDir = await getEmployeeDirHandle(empName, { create: true });
    if (empDir) employees++;
  }
  return { subfolders, employees };
}

/**
 * Öppnar filväljaren för att koppla en befintlig mapp eller skapa en ny företagsmapp
 * inuti en vald föräldramapp (t.ex. Google Drive eller Dokument).
 */
export async function pickCompanyFolder({ createSubfolderName = '', employeeNames = [] } = {}) {
  if (!isCompanyFolderSupported()) {
    throw new Error('Den här webbläsaren kan inte skapa eller skriva i mappar direkt (använd Chrome, Chromium, Edge eller Brave på datorn).');
  }

  const pickerOpts = { id: LOCAL_DIR_PICKER_ID, mode: 'readwrite' };
  if (rootHandle) {
    try {
      const perm = typeof rootHandle.queryPermission === 'function'
        ? await rootHandle.queryPermission({ mode: 'readwrite' })
        : 'prompt';
      if (perm === 'granted') pickerOpts.startIn = rootHandle;
    } catch { /* låt id:et minnas senast valda mapp */ }
  }

  let chosen = await window.showDirectoryPicker(pickerOpts);
  let createdCompanyDir = false;
  const trimmedName = String(createSubfolderName || '').trim();
  if (trimmedName) {
    const safeCompanyDir = slugifyFolderName(trimmedName, 'Foretag');
    chosen = await chosen.getDirectoryHandle(safeCompanyDir, { create: true });
    createdCompanyDir = true;
  }

  rootHandle = chosen;
  pendingHandle = null;
  await saveStoredHandle(rootHandle);
  const counts = await ensureAllCompanySubfolders(employeeNames);
  notifyListeners();
  return { handle: rootHandle, createdCompanyDir, ...counts };
}

/** Skriver en text/JSON-fil till en av undermapparna i företagsmappen. Returnerar true om filen skrevs. */
export async function writeFileToCompanySubfolder(subName, fileName, content) {
  if (!rootHandle || !subName || !fileName) return false;
  try {
    const dir = await ensureCompanySubfolder(subName);
    if (!dir) return false;
    const fileHandle = await dir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
    return true;
  } catch {
    return false;
  }
}

/** Skriver en fil till den anställdes mapp under Personal/<namn>/. */
export async function writeFileToEmployeeDir(empSlug, fileName, content) {
  if (!rootHandle || !fileName) return false;
  try {
    const dir = await getEmployeeDirHandle(empSlug, { create: true });
    if (!dir) return false;
    const fileHandle = await dir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
    return true;
  } catch {
    return false;
  }
}

export async function disconnectCompanyFolder() {
  rootHandle = null;
  pendingHandle = null;
  await clearStoredHandle();
  notifyListeners();
}

export function resetCompanyFolderUI() {
  rootHandle = null;
  pendingHandle = null;
  clearStoredHandle();
  notifyListeners();
}
