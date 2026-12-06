export const MONTHS = Object.freeze(['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre']);
export const SHIFT_LABELS = Object.freeze({'':'Da compilare','0':'Giornata','1':'Mattina','2':'Pomeriggio','3':'Notte',R:'Riposo',C:'Compensativo',F:'Ferie',ROL:'ROL',H:'Festività',M:'Malattia'});
export const DEFAULT_SETTINGS = Object.freeze({
  payRate:'11.68638',bonus:'51.67',superminimo:'0',superminimoThirteenth:false,
  automaticPremiums:true,payDivisor:'173.33',premiumDivisor:'173',
  assumedHours:'8',paidHolidayHours:'0',unpaidHolidayHours:'0',assemblyHours:'0',
  assemblyIncludedHours:'0',medicalHours:'0',rolConversionHours:'0',deductionDays:null,
  annualDeduction:'1955',previousIncome:'0',ivsRate:'9.19',fsbsRate:'0.15',shiftRelief:true,
  renewalRelief:true,renewalIncrement:'0.27456',meal:'0',additionalTaxes:'0',otherDeductions:'0',
  openingTaxable:'0',openingRelief:'0',openingCarry:'0',roundCash:true,
  taxThreshold1:'28000',taxThreshold2:'50000',taxRate1:'23',taxRate2:'33',taxRate3:'43',
  tariff10:'1.17087',tariff20:'2.34173',tariff25:'2.92717',tariff35:'4.09803',
  tariff45:'5.26890',tariff50:'5.85434',tariff60:'7.02520',dayToken:'2',nightToken:'4',
  weekendDayToken:'30',weekendNightToken:'35',annualLeaveHours:'160',annualRolHours:'104',
  monthlyDivisor:'173.33',thirteenthCoefficient:'0.0833',thirteenthPayRate:'11.68638',
  openingLeave:'0',openingRol:'0',usefulHours:null,thirteenthPaidHours:'0',thirteenthAdvances:'0'
});
const KEY = 'meloncino.calendar.v1:' + new URL('./',import.meta.url).pathname;
const MAX_BACKUP = 8 * 1024 * 1024;
const LEGACY_FORECAST_NOTE = 'Ore non rilevate nel riferimento: la previsione usa ore programmate, non presenze accertate.';
const BOOLEAN_KEYS = new Set(Object.keys(DEFAULT_SETTINGS).filter(k => typeof DEFAULT_SETTINGS[k] === 'boolean'));
const SIGNED_KEYS = new Set(['openingLeave','openingRol']);
const KINDS = new Set(['grossFixed','workedHour','paidHour','grossPercent','netFixed']);
let seedState = null;
let storageBlocked = false;
const clone = value => structuredClone(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = message => { throw new Error(message); };
const dateString = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value + 'T12:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0,10) === value;
};
function exceedsTotal(left, right, max) {
  const parts = [left,right].map(value=>String(value).replace(/^-/,'').split('.'));
  const scale = Math.max(...parts.map(([,fraction=''])=>fraction.length));
  const units = parts.map(([whole,fraction=''])=>BigInt(whole+fraction.padEnd(scale,'0')));
  return units[0]+units[1] > BigInt(max)*10n**BigInt(scale);
}
function decimal(value, name, {signed = false, nullable = false, max = 1000000000} = {}) {
  if (nullable && (value === null || value === '')) return null;
  if (!['string','number'].includes(typeof value) || !/^-?\d+(?:\.\d+)?$/.test(String(value))) fail(`${name}: numero non valido.`);
  const n = Math.abs(Number(value));
  if (!Number.isFinite(n) || (!signed && String(value).startsWith('-') && /[1-9]/.test(String(value))) || n>max || (n===max && String(value).includes('.') && exceedsTotal(value,'0',max))) fail(`${name}: valore fuori intervallo.`);
  return String(value);
}
function settings(value = {}) {
  if (!record(value)) fail('Parametri non validi.');
  const out = {};
  for (const [key,val] of Object.entries(value)) {
    if (!Object.hasOwn(DEFAULT_SETTINGS,key)) fail(`Parametro sconosciuto: ${key}.`);
    if (BOOLEAN_KEYS.has(key)) {
      if (typeof val !== 'boolean') fail(`${key}: richiesto sì/no.`);
      out[key] = val;
    } else {
      out[key] = decimal(val,key,{signed:SIGNED_KEYS.has(key),nullable:DEFAULT_SETTINGS[key] === null});
    }
  }
  if (out.deductionDays != null && (!Number.isInteger(Number(out.deductionDays)) || Number(out.deductionDays)>31)) fail('Giorni di detrazione: usare un intero da 0 a 31.');
  if (out.assumedHours !== undefined && (Number(out.assumedHours)<=0 || Number(out.assumedHours)>8)) fail('Ore programmate: valore maggiore di 0 e non superiore a 8.');
  for (const key of ['payRate','payDivisor','premiumDivisor','monthlyDivisor','thirteenthCoefficient','thirteenthPayRate']) if (out[key]!==undefined && Number(out[key])<=0) fail(`${key}: il valore deve essere positivo.`);
  return out;
}
export function validateCycle(value) {
  if (!record(value) || typeof value.name !== 'string' || !value.name.trim() || value.name.length>120 || !dateString(value.anchor)) fail('Nome o data di riferimento della turnazione non validi.');
  if (!Array.isArray(value.blocks) || !value.blocks.length || value.blocks.length>100) fail('La turnazione richiede da 1 a 100 blocchi.');
  let length = 0;
  const blocks = value.blocks.map(block => {
    if (!record(block) || !Object.hasOwn(SHIFT_LABELS,block.code) || !['0','1','2','3','R','C'].includes(block.code)) fail('Nel ciclo usare turni di lavoro, riposi o compensativi; le assenze si inseriscono sul calendario.');
    const days = Number(block.days);
    if (!Number.isInteger(days) || days<1 || days>366) fail('Durata di un blocco: da 1 a 366 giorni.');
    length += days;
    const hours = decimal(block.hours ?? (['R','C'].includes(block.code)?'0':'8'),'Ore del ciclo',{max:8});
    return {code:block.code,days,hours};
  });
  if (length>3660) fail('Il ciclo supera 3660 giorni.');
  return {name:value.name.trim(),anchor:value.anchor,blocks};
}
function safeData(value, depth = 0) {
  if (depth>12) fail('Backup troppo annidato.');
  if (typeof value === 'string' && value.length>10000) fail('Testo troppo lungo nel backup.');
  if (typeof value === 'number' && !Number.isFinite(value)) fail('Numero non finito nel backup.');
  if (record(value)) for (const [key,v] of Object.entries(value)) {
    if (['__proto__','constructor','prototype'].includes(key)) fail('Chiave non valida nel backup.');
    safeData(v,depth+1);
  }
  if (Array.isArray(value)) {
    if (value.length>1000) fail('Elenco troppo lungo nel backup.');
    value.forEach(v=>safeData(v,depth+1));
  }
}
function calendarDays(value, year, assumedHours) {
  if (!record(value) || Object.keys(value).length>366) fail('Calendario non valido.');
  const out = {};
  for (const [date,day] of Object.entries(value)) {
    if (!dateString(date) || !date.startsWith(year+'-') || !record(day) || !Object.hasOwn(SHIFT_LABELS,day.code)) fail(`Giornata non valida: ${date}.`);
    if (day.holiday !== undefined && typeof day.holiday !== 'boolean') fail('Indicatore festivo non valido.');
    if (day.source !== undefined && !['observed','planned','manual'].includes(day.source)) fail('Provenienza della giornata non valida.');
    const work = ['0','1','2','3'].includes(day.code);
    const hours = decimal(day.hours ?? null,'Ore',{nullable:true,max:8});
    const premiumPercent = decimal(day.premiumPercent ?? null,'Maggiorazione manuale',{nullable:true,max:1000});
    const overtimeHours = decimal(day.overtimeHours === undefined?'0':day.overtimeHours,'Ore straordinarie',{max:24});
    const overtimePremiumPercent = decimal(day.overtimePremiumPercent === undefined?'0':day.overtimePremiumPercent,'Maggiorazione straordinari',{max:1000});
    if (premiumPercent !== null && !work) fail('La maggiorazione manuale richiede un turno di lavoro.');
    if (!work && !['R','C'].includes(day.code) && (/[1-9]/.test(overtimeHours) || /[1-9]/.test(overtimePremiumPercent))) fail('Gli straordinari richiedono un turno di lavoro, riposo o compensativo.');
    const ordinary = hours ?? (work ? assumedHours(date) : '0');
    if (/[1-9]/.test(overtimeHours) && exceedsTotal(ordinary,overtimeHours,24)) fail('Ore ordinarie e straordinarie: totale non superiore a 24.');
    const next = {code:day.code,hours,holiday:day.holiday??false,source:day.source??'manual',premiumPercent,overtimeHours,overtimePremiumPercent};
    if (day.note) {
      if (typeof day.note!=='string' || day.note.length>1000) fail('Nota del giorno troppo lunga.');
      const note = day.note.includes(LEGACY_FORECAST_NOTE) ? day.note.replaceAll(LEGACY_FORECAST_NOTE,'').trim() : day.note;
      if (note) next.note = note;
    }
    out[date] = next;
  }
  return out;
}
export function validate(value) {
  safeData(value);
  if (!record(value) || value.version!==1) fail('Versione archivio non supportata: i dati esistenti non vengono cancellati.');
  if (!record(value.years) || Object.keys(value.years).length>101) fail('Archivio anni non valido.');
  const out = {version:1,referenceNetRevision:Number(value.referenceNetRevision??0),referenceGrossRevision:Number(value.referenceGrossRevision??0),selectedYear:Number(value.selectedYear),selectedMonth:Number(value.selectedMonth),years:{},cycles:[]};
  for (const key of ['referenceNetRevision','referenceGrossRevision']) if (!Number.isInteger(out[key]) || out[key]<0 || out[key]>1) fail('Versione dei riferimenti stipendio non supportata.');
  if (!Number.isInteger(out.selectedMonth) || out.selectedMonth<1 || out.selectedMonth>12) fail('Mese selezionato non valido.');
  for (const [key,year] of Object.entries(value.years)) {
    if (!/^\d{4}$/.test(key) || Number(key)<2000 || Number(key)>2100 || !record(year)) fail('Anno non valido (2000–2100).');
    if (!record(year.months)) fail('Parametri mensili non validi.');
    const paymentMonth = year.thirteenthPaymentMonth??12;
    if (!['number','string'].includes(typeof paymentMonth) || !Number.isInteger(Number(paymentMonth)) || Number(paymentMonth)<1 || Number(paymentMonth)>12) fail('Mese di attribuzione tredicesima non valido.');
    const hasFourteenthEnabled = Object.hasOwn(year,'fourteenthEnabled');
    if (hasFourteenthEnabled && typeof year.fourteenthEnabled !== 'boolean') fail('Attivazione quattordicesima: richiesto sì/no.');
    const next = {settings:settings(year.settings),months:{},days:{},rules:[],cycle:year.cycle?validateCycle(year.cycle):null,thirteenthPaymentMonth:Number(paymentMonth),fourteenthEnabled:hasFourteenthEnabled?year.fourteenthEnabled:false};
    for (const [month,data] of Object.entries(year.months)) {
      if (!/^(0[1-9]|1[0-2])$/.test(month) || !record(data)) fail('Mese non valido nel backup.');
      next.months[month] = {settings:settings(data.settings),actualNet:decimal(data.actualNet??null,'Netto reale',{nullable:true,signed:true}),actualGross:decimal(data.actualGross??null,'Lordo reale',{nullable:true}),fourteenthGross:decimal(data.fourteenthGross??null,'Quattordicesima lorda',{nullable:true})};
      if (!hasFourteenthEnabled && next.months[month].fourteenthGross !== null) next.fourteenthEnabled = true;
      if (data.sickness !== undefined) {
        if (!record(data.sickness)) fail('Dati malattia non validi.');
        next.months[month].sickness = clone(data.sickness);
      }
    }
    const assumedHours = date=>next.months[date.slice(5,7)]?.settings.assumedHours??next.settings.assumedHours??DEFAULT_SETTINGS.assumedHours;
    next.days = calendarDays(year.days,key,assumedHours);
    if (Object.hasOwn(year,'baselineDays')) next.baselineDays = calendarDays(year.baselineDays,key,assumedHours);
    if (!Array.isArray(year.rules) || year.rules.length>200) fail('Regole non valide (massimo 200).');
    const ids = new Set();
    next.rules = year.rules.map(rule => {
      if (!record(rule) || typeof rule.id!=='string' || !rule.id || rule.id.length>120 || ids.has(rule.id) || typeof rule.label!=='string' || !rule.label.trim() || rule.label.length>120 || !KINDS.has(rule.kind)) fail('Regola personalizzata non valida.');
      ids.add(rule.id);
      if (rule.enabled !== undefined && typeof rule.enabled !== 'boolean') fail('Attivazione della regola non valida.');
      const months = rule.months ?? Array.from({length:12},(_,i)=>i+1);
      if (!Array.isArray(months) || !months.length || months.some(m=>!Number.isInteger(m)||m<1||m>12)) fail('Mesi della regola non validi.');
      const from = rule.from||null, to = rule.to||null;
      if ((from&&!dateString(from)) || (to&&!dateString(to)) || (from&&to&&from>to)) fail('Intervallo della regola non valido.');
      const shift = rule.shift || null;
      if (shift && !Object.hasOwn(SHIFT_LABELS,shift)) fail('Turno della regola non valido.');
      const weekdays = rule.weekdays??[];
      if (!Array.isArray(weekdays) || weekdays.some(w=>!Number.isInteger(w)||w<0||w>6)) fail('Giorni della settimana non validi.');
      return {id:rule.id,label:rule.label.trim(),kind:rule.kind,amount:decimal(rule.amount,'Importo regola',{signed:true}),months:[...new Set(months)],from,to,shift,weekdays:[...new Set(weekdays)],enabled:rule.enabled!==false};
    });
    out.years[key] = next;
  }
  if (!Array.isArray(value.cycles) || value.cycles.length>100) fail('Archivio turnazioni non valido.');
  out.cycles = value.cycles.map(validateCycle);
  if (!Number.isInteger(out.selectedYear) || out.selectedYear<2000 || out.selectedYear>2100) fail('Anno selezionato non valido.');
  return out;
}
export function freshState() {
  if (!seedState) fail('Calendario di riferimento non disponibile. Ricarica l’app con connessione per completare il primo avvio.');
  return clone(seedState);
}
function fillReferenceActuals(state) {
  if (!seedState) return false;
  let changed = false;
  for (const [field,revision] of [['actualNet','referenceNetRevision'],['actualGross','referenceGrossRevision']]) {
    if (state[revision]!==0) continue;
    for (const [year,reference] of Object.entries(seedState.years)) {
      const target = state.years[year];
      if (!target) continue;
      for (const [month,source] of Object.entries(reference.months)) {
        if (source[field] == null || target.months[month]?.[field] != null) continue;
        const current = target.months[month] ?? {settings:{},actualNet:null,actualGross:null};
        target.months[month] = {...current,[field]:source[field]};
      }
    }
    state[revision] = 1;
    changed = true;
  }
  return changed;
}

export async function load() {
  let seedError = '';
  try {
    const response = await fetch(new URL('./seed.json',import.meta.url));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    seedState = validate(await response.json());
  } catch (error) { seedError = `Calendario di riferimento non caricato: ${error.message}`; }
  let raw;
  try { raw = localStorage.getItem(KEY); }
  catch { return {state:freshState(),error:'Il browser non consente il salvataggio locale. Le modifiche resteranno solo in memoria.'}; }
  if (raw !== null) {
    try {
      const state = validate(JSON.parse(raw));
      storageBlocked = false;
      if (fillReferenceActuals(state)) {
        try { save(state); }
        catch (error) { return {state,error:`Riferimenti reali caricati, ma non salvati: ${error.message}`}; }
      }
      return {state,error:seedError};
    }
    catch (error) { storageBlocked = true; return {state:freshState(),error:`Archivio precedente non leggibile: ${error.message} Esporta una copia dei dati esistenti prima del reset. Nessuna sovrascrittura automatica.`}; }
  }
  return {state:freshState(),error:seedError};
}
export function save(state,{replace=false}={}) {
  if (storageBlocked && !replace) fail('Archivio esistente non leggibile: effettua un reset esplicito o importa un backup prima di salvare.');
  const text = JSON.stringify(validate(state),null,2);
  try { localStorage.setItem(KEY,text); storageBlocked = false; }
  catch { fail('Salvataggio non riuscito: memoria piena o accesso negato. Esporta un backup; le modifiche sono ancora visibili in questa scheda.'); }
}
export function reset() { localStorage.removeItem(KEY); storageBlocked = false; }
export function toBackup(state) {
  if (storageBlocked) {
    const original = localStorage.getItem(KEY);
    if (original !== null) return original;
  }
  return JSON.stringify(validate(state),null,2);
}
export function fromBackup(text) {
  if (typeof text!=='string' || text.length>MAX_BACKUP) fail('Backup non valido o superiore a 8 MB.');
  const state = validate(JSON.parse(text));
  fillReferenceActuals(state);
  return state;
}
export function italianHolidays(year) {
  const fixed = ['01-01','01-06','04-25','05-01','06-02','08-15','11-01','12-08','12-25','12-26'];
  // Computus gregoriano; festività di calendario, non regole retributive.
  const a=year%19,b=Math.floor(year/100),c=year%100,d=Math.floor(b/4),e=b%4;
  const f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),h=(19*a+b-d-g+15)%30;
  const i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,m=Math.floor((a+11*h+22*l)/451);
  const month=Math.floor((h+l-7*m+114)/31),day=(h+l-7*m+114)%31+1;
  const easter=new Date(Date.UTC(year,month-1,day));
  const monday=new Date(easter.getTime()+86400000);
  return new Set([...fixed.map(s=>`${year}-${s}`),easter.toISOString().slice(0,10),monday.toISOString().slice(0,10)]);
}

export function generate(year,cycle) {
  year = Number(year);
  if (!Number.isInteger(year)||year<2000||year>2100) fail('Anno non valido (2000–2100).');
  cycle = validateCycle(cycle);
  const sequence = cycle.blocks.flatMap(b=>Array.from({length:b.days},()=>({code:b.code,hours:b.hours})));
  const anchor = Date.parse(cycle.anchor+'T00:00:00Z');
  const days = {};
  const holidays = italianHolidays(year);
  for (let t=Date.UTC(year,0,1);t<Date.UTC(year+1,0,1);t+=86400000) {
    const delta = Math.round((t-anchor)/86400000);
    const shift = sequence[((delta%sequence.length)+sequence.length)%sequence.length];
    const date = new Date(t).toISOString().slice(0,10);
    days[date] = {...shift,holiday:holidays.has(date),source:'planned'};
  }
  return days;
}
export function baselineDays(state,year) {
  const key = String(year);
  if (!record(state?.years) || !Object.hasOwn(state.years,key)) fail('Seleziona un anno già creato.');
  const target = state.years[key];
  const days = Object.hasOwn(target,'baselineDays') ? target.baselineDays : seedState?.years[key]?.days ?? (target.cycle ? generate(Number(year),target.cycle) : {});
  return calendarDays(days,key,date=>target.months[date.slice(5,7)]?.settings.assumedHours??target.settings.assumedHours??DEFAULT_SETTINGS.assumedHours);
}
export function confirmMonthBaseline(state,year,month) {
  if (!['number','string'].includes(typeof month) || !Number.isInteger(Number(month)) || Number(month)<1 || Number(month)>12) fail('Mese di conferma non valido.');
  const snapshot = baselineDays(state,year);
  const target = state.years[String(year)];
  const prefix = `${year}-${String(Number(month)).padStart(2,'0')}-`;
  for (const date of Object.keys(snapshot)) if (date.startsWith(prefix)) delete snapshot[date];
  for (const [date,day] of Object.entries(target.days)) if (date.startsWith(prefix)) snapshot[date] = clone(day);
  target.baselineDays = snapshot;
  return snapshot;
}
export function newYear(state,year,{mode='continue',cycle=null,copyFrom=state.selectedYear}={}) {
  year = Number(year);
  if (!Number.isInteger(year)||year<2000||year>2100) fail('Anno non valido (2000–2100).');
  if (Object.hasOwn(state.years,String(year))) fail('Questo anno esiste già. Modifica il suo calendario senza sovrascriverlo.');
  const previous = state.years[String(copyFrom)];
  if (mode==='continue') cycle = state.years[String(year-1)]?.cycle;
  if (!['continue','cycle','empty'].includes(mode)) fail('Modalità di creazione non valida.');
  if (mode!=='empty'&&!cycle) fail('Seleziona o crea prima una turnazione.');
  const next = {settings:clone(previous?.settings??{}),months:{},days:mode==='empty'?{}:generate(year,cycle),rules:[],cycle:mode==='empty'?null:validateCycle(cycle),thirteenthPaymentMonth:previous?.thirteenthPaymentMonth??12,fourteenthEnabled:previous?.fourteenthEnabled??false};
  next.baselineDays = clone(next.days);
  for (const key of ['openingTaxable','openingRelief','openingCarry','openingLeave','openingRol']) delete next.settings[key];
  // Mesi e dati reali non si copiano; le regole ricorrenti conservano la propria validità esplicita.
  next.rules = clone(previous?.rules??[]).filter(rule=>!rule.from&&!rule.to);
  state.years[String(year)] = next;
  state.selectedYear = year;
  state.selectedMonth = 1;
  return next;
}

export function applySettings(state,{year,months=null,patch}) {
  const key = String(year);
  if (!record(state?.years) || !Object.hasOwn(state.years,key)) fail('Seleziona un anno già creato.');
  if (!record(patch)) fail('Modifiche ai parametri non valide.');
  if (months!==null && (!Array.isArray(months) || !months.length || months.some(m=>!Number.isInteger(m)||m<1||m>12))) fail('Seleziona almeno un mese valido.');
  const entries = Object.entries(patch);
  const updates = settings(Object.fromEntries(entries.filter(([,v])=>v!==null&&v!=='')));
  for (const [name] of entries) if (!Object.hasOwn(DEFAULT_SETTINGS,name)) fail(`Parametro sconosciuto: ${name}.`);
  const target = state.years[key];
  const merged = current => {
    const next = {...current};
    for (const [name,value] of entries) if (value===null || value==='') delete next[name];
    return settings({...next,...updates});
  };
  if (months===null) target.settings = merged(target.settings);
  else {
    const prepared = [...new Set(months)].map(month=>{
      const name = String(month).padStart(2,'0');
      const current = target.months[name]??{actualNet:null,actualGross:null,settings:{}};
      return [name,{...current,settings:merged(current.settings)}];
    });
    for (const [name,value] of prepared) target.months[name] = value;
  }
}

export function deleteYear(state,year) {
  const key = String(year);
  if (!record(state?.years) || !Object.hasOwn(state.years,key)) fail('Seleziona un anno già creato da eliminare.');
  delete state.years[key];
  if (state.selectedYear===Number(year)) {
    const remaining = Object.keys(state.years).map(Number).sort((a,b)=>a-b);
    state.selectedYear = remaining.find(value=>value>Number(year))??remaining.at(-1)??Number(year);
    state.selectedMonth = 1;
  }
}
