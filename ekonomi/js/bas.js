// Dynamisk svensk BAS 2024-kontoplan anpassad efter företagsform (HB / EF / AB),
// bransch och om företaget har anställda — med färdiga GnuCash-sökvägar.

export const INDUSTRIES = [
  { id: 'transport', label: 'Åkeri, Transport & Logistik' },
  { id: 'bygg', label: 'Bygg & Hantverk (ROT)' },
  { id: 'konsult', label: 'Konsult, IT & Tjänster' },
  { id: 'handel', label: 'Handel, E-handel & Butik' },
  { id: 'restaurang', label: 'Restaurang, Café & Livsmedel' },
  { id: 'allman', label: 'Allmän / Blandad verksamhet' }
];

// Gemensamma baskonton som behövs i alla svenska bolag
const CORE_ACCOUNTS = [
  { code: '1510', name: 'Kundfordringar', type: 'asset', gnucash: 'Tillgångar:Kundfordringar:1510 Kundfordringar' },
  { code: '1630', name: 'Avräkning för skatter och avgifter (Skattekonto)', type: 'asset', gnucash: 'Tillgångar:Skattekonto:1630 Skattekonto' },
  { code: '1910', name: 'Kassa', type: 'asset', gnucash: 'Tillgångar:Likvida medel:1910 Kassa' },
  { code: '1930', name: 'Företagskonto / Checkkonto', type: 'asset', gnucash: 'Tillgångar:Likvida medel:1930 Företagskonto' },

  { code: '2440', name: 'Leverantörsskulder', type: 'liability', gnucash: 'Skulder:Leverantörsskulder:2440 Leverantörsskulder' },
  { code: '2611', name: 'Utgående moms på försäljning 25%', type: 'liability', gnucash: 'Skulder:Moms:2611 Utgående moms 25%' },
  { code: '2621', name: 'Utgående moms på försäljning 12%', type: 'liability', gnucash: 'Skulder:Moms:2621 Utgående moms 12%' },
  { code: '2631', name: 'Utgående moms på försäljning 6%', type: 'liability', gnucash: 'Skulder:Moms:2631 Utgående moms 6%' },
  { code: '2641', name: 'Debiterad ingående moms', type: 'asset', gnucash: 'Tillgångar:Moms:2641 Ingående moms' },
  { code: '2650', name: 'Redovisningskonto för moms', type: 'liability', gnucash: 'Skulder:Moms:2650 Momsavräkning' },

  { code: '3041', name: 'Försäljning tjänster 25% moms', type: 'income', gnucash: 'Intäkter:Försäljning:3041 Tjänster 25%' },
  { code: '3042', name: 'Försäljning tjänster 12% moms', type: 'income', gnucash: 'Intäkter:Försäljning:3042 Tjänster 12%' },
  { code: '3043', name: 'Försäljning tjänster 6% moms', type: 'income', gnucash: 'Intäkter:Försäljning:3043 Tjänster 6%' },
  { code: '3044', name: 'Försäljning tjänster 0% moms', type: 'income', gnucash: 'Intäkter:Försäljning:3044 Tjänster 0%' },
  { code: '3590', name: 'Vidarefakturerade utlägg & milersättning', type: 'income', gnucash: 'Intäkter:Övrigt:3590 Vidarefakturerade utlägg' },

  { code: '5410', name: 'Förbrukningsinventarier & utrustning', type: 'expense', gnucash: 'Kostnader:Drift:5410 Förbrukningsinventarier' },
  { code: '6110', name: 'Kontorsmateriel', type: 'expense', gnucash: 'Kostnader:Kontor:6110 Kontorsmateriel' },
  { code: '6212', name: 'Mobiltelefon & internet', type: 'expense', gnucash: 'Kostnader:Kontor:6212 Mobil & internet' },
  { code: '6530', name: 'Redovisningstjänster', type: 'expense', gnucash: 'Kostnader:Kontor:6530 Redovisningstjänster' },
  { code: '6540', name: 'IT-tjänster & programvara', type: 'expense', gnucash: 'Kostnader:Kontor:6540 IT & programvara' },
  { code: '6570', name: 'Bankkostnader', type: 'expense', gnucash: 'Kostnader:Övrigt:6570 Bankkostnader' },
  { code: '6991', name: 'Övriga externa kostnader (utlägg)', type: 'expense', gnucash: 'Kostnader:Övrigt:6991 Övriga utlägg' },
  { code: '8999', name: 'Årets resultat', type: 'expense', gnucash: 'Kostnader:Bokslut:8999 Årets resultat' }
];

// Konton per företagsform (Eget kapital & skatter)
const FORM_ACCOUNTS = {
  EF: [
    { code: '2010', name: 'Eget kapital (Enskild firma)', type: 'equity', gnucash: 'Eget kapital:Innehavare:2010 Eget kapital' },
    { code: '2012', name: 'Avräkning för skatter & avgifter (F-skatt)', type: 'equity', gnucash: 'Eget kapital:Innehavare:2012 Egen F-skatt' },
    { code: '2013', name: 'Övriga egna uttag', type: 'equity', gnucash: 'Eget kapital:Innehavare:2013 Egna uttag' },
    { code: '2018', name: 'Övriga egna insättningar', type: 'equity', gnucash: 'Eget kapital:Innehavare:2018 Egna insättningar' },
    { code: '2019', name: 'Årets resultat (eget kapital)', type: 'equity', gnucash: 'Eget kapital:Innehavare:2019 Årets resultat' }
  ],
  HB: [
    { code: '2010', name: 'Eget kapital delägare 1', type: 'equity', gnucash: 'Eget kapital:Delägare 1:2010 Eget kapital' },
    { code: '2012', name: 'Avräkning för skatter & avgifter (F-skatt delägare 1)', type: 'equity', gnucash: 'Eget kapital:Delägare 1:2012 Egen F-skatt' },
    { code: '2013', name: 'Egna uttag delägare 1', type: 'equity', gnucash: 'Eget kapital:Delägare 1:2013 Egna uttag' },
    { code: '2018', name: 'Egna insättningar delägare 1', type: 'equity', gnucash: 'Eget kapital:Delägare 1:2018 Egna insättningar' },
    { code: '2020', name: 'Eget kapital delägare 2', type: 'equity', gnucash: 'Eget kapital:Delägare 2:2020 Eget kapital' },
    { code: '2022', name: 'Avräkning för skatter & avgifter (F-skatt delägare 2)', type: 'equity', gnucash: 'Eget kapital:Delägare 2:2022 Egen F-skatt' },
    { code: '2023', name: 'Egna uttag delägare 2', type: 'equity', gnucash: 'Eget kapital:Delägare 2:2023 Egna uttag' },
    { code: '2028', name: 'Egna insättningar delägare 2', type: 'equity', gnucash: 'Eget kapital:Delägare 2:2028 Egna insättningar' },
    { code: '2893', name: 'Skulder till närstående / delägare (utlägg)', type: 'liability', gnucash: 'Skulder:Delägare:2893 Utlägg delägare' }
  ],
  AB: [
    { code: '2081', name: 'Aktiekapital', type: 'equity', gnucash: 'Eget kapital:Aktiebolag:2081 Aktiekapital' },
    { code: '2091', name: 'Balanserad vinst eller förlust', type: 'equity', gnucash: 'Eget kapital:Aktiebolag:2091 Balanserad vinst' },
    { code: '2099', name: 'Årets resultat (eget kapital)', type: 'equity', gnucash: 'Eget kapital:Aktiebolag:2099 Årets resultat' },
    { code: '2512', name: 'Beräknad inkomstskatt (AB)', type: 'liability', gnucash: 'Skulder:Skatter:2512 Beräknad inkomstskatt' },
    { code: '2893', name: 'Skulder till närstående / aktieägare (utlägg)', type: 'liability', gnucash: 'Skulder:Ägare:2893 Skuld till närstående' },
    { code: '2898', name: 'Outtagen vinstutdelning', type: 'liability', gnucash: 'Skulder:Ägare:2898 Outtagen utdelning' },
    { code: '8910', name: 'Skatt på årets resultat (Bolagsskatt)', type: 'expense', gnucash: 'Kostnader:Skatter:8910 Bolagsskatt' }
  ]
};

// Personal- & lönekonton (inkluderas när företaget har anställda eller är AB)
const PAYROLL_ACCOUNTS = [
  { code: '2710', name: 'Personalskatt', type: 'liability', gnucash: 'Skulder:Personal:2710 Personalskatt' },
  { code: '2731', name: 'Avräkning lagstadgade sociala avgifter', type: 'liability', gnucash: 'Skulder:Personal:2731 Sociala avgifter' },
  { code: '2920', name: 'Upplupna semesterlöner', type: 'liability', gnucash: 'Skulder:Personal:2920 Upplupna semesterlöner' },
  { code: '2941', name: 'Beräknade upplupna lagstadgade sociala avgifter', type: 'liability', gnucash: 'Skulder:Personal:2941 Upplupna sociala avgifter semester' },
  { code: '7010', name: 'Löner till anställda', type: 'expense', gnucash: 'Kostnader:Personal:7010 Löner anställda' },
  { code: '7082', name: 'Semesterlöner till kollektivanställda', type: 'expense', gnucash: 'Kostnader:Personal:7082 Semesterlöner' },
  { code: '7090', name: 'Förändring av semesterlöneskuld', type: 'expense', gnucash: 'Kostnader:Personal:7090 Semesterlöneskuld' },
  { code: '7210', name: 'Löner till tjänstemän / företagsledare', type: 'expense', gnucash: 'Kostnader:Personal:7210 Löner tjänstemän' },
  { code: '7331', name: 'Skattefria bilersättningar', type: 'expense', gnucash: 'Kostnader:Personal:7331 Bilersättning' },
  { code: '7510', name: 'Arbetsgivaravgifter (31,42%)', type: 'expense', gnucash: 'Kostnader:Personal:7510 Arbetsgivaravgifter' },
  { code: '7519', name: 'Arbetsgivaravgifter för semester- och löneskulder', type: 'expense', gnucash: 'Kostnader:Personal:7519 Arbetsgivaravgifter semester' }
];

// Branschspecifika BAS-konton
const INDUSTRY_ACCOUNTS = {
  transport: [
    { code: '4600', name: 'Legoarbeten och underentreprenörer (åkeri)', type: 'expense', gnucash: 'Kostnader:Direkt:4600 Underentreprenörer' },
    { code: '5480', name: 'Arbetskläder och skyddsmaterial', type: 'expense', gnucash: 'Kostnader:Drift:5480 Arbetskläder' },
    { code: '5611', name: 'Drivmedel för fordon', type: 'expense', gnucash: 'Kostnader:Fordon:5611 Drivmedel' },
    { code: '5612', name: 'Försäkring och skatt för fordon', type: 'expense', gnucash: 'Kostnader:Fordon:5612 Försäkring & skatt' },
    { code: '5613', name: 'Reparation och underhåll av fordon', type: 'expense', gnucash: 'Kostnader:Fordon:5613 Reparation & service' },
    { code: '5615', name: 'Leasing av fordon / lastbilar', type: 'expense', gnucash: 'Kostnader:Fordon:5615 Leasing fordon' },
    { code: '5619', name: 'Övriga fordonskostnader (vägtull, färja, parkering)', type: 'expense', gnucash: 'Kostnader:Fordon:5619 Vägtull & färja' },
    { code: '5800', name: 'Resekostnader & milersättning', type: 'expense', gnucash: 'Kostnader:Resor:5800 Resekostnader & mil' },
    { code: '5831', name: 'Kost och logi i Sverige (traktamente)', type: 'expense', gnucash: 'Kostnader:Resor:5831 Kost & logi' }
  ],
  bygg: [
    { code: '3045', name: 'Försäljning byggtjänster (omvänd skattskyldighet)', type: 'income', gnucash: 'Intäkter:Försäljning:3045 Bygg omvänd moms' },
    { code: '4010', name: 'Inköp byggmaterial och varor', type: 'expense', gnucash: 'Kostnader:Material:4010 Byggmaterial' },
    { code: '4600', name: 'Underentreprenörer', type: 'expense', gnucash: 'Kostnader:Material:4600 Underentreprenörer' },
    { code: '5220', name: 'Hyra av maskiner, liftar och ställningar', type: 'expense', gnucash: 'Kostnader:Maskiner:5220 Maskinhyra' },
    { code: '5460', name: 'Förbrukningsmaterial (skruv, lim, klingor)', type: 'expense', gnucash: 'Kostnader:Drift:5460 Förbrukningsmaterial' },
    { code: '5480', name: 'Arbetskläder och skyddsutrustning', type: 'expense', gnucash: 'Kostnader:Drift:5480 Arbetskläder' },
    { code: '5611', name: 'Drivmedel servicebil', type: 'expense', gnucash: 'Kostnader:Fordon:5611 Drivmedel' },
    { code: '5613', name: 'Reparation och service av servicebil', type: 'expense', gnucash: 'Kostnader:Fordon:5613 Reparation fordon' },
    { code: '5800', name: 'Resekostnader & milersättning', type: 'expense', gnucash: 'Kostnader:Resor:5800 Resekostnader' }
  ],
  konsult: [
    { code: '5010', name: 'Lokalhyra / Coworking', type: 'expense', gnucash: 'Kostnader:Lokaler:5010 Lokalhyra' },
    { code: '5800', name: 'Resekostnader & milersättning', type: 'expense', gnucash: 'Kostnader:Resor:5800 Resekostnader' },
    { code: '5831', name: 'Kost och logi vid tjänsteresa', type: 'expense', gnucash: 'Kostnader:Resor:5831 Kost & logi' },
    { code: '5910', name: 'Annonsering och marknadsföring', type: 'expense', gnucash: 'Kostnader:Marknad:5910 Marknadsföring' },
    { code: '6310', name: 'Företags- och ansvarsförsäkring', type: 'expense', gnucash: 'Kostnader:Kontor:6310 Företagsförsäkring' },
    { code: '6550', name: 'Underkonsulter / konsultarvoden', type: 'expense', gnucash: 'Kostnader:Tjänster:6550 Underkonsulter' },
    { code: '6970', name: 'Facklitteratur, kurser & prenumerationer', type: 'expense', gnucash: 'Kostnader:Kontor:6970 Facklitteratur & kurser' }
  ],
  handel: [
    { code: '1460', name: 'Lager av handelsvaror', type: 'asset', gnucash: 'Tillgångar:Lager:1460 Varulager' },
    { code: '3001', name: 'Försäljning varor 25% moms', type: 'income', gnucash: 'Intäkter:Försäljning:3001 Varor 25%' },
    { code: '3002', name: 'Försäljning varor 12% moms', type: 'income', gnucash: 'Intäkter:Försäljning:3002 Varor 12%' },
    { code: '4010', name: 'Inköp handelsvaror', type: 'expense', gnucash: 'Kostnader:Varor:4010 Varuinköp' },
    { code: '5010', name: 'Lokalhyra (butik / lager)', type: 'expense', gnucash: 'Kostnader:Lokaler:5010 Lokalhyra' },
    { code: '5710', name: 'Frakter, transporter och porto', type: 'expense', gnucash: 'Kostnader:Frakt:5710 Frakter & porto' },
    { code: '5720', name: 'Emballage och förpackningsmaterial', type: 'expense', gnucash: 'Kostnader:Frakt:5720 Emballage' },
    { code: '5910', name: 'Marknadsföring och annonser', type: 'expense', gnucash: 'Kostnader:Marknad:5910 Marknadsföring' },
    { code: '6064', name: 'Kort- och betaltjänstavgifter (Klarna/Stripe/Swish)', type: 'expense', gnucash: 'Kostnader:Övrigt:6064 Betaltjänstavgifter' }
  ],
  restaurang: [
    { code: '1460', name: 'Varulager (livsmedel & dryck)', type: 'asset', gnucash: 'Tillgångar:Lager:1460 Varulager' },
    { code: '3001', name: 'Försäljning 25% moms (alkohol / övrigt)', type: 'income', gnucash: 'Intäkter:Försäljning:3001 Försäljning 25%' },
    { code: '3002', name: 'Försäljning 12% moms (mat & alkoholfri dryck)', type: 'income', gnucash: 'Intäkter:Försäljning:3002 Mat & dryck 12%' },
    { code: '4010', name: 'Inköp råvaror och livsmedel', type: 'expense', gnucash: 'Kostnader:Råvaror:4010 Råvaror & livsmedel' },
    { code: '5010', name: 'Lokalhyra', type: 'expense', gnucash: 'Kostnader:Lokaler:5010 Lokalhyra' },
    { code: '5020', name: 'El för belysning och kök', type: 'expense', gnucash: 'Kostnader:Lokaler:5020 El' },
    { code: '5060', name: 'Städning, tvätt och renhållning', type: 'expense', gnucash: 'Kostnader:Lokaler:5060 Städ & renhållning' },
    { code: '5460', name: 'Förbrukningsmaterial (servetter, take-away)', type: 'expense', gnucash: 'Kostnader:Drift:5460 Förbrukningsmaterial' },
    { code: '6064', name: 'Kort- och kassasystemavgifter', type: 'expense', gnucash: 'Kostnader:Övrigt:6064 Kortavgifter' }
  ],
  allman: [
    { code: '4010', name: 'Inköp material och varor', type: 'expense', gnucash: 'Kostnader:Material:4010 Material & varor' },
    { code: '5010', name: 'Lokalhyra', type: 'expense', gnucash: 'Kostnader:Lokaler:5010 Lokalhyra' },
    { code: '5611', name: 'Drivmedel', type: 'expense', gnucash: 'Kostnader:Fordon:5611 Drivmedel' },
    { code: '5800', name: 'Resekostnader & milersättning', type: 'expense', gnucash: 'Kostnader:Resor:5800 Resekostnader' },
    { code: '5910', name: 'Marknadsföring', type: 'expense', gnucash: 'Kostnader:Marknad:5910 Marknadsföring' },
    { code: '6310', name: 'Företagsförsäkring', type: 'expense', gnucash: 'Kostnader:Kontor:6310 Företagsförsäkring' }
  ]
};

/**
 * Skapar en skräddarsydd BAS 2024-kontoplan utifrån företagsform (HB/EF/AB),
 * bransch och om företaget har anställda.
 */
export function getDynamicBasAccounts({ form = 'HB', industry = 'transport', hasEmployees = true } = {}) {
  const safeForm = ['HB', 'EF', 'AB'].includes(form) ? form : 'HB';
  const safeInd = INDUSTRY_ACCOUNTS[industry] ? industry : 'transport';

  const map = new Map();
  const addList = list => (list || []).forEach(acc => map.set(acc.code, acc));

  addList(CORE_ACCOUNTS);
  addList(FORM_ACCOUNTS[safeForm]);
  if (hasEmployees || safeForm === 'AB') {
    addList(PAYROLL_ACCOUNTS);
  }
  addList(INDUSTRY_ACCOUNTS[safeInd]);

  return Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
}

// Bakåtkompatibel full lista över alla kända konton för uppslag (HB före EF som standardfallback)
const ALL_KNOWN_MAP = new Map();
[
  ...CORE_ACCOUNTS,
  ...FORM_ACCOUNTS.HB,
  ...FORM_ACCOUNTS.EF,
  ...FORM_ACCOUNTS.AB,
  ...PAYROLL_ACCOUNTS,
  ...Object.values(INDUSTRY_ACCOUNTS).flat()
].forEach(a => {
  if (!ALL_KNOWN_MAP.has(a.code)) ALL_KNOWN_MAP.set(a.code, a);
});

export const BAS_ACCOUNTS = Array.from(ALL_KNOWN_MAP.values()).sort((a, b) => a.code.localeCompare(b.code));

export function getAccount(code, preferredList = null) {
  const sCode = String(code);
  if (Array.isArray(preferredList)) {
    const hit = preferredList.find(a => a.code === sCode);
    if (hit) return hit;
  }
  return ALL_KNOWN_MAP.get(sCode) || {
    code: sCode,
    name: `Konto ${sCode}`,
    type: 'expense',
    gnucash: `Övrigt:${sCode}`
  };
}

export function getIndustryLabel(industryId) {
  return INDUSTRIES.find(i => i.id === industryId)?.label || 'Åkeri, Transport & Logistik';
}

export function getSalesAccountForVat(vatRate) {
  const r = Number(vatRate);
  if (r === 12) return '3042';
  if (r === 6) return '3043';
  if (r === 0) return '3044';
  return '3041';
}

export function getVatAccountForRate(vatRate) {
  const r = Number(vatRate);
  if (r === 12) return '2621';
  if (r === 6) return '2631';
  if (r === 0) return null;
  return '2611';
}
