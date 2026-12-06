import { MONTHS, SHIFT_LABELS, DEFAULT_SETTINGS, freshState, load, save, reset, validate, toBackup, fromBackup, generate, newYear, deleteYear, applySettings, baselineDays, confirmMonthBaseline } from './model.js';
import { calculateYear, previewPremiums, onEngineStatus, prepareOffline } from './engine.js';
import { localToday, watchLocalDate } from './calendar-clock.js';

const $ = id => document.getElementById(id);
const euro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const decimal = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 });
const weekdays = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];
const codes = Object.keys(SHIFT_LABELS).sort((a, b) => ['', '0', '1', '2', '3', 'R', 'C', 'F', 'ROL', 'H', 'M'].indexOf(a) - ['', '0', '1', '2', '3', 'R', 'C', 'F', 'ROL', 'H', 'M'].indexOf(b));
const ruleKinds = { grossFixed: 'Importo lordo mensile', workedHour: 'Per ora lavorata', paidHour: 'Per ora retribuita', grossPercent: 'Percentuale del lordo base', netFixed: 'Rettifica netta dopo le imposte' };
const parameterGroups = [
  ['Retribuzione e superminimo', [
    ['payRate', 'Paga oraria', '€/ora'], ['bonus', 'Premio mensile', '€'], ['superminimo', 'Superminimo mensile', '€; non modifica automaticamente le maggiorazioni'], ['superminimoThirteenth', 'Superminimo utile alla tredicesima', 'Incidenza esplicita, non automatica', 'boolean'], ['assumedHours', 'Ore turno programmate', 'Ore usate automaticamente nei turni lavorativi senza un valore esplicito'], ['renewalIncrement', 'Incremento rinnovo orario', '€/ora'], ['meal', 'Mensa (trattenuta netta)', '€ trattenuti dopo le imposte']
  ]],
  ['Ore, assenze e festività', [
    ['paidHolidayHours', 'Festività godute', 'Ore retribuite, da specificare per H'], ['unpaidHolidayHours', 'Festività non godute', 'Ore di quota aggiuntiva retribuita, da specificare per H'], ['assemblyHours', 'Assemblea aggiuntiva', 'Ore'], ['assemblyIncludedHours', 'Assemblea già inclusa', 'Ore da non duplicare'], ['medicalHours', 'Visite mediche', 'Ore'], ['rolConversionHours', 'Conversione ROL', 'Ore'], ['usefulHours', 'Ore utili esplicite per i ratei', 'Vuoto: ratei non calcolati. Base comune solo se confermata per gli istituti.'], ['deductionDays', 'Giorni di detrazione', 'Vuoto: giorni di calendario del mese']
  ]],
  ['Maggiorazioni orarie', [
    ['automaticPremiums', 'Calcolo automatico maggiorazioni', 'Disattiva solo per inserire tariffe manuali esplicite', 'boolean'], ['payDivisor', 'Divisore retribuzione mensile', 'Base mensile = paga oraria × divisore, arrotondata ai centesimi'], ['premiumDivisor', 'Divisore maggiorazioni', 'La base mensile viene divisa per questo valore; superminimo escluso'],
    ['tariff10', 'Maggiorazione 10%', '€/ora'], ['tariff20', 'Maggiorazione 20%', '€/ora'], ['tariff25', 'Maggiorazione 25%', '€/ora'], ['tariff35', 'Maggiorazione 35%', '€/ora'], ['tariff45', 'Maggiorazione 45%', '€/ora'], ['tariff50', 'Maggiorazione 50%', '€/ora'], ['tariff60', 'Maggiorazione 60%', '€/ora']
  ]],
  ['Gettoni di turno', [
    ['dayToken', 'Gettone diurno', '€/turno'], ['nightToken', 'Gettone notturno', '€/turno'], ['weekendDayToken', 'Gettone diurno weekend', '€/turno'], ['weekendNightToken', 'Gettone notturno weekend', '€/turno']
  ]],
  ['Contributi e agevolazioni', [
    ['ivsRate', 'Contributi IVS', '%'], ['fsbsRate', 'Contributi FSBS', '%'], ['shiftRelief', 'Imposta sostitutiva sui turni', 'Agevolazione prevista dal modello', 'boolean'], ['renewalRelief', 'Agevolazione rinnovo', 'Agevolazione prevista dal modello', 'boolean'], ['previousIncome', 'Reddito di lavoro anno precedente', '€; verifica requisiti agevolazioni'], ['annualDeduction', 'Detrazione annua di riferimento', '€; profilo impostato, non ricalcolo automatico'], ['additionalTaxes', 'Addizionali / altre imposte', '€'], ['otherDeductions', 'Altre trattenute', '€'], ['roundCash', 'Arrotondamento netto da pagare', 'Il netto contabile rimane distinto', 'boolean']
  ]],
  ['Scaglioni fiscali marginali', [
    ['taxThreshold1', 'Prima soglia', '€ imponibile'], ['taxThreshold2', 'Seconda soglia', '€ imponibile'], ['taxRate1', 'Prima aliquota', '% marginale'], ['taxRate2', 'Seconda aliquota', '% marginale'], ['taxRate3', 'Terza aliquota', '% marginale']
  ]],
  ['Progressivi iniziali', [
    ['openingTaxable', 'Imponibile precedente', '€ prima dei mesi del calendario'], ['openingRelief', 'Plafond agevolato già utilizzato', '€'], ['openingCarry', 'Riporto arrotondamento iniziale', '€'], ['openingLeave', 'Saldo ferie iniziale', 'Ore'], ['openingRol', 'Saldo ROL iniziale', 'Ore']
  ]],
  ['Ratei, ferie e tredicesima', [
    ['annualLeaveHours', 'Ferie annue', 'Ore'], ['annualRolHours', 'ROL annui', 'Ore'], ['monthlyDivisor', 'Divisore mensile', 'Ore'], ['thirteenthCoefficient', 'Coefficiente tredicesima', 'Frazione, non percentuale'], ['thirteenthPayRate', 'Paga utile tredicesima', '€/ora'], ['thirteenthPaidHours', 'Ore tredicesima già liquidate', 'Ore nel mese'], ['thirteenthAdvances', 'Anticipi tredicesima', '€ nel mese']
  ]]
];
let state;
let section = 'calendar';
let calculation = null;
let calculating = false;
let calculationError = '';
let calculationRevision = 0;
let calculationTimer;
let toastTimer;
let settingsScope = 'annual';
let settingsYear = null;
let settingsMonths = null;
let premiumPreviewRevision = 0;
const hoursFormat = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const hours = value => value == null || value === '' || !Number.isFinite(Number(value)) ? '—' : `${hoursFormat.format(Number(value))} h`;
let deferredInstall = null;
let offlineReady = false;
let offlineBusy = false;
let pendingToday = false;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'style') { for (const [property, setting] of Object.entries(value)) { if (property.startsWith('--')) node.style.setProperty(property, setting); else node.style[property] = setting; } }
    else if (key in node && !key.startsWith('aria')) node[key] = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) if (child != null && child !== false) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}
const button = (text, action, cls = 'button', attrs = {}) => el('button', { type: 'button', class: cls, onclick: action, ...attrs }, text);
const money = value => value == null || value === '' || !Number.isFinite(Number(value)) ? '—' : euro.format(Number(value));
const number = value => value == null || value === '' || !Number.isFinite(Number(value)) ? '—' : decimal.format(Number(value));
const pad = n => String(n).padStart(2, '0');
const yearData = () => state.years[String(state.selectedYear)];
const monthKey = () => pad(state.selectedMonth);
const monthData = () => yearData()?.months[monthKey()] || { settings: {}, actualNet: null, actualGross: null };
const monthTitle = () => `${MONTHS[state.selectedMonth - 1]} ${state.selectedYear}`;
const dateKey = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;
const dateObject = key => new Date(`${key}T12:00:00`);
const todayKey = () => localToday().key;
const daysInMonth = (year, month) => new Date(year, month, 0).getDate();
const monthResult = () => calculation?.months?.find(item => Number(item.month) === state.selectedMonth);
const field = (label, control, help = '') => el('label', { class: 'field' }, el('span', {}, label), control, help ? el('small', {}, help) : null);
const check = (label, checked = false) => { const input = el('input', { type: 'checkbox', checked }); return { input, node: el('label', { class: 'check-field' }, input, el('span', {}, label)) }; };
const input = (value = '', attrs = {}) => el('input', { type: 'text', value: value ?? '', ...attrs });
const decimalInput = (value = '', attrs = {}) => input(value, { inputMode: 'decimal', ...attrs });
const select = (options, value, attrs = {}) => el('select', attrs, options.map(([key, text]) => el('option', { value: key, selected: String(key) === String(value) }, text)));
const shiftSelect = value => select(codes.map(code => [code, code ? `${code} · ${SHIFT_LABELS[code]}` : 'Nessun turno']), value);
const shiftStyle = code => ({ '--shift-color': `var(--shift-${code || '0'}, #fff)` });
const notice = (text, variant = '') => el('div', { class: `notice ${variant}` }, text);
const card = (...children) => el('div', { class: 'card' }, ...children);
const uniqueId = () => globalThis.crypto?.randomUUID?.() || `r-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
const decimalText = value => String(value).trim().replace(',', '.');

function errorText(error) { return error instanceof Error ? error.message : String(error); }
function showError(error) { $('app-error').textContent = errorText(error); $('app-error').hidden = false; }
function toast(text) { clearTimeout(toastTimer); $('toast').textContent = text; $('toast').hidden = false; toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4200); }
function ensureMonth(target, key = monthKey()) {
  target.months[key] ||= { settings: {}, actualNet: null, actualGross: null };
  target.months[key].settings ||= {};
  return target.months[key];
}
function change(mutator, { recalculate = true, message = '', errorNode = null } = {}) {
  try {
    const draft = structuredClone(state);
    mutator(draft);
    const next = validate(draft);
    save(next);
    state = next;
    $('app-error').hidden = true;
    if (recalculate) { calculation = null; scheduleCalculation(); }
    render();
    if (pendingToday) showCurrentCalendar();
    if (message) toast(message);
    return true;
  } catch (error) {
    if (errorNode) { errorNode.textContent = errorText(error); errorNode.hidden = false; }
    else showError(error);
    return false;
  }
}
function scheduleCalculation() {
  clearTimeout(calculationTimer);
  const revision = ++calculationRevision;
  if (!yearData()) {
    calculation = null;
    calculating = false;
    calculationError = '';
    $('engine-status').textContent = `Anno ${state.selectedYear} non ancora creato · nessun calcolo aggiunto`;
    return;
  }
  calculating = true;
  calculationError = '';
  $('engine-status').textContent = 'Calcolo locale in corso…';
  calculationTimer = setTimeout(async () => {
    const selected = state.selectedYear;
    const snapshot = yearData();
    try {
      const result = await calculateYear(selected, snapshot);
      if (revision !== calculationRevision) return;
      calculation = result;
      calculating = false;
      $('engine-status').textContent = 'Calcolo aggiornato · Nessun dato lascia il dispositivo';
    } catch (error) {
      if (revision !== calculationRevision) return;
      calculationError = errorText(error);
      calculating = false;
      $('engine-status').textContent = 'Calcolo non disponibile. I tuoi dati sono conservati.';
    }
    if (!document.querySelector(`#section-${section} form[data-dirty="true"]`)) renderCurrent();
    else $('engine-status').textContent += ' · Modifiche al modulo conservate: salva per aggiornare la vista.';
  }, 200);
}
function changeMonth(month) {
  if (month < 1 || month > 12) {
    const nextYear = state.selectedYear + (month < 1 ? -1 : 1);
    if (!state.years[String(nextYear)]) { toast('Crea prima l’anno adiacente con il pulsante +.'); return; }
    change(draft => { draft.selectedYear = nextYear; draft.selectedMonth = month < 1 ? 12 : 1; });
  } else change(draft => { draft.selectedMonth = month; }, { recalculate: false });
}
function updateTodayMarker() {
  const today = todayKey();
  for (const day of document.querySelectorAll('.calendar-day[data-date]')) {
    const current = day.dataset.date === today;
    day.classList.toggle('today', current);
    if (current) day.setAttribute('aria-current', 'date');
    else day.removeAttribute('aria-current');
  }
}
function showCurrentCalendar({ recalculate = false } = {}) {
  if (!state) return;
  updateTodayMarker();
  if ($('editor-dialog').open || document.querySelector(`#section-${section} form[data-dirty="true"]`)) {
    pendingToday = true;
    return;
  }
  pendingToday = false;
  const today = localToday();
  const differentYear = state.selectedYear !== today.year;
  const moved = differentYear || state.selectedMonth !== today.month || section !== 'calendar';
  state.selectedYear = today.year;
  state.selectedMonth = today.month;
  if (recalculate || differentYear) { calculation = null; scheduleCalculation(); }
  if (moved || recalculate) { renderYearControl(); setSection('calendar'); }
}
function goToday() {
  showCurrentCalendar();
  if (!pendingToday) requestAnimationFrame(() => document.querySelector('.calendar-day.today')?.focus({ preventScroll: true }));
  else toast('Salva le modifiche o chiudi la finestra per tornare al calendario di oggi.');
}
function monthSwitcher() {
  return el('div', { class: 'month-switch' }, el('div', {}, el('h2', {}, MONTHS[state.selectedMonth - 1]), el('div', { class: 'month-caption' }, `${state.selectedYear} · ${yearData()?.cycle?.name || 'Il tuo calendario personale'}`)),
    el('div', { class: 'month-controls' }, button('Oggi', goToday, 'button small today-action'), button('‹', () => changeMonth(state.selectedMonth - 1), 'icon-button', { 'aria-label': 'Mese precedente' }), select(MONTHS.map((name, i) => [i + 1, name]), state.selectedMonth, { 'aria-label': 'Scegli il mese', onchange: event => changeMonth(Number(event.target.value)) }), button('›', () => changeMonth(state.selectedMonth + 1), 'icon-button', { 'aria-label': 'Mese successivo' })));
}
function renderYearControl() {
  const years = Object.keys(state.years);
  if (!yearData()) years.push(String(state.selectedYear));
  $('year-select').replaceChildren(...years.sort((a, b) => Number(a) - Number(b)).map(year => el('option', { value: year, selected: Number(year) === state.selectedYear }, `${year}${state.years[year] ? '' : ' · da creare'}`)));
  $('year-select').disabled = !Object.keys(state.years).length;
  $('new-year').disabled = false;
  $('delete-year').disabled = !yearData();
  $('batch-edit').disabled = !yearData();
}
function render() {
  renderYearControl();
  renderCurrent();
}
function renderCurrent() {
  if (!state) return;
  if (!yearData() && !['calendar', 'cycles'].includes(section)) {
    $(`${section}-content`).replaceChildren(card(el('div', { class: 'empty-state' }, el('h3', {}, `Anno ${state.selectedYear} non ancora creato`), el('p', {}, 'Nessun turno o stipendio è stato aggiunto automaticamente. Crea questo anno oppure scegli un anno già salvato dal menu in alto.'), button('Crea anno', createYearDialog, 'button primary'))), renderArchive());
    return;
  }
  ({ calendar: renderCalendar, pay: renderPay, statistics: renderStatistics, cycles: renderCycles, settings: renderSettings })[section]();
}
function setSection(next, focus = false) {
  if (!['calendar', 'pay', 'statistics', 'cycles', 'settings'].includes(next)) next = 'calendar';
  section = next;
  for (const node of document.querySelectorAll('[data-section]')) { const active = node.dataset.section === next; node.classList.toggle('active', active); if (active) node.setAttribute('aria-current', 'page'); else node.removeAttribute('aria-current'); }
  for (const name of ['calendar', 'pay', 'statistics', 'cycles', 'settings']) $(`section-${name}`).hidden = name !== next;
  if (location.hash !== `#${next}`) history.replaceState(null, '', `#${next}`);
  renderCurrent();
  window.scrollTo(0, 0);
  if (focus) $('main').focus({ preventScroll: true });
}
function openDialog(title, body) {
  if ($('editor-dialog').open) $('editor-dialog').close();
  $('dialog-title').textContent = title;
  $('dialog-content').replaceChildren(body);
  $('editor-dialog').showModal();
}
function closeDialog() { $('editor-dialog').close(); }
function formShell(onSubmit, ...children) {
  const error = el('p', { class: 'form-error', role: 'alert', hidden: true });
  const form = el('form', { onsubmit: event => { event.preventDefault(); try { onSubmit(error); } catch (problem) { error.textContent = errorText(problem); error.hidden = false; } } }, ...children, error);
  return { form, error };
}
function formActions(label = 'Salva', extra = null) { return el('div', { class: 'form-actions' }, extra, button('Annulla', closeDialog, 'button outline'), el('button', { type: 'submit', class: 'button primary' }, label)); }
function baselineDay(key) {
  const day = baselineDays(state, state.selectedYear)[key];
  return day ? structuredClone(day) : null;
}
function renderCalendar() {
  const root = $('calendar-content');
  const exists = Boolean(yearData());
  const data = yearData() || { settings: {}, days: {}, cycle: null };
  const grid = el('div', { class: 'calendar-grid', role: 'group', 'aria-label': monthTitle() });
  const assumedHours = Number(({ ...DEFAULT_SETTINGS, ...data.settings, ...monthData().settings }).assumedHours);
  const offset = (new Date(state.selectedYear, state.selectedMonth - 1, 1).getDay() + 6) % 7;
  const today = todayKey();
  const dayCount = daysInMonth(state.selectedYear, state.selectedMonth);
  for (let i = 0; i < Math.ceil((offset + dayCount) / 7) * 7; i++) {
    const day = i - offset + 1;
    if (day < 1 || day > daysInMonth(state.selectedYear, state.selectedMonth)) { grid.append(el('div', { class: 'calendar-empty', 'aria-hidden': 'true' })); continue; }
    const key = dateKey(state.selectedYear, state.selectedMonth, day);
    const entry = data.days[key];
    const code = entry?.code || '';
    const source = entry?.source === 'manual' ? ', modifica personale' : entry?.source === 'observed' ? ', dato di partenza osservato' : ', pianificato';
    const ordinaryHours = !code || !['0', '1', '2', '3'].includes(code) ? '' : `${entry?.hours == null ? '~' : ''}${number(entry?.hours ?? assumedHours)}`;
    const hoursText = Number(entry?.overtimeHours) ? `${ordinaryHours ? `${ordinaryHours}+` : ''}${number(entry.overtimeHours)} h` : ordinaryHours ? `${ordinaryHours} h` : '';
    const premiumText = entry?.premiumPercent != null ? `, maggiorazione manuale ${number(entry.premiumPercent)}%` : '';
    grid.append(button('', () => editDay(key), `calendar-day shift-${code || 'empty'}${hoursText ? ' has-hours' : ''}${entry?.source === 'manual' ? ' manual' : ''}${entry?.holiday ? ' holiday' : ''}${key === today ? ' today' : ''}`, {
      style: shiftStyle(code), 'aria-label': `${day} ${monthTitle()}, ${SHIFT_LABELS[code] || 'nessun turno'}${hoursText ? `, ${hoursText}` : ''}${premiumText}${source}${entry?.holiday ? ', festivo' : ''}`, title: `${SHIFT_LABELS[code]}${premiumText}${Number(entry?.overtimeHours) ? `, straordinari ${number(entry.overtimeHours)} h al ${number(entry.overtimePremiumPercent || 0)}%` : ''}`,
      'data-date': key, disabled: !exists,
      ...(key === today ? { 'aria-current': 'date' } : {})
    }));
    grid.lastChild.append(el('span', { class: 'day-number' }, day), el('span', { class: 'day-code' }, code || '·'), el('span', { class: 'day-hours' }, hoursText ? hoursText.replace(' h', '') : '\u00a0', hoursText ? el('span', { class: 'hours-unit' }, ' h') : null));
  }
  const relevant = Object.entries(data.days).filter(([key]) => key.startsWith(`${state.selectedYear}-${monthKey()}-`));
  const workdays = relevant.filter(([, day]) => ['0', '1', '2', '3'].includes(day.code));
  const hours = workdays.reduce((sum, [, day]) => sum + Number(day.hours ?? assumedHours), 0) + relevant.reduce((sum, [, day]) => sum + Number(day.overtimeHours || 0), 0);
  const legend = el('div', { class: 'calendar-legend', role: 'group', 'aria-label': 'Legenda turni: codice, colore e bordo distinguono ogni tipo' }, ['1', '2', '3', 'R', 'C', 'F', 'ROL', 'H', 'M', '0'].map(code => el('span', { class: 'legend-item' }, el('i', { class: `legend-dot shift-${code}`, style: shiftStyle(code), 'aria-hidden': 'true' }), `${code} ${SHIFT_LABELS[code]}`)));
  root.replaceChildren(...(exists ? [] : [notice(`Il calendario mostra ${monthTitle()}. L’anno non è ancora stato creato: nessun turno o stipendio viene aggiunto automaticamente.`, 'info')]), el('div', { class: 'card calendar-card' }, monthSwitcher(), el('div', { class: 'weekdays', 'aria-hidden': 'true' }, ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'].map(name => el('span', {}, name))), grid, legend,
    el('div', { class: 'calendar-bottom' }, el('p', {}, exists ? 'Tocca un giorno per modificarlo. Il punto indica una modifica manuale; ~ indica le ore turno impostate nei Parametri.' : 'Crea l’anno per inserire i turni. La data di oggi è evidenziata.'), el('div', { class: 'month-mini' }, el('div', {}, el('span', { class: 'mini-number' }, workdays.length), el('span', { class: 'mini-label' }, 'giorni lavorati')), el('div', {}, el('span', { class: 'mini-number' }, number(hours)), el('span', { class: 'mini-label' }, 'ore calendario'))))),
    exists ? el('div', { class: 'flex-between calendar-note small muted' }, el('span', {}, 'Base del calendario salvata · ripristino limitato al mese selezionato.'), el('div', { class: 'form-actions' }, button('Ripristina mese base', restoreBaselineMonth, 'button small outline'), button('Conferma nuova base', () => change(draft => confirmMonthBaseline(draft, draft.selectedYear, draft.selectedMonth), { recalculate: false, message: `Nuova base confermata · ${monthTitle()}` }), 'button small primary'))) : button('Crea anno corrente', createYearDialog, 'button primary'));
  if (relevant.some(([, day]) => day.code === 'M')) root.append(notice('Malattia: il solo codice M non basta. Inserisci dati documentati nella sezione Stipendio; senza copertura il mese è incompleto.', 'info'));
}
function editDay(key) {
  const entry = yearData().days[key] || { code: '', hours: null, holiday: false, note: '' };
  const code = shiftSelect(entry.code);
  const assumedHours = ({ ...DEFAULT_SETTINGS, ...yearData().settings, ...monthData().settings }).assumedHours;
  const hours = decimalInput(entry.hours, { placeholder: 'Non inserite' });
  const holiday = check('Giorno festivo (anche se lavorato)', entry.holiday);
  const note = el('textarea', { value: entry.note || '', maxLength: 1000, rows: 2, placeholder: 'Una nota, solo per te' });
  const premium = decimalInput(entry.premiumPercent, { id: 'day-premium', placeholder: 'Automatica del turno' });
  const overtime = decimalInput(entry.overtimeHours || '', { id: 'day-overtime', placeholder: '0' });
  const overtimePremium = decimalInput(entry.overtimePremiumPercent || '', { id: 'day-overtime-premium', placeholder: '0' });
  const syncExtras = () => {
    premium.disabled = !['0', '1', '2', '3'].includes(code.value);
    overtime.disabled = overtimePremium.disabled = !['0', '1', '2', '3', 'R', 'C'].includes(code.value);
    hours.placeholder = ['0', '1', '2', '3'].includes(code.value) ? `Da Parametri: ${assumedHours} h` : 'Non inserite';
  };
  code.addEventListener('change', syncExtras);
  syncExtras();
  const warning = notice('', 'info');
  const updateWarning = () => { warning.hidden = !['M', 'H'].includes(code.value); warning.textContent = code.value === 'M' ? 'M richiede importi documentati INPS/azienda oppure eventi e calendario malattia completi. Inseriscili in Stipendio → Malattia.' : 'H non assegna ore automaticamente: specifica nel mese le ore di festività goduta / non goduta nei Parametri.'; };
  code.addEventListener('change', updateWarning);
  updateWarning();
  const base = baselineDay(key);
  const baseDescription = base ? `${base.code || 'vuoto'} · ${base.hours == null ? ['0', '1', '2', '3'].includes(base.code) ? 'ore turno da Parametri' : 'nessuna ora specificata' : `${number(base.hours)} h`} · ${base.source === 'observed' ? 'osservato' : 'pianificato'}` : 'Nessun dato di partenza per questo giorno.';
  const info = el('div', { id: 'day-editor-info', class: 'day-editor-info', hidden: true },
    notice(`Base: ${baseDescription}`, 'info'),
    el('p', {}, el('strong', {}, 'Ore ordinarie. '), `Da 0 a 8. Per un turno lavorativo, se le lasci vuote vengono sempre usate le ore turno dei Parametri del mese: attualmente ${assumedHours} h. Queste ore entrano nel conteggio mensile e nella paga. Un valore inserito, anche zero, ha la precedenza. I turni ridotti conservano le indennità di turno intero previste dal modello.`),
    el('p', {}, el('strong', {}, 'Maggiorazione del giorno. '), 'Vuoto: automatica. Da 0 a 1000%: sostituisce tutte le maggiorazioni del turno sulle ore ordinarie, mantenendo il gettone. 75 significa paga base + 75%; zero è una sostituzione esplicita.'),
    el('p', {}, el('strong', {}, 'Straordinari. '), 'Ore aggiuntive, pagate con la paga base più la percentuale indicata, senza maggiorazioni automatiche o gettoni aggiuntivi. Disponibili anche su riposo e compensativo. Massimo complessivo: 24 ore al giorno.'),
    el('p', {}, el('strong', {}, 'Giorno festivo. '), 'Applica le maggiorazioni e i gettoni festivi del turno, anche per una festività locale o patronale. Il patrono aziendale del 13 settembre è già riconosciuto automaticamente. Non assegna da solo ore di festività goduta o non goduta.'),
    warning);
  const infoButton = button('i', () => {
    info.hidden = !info.hidden;
    infoButton.setAttribute('aria-expanded', String(!info.hidden));
  }, 'icon-button info-button', { 'aria-label': 'Informazioni sui campi del giorno', 'aria-controls': 'day-editor-info', 'aria-expanded': 'false' });
  const { form } = formShell(error => {
    const value = hours.value.trim() ? decimalText(hours.value) : null;
    if (value != null && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 8)) throw new Error('Le ore devono essere comprese tra 0 e 8.');
    if (change(draft => { draft.years[draft.selectedYear].days[key] = { code: code.value, hours: value, holiday: holiday.input.checked, source: 'manual', premiumPercent: !premium.disabled && premium.value.trim() ? decimalText(premium.value) : null, overtimeHours: !overtime.disabled && overtime.value.trim() ? decimalText(overtime.value) : '0', overtimePremiumPercent: !overtimePremium.disabled && overtimePremium.value.trim() ? decimalText(overtimePremium.value) : '0', ...(note.value.trim() ? { note: note.value.trim() } : {}) }; }, { message: 'Giorno aggiornato', errorNode: error })) closeDialog();
  }, el('div', { class: 'day-editor-tools' }, field('Turno / assenza', code), infoButton), info,
    el('div', { class: 'field-grid day-fields' }, field('Ore ordinarie', hours), field('Maggiorazione giorno (%)', premium), field('Ore straordinarie', overtime), field('Maggiorazione straord. (%)', overtimePremium), el('div', { class: 'wide' }, holiday.node), el('div', { class: 'wide' }, field('Nota', note))),
    formActions('Salva giorno', button('Ripristina base', () => {
      if (change(draft => { if (base) draft.years[draft.selectedYear].days[key] = base; else delete draft.years[draft.selectedYear].days[key]; }, { message: 'Giorno ripristinato' })) closeDialog();
    }, 'button outline')));
  openDialog(dateObject(key).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' }), form);
}
function restoreBaselineMonth() {
  if (!confirm('Ripristinare il mese dalla base personale? Le modifiche di questo mese verranno sostituite. Gli altri mesi e i parametri non cambiano.')) return;
  const base = baselineDays(state, state.selectedYear);
  change(draft => {
    const days = draft.years[draft.selectedYear].days;
    const prefix = `${draft.selectedYear}-${pad(draft.selectedMonth)}-`;
    for (const key of Object.keys(days)) if (key.startsWith(prefix)) delete days[key];
    for (const [key, day] of Object.entries(base)) if (key.startsWith(prefix)) days[key] = structuredClone(day);
  }, { message: 'Base personale del mese ripristinata' });
}
function editBatch() {
  const start = input(dateKey(state.selectedYear, state.selectedMonth, 1), { type: 'date', required: true });
  const end = input(dateKey(state.selectedYear, state.selectedMonth, daysInMonth(state.selectedYear, state.selectedMonth)), { type: 'date', required: true });
  const code = shiftSelect('1');
  const hours = decimalInput('', { placeholder: 'Da Parametri del mese' });
  const holiday = select([['keep', 'Mantieni il valore attuale'], ['yes', 'Segna come festivi'], ['no', 'Rimuovi festivo']], 'keep');
  const days = weekdays.map((name, day) => ({ day, ...check(name, true) }));
  const preserve = check('Non sostituire i giorni già modificati manualmente', true);
  const { form } = formShell(error => {
    if (!start.value || !end.value || start.value > end.value || !start.value.startsWith(`${state.selectedYear}-`) || !end.value.startsWith(`${state.selectedYear}-`)) throw new Error('Scegli un intervallo valido all’interno dell’anno selezionato.');
    const selected = days.filter(day => day.input.checked).map(day => day.day);
    if (!selected.length) throw new Error('Seleziona almeno un giorno della settimana.');
    const value = hours.value.trim() ? decimalText(hours.value) : null;
    if (value != null && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 8)) throw new Error('Le ore devono essere comprese tra 0 e 8.');
    const targets = [];
    for (let date = dateObject(start.value); date <= dateObject(end.value); date.setDate(date.getDate() + 1)) {
      const key = dateKey(date.getFullYear(), date.getMonth() + 1, date.getDate());
      if (selected.includes(date.getDay()) && !(preserve.input.checked && yearData().days[key]?.source === 'manual')) targets.push(key);
    }
    if (!targets.length) throw new Error('Nessun giorno da modificare con questi filtri.');
    if (!preserve.input.checked && targets.some(key => yearData().days[key]?.source === 'manual') && !confirm('Sostituire anche le modifiche manuali nell’intervallo?')) return;
    if (change(draft => { const data = draft.years[draft.selectedYear]; for (const key of targets) data.days[key] = { ...data.days[key], code: code.value, hours: value, holiday: holiday.value === 'keep' ? !!data.days[key]?.holiday : holiday.value === 'yes', source: 'manual', ...(!['0', '1', '2', '3'].includes(code.value) ? { premiumPercent: null } : {}), ...(!['0', '1', '2', '3', 'R', 'C'].includes(code.value) ? { overtimeHours: '0', overtimePremiumPercent: '0' } : {}) }; }, { message: `${targets.length} giorni aggiornati`, errorNode: error })) closeDialog();
  }, notice('Applica un turno a un intervallo, eventualmente solo in alcuni giorni della settimana. Tutti i giorni modificati diventano manuali.', 'info'), el('div', { class: 'field-grid' }, field('Dal', start), field('Al', end), field('Turno / assenza', code), field('Ore per giorno (0–8)', hours, 'Vuoto: usa automaticamente le ore turno dei Parametri di ciascun mese per i giorni lavorativi.'), el('div', { class: 'wide' }, field('Festività', holiday))), el('fieldset', { class: 'field-group' }, el('legend', {}, 'Giorni della settimana'), el('div', { class: 'check-grid' }, days.map(day => day.node))), preserve.node, formActions('Applica ai giorni'));
  openDialog('Modifica più giorni', form);
}
function calculationNotice() {
  if (calculating) return notice('Calcolo in corso. Il motore Python viene eseguito sul tuo dispositivo; il primo avvio può richiedere qualche istante.', 'info');
  if (calculationError) return el('div', {}, notice(calculationError, 'danger'), button('Riprova il calcolo', () => { scheduleCalculation(); renderCurrent(); }, 'button'));
  return null;
}
function amountRow(label, value, cls = '') { return el('div', { class: `money-row ${cls}` }, el('span', {}, label), el('strong', {}, money(value))); }
function statCard(label, value, caption = '') { return card(el('div', { class: 'stat-label' }, label), el('div', { class: 'stat-value' }, value), caption ? el('p', { class: 'stat-caption' }, caption) : null); }
function renderThirteenth() {
  const value = calculation?.thirteenth;
  const paymentMonth = Number(yearData().thirteenthPaymentMonth || 12);
  const allocation = select(MONTHS.map((name, index) => [index + 1, name]), paymentMonth, { onchange: event => change(draft => { draft.years[draft.selectedYear].thirteenthPaymentMonth = Number(event.target.value); }, { message: 'Mese di attribuzione aggiornato' }) });
  const node = el('div', { class: 'card thirteenth-card' }, el('h3', {}, 'Tredicesima annuale'), field('Mese di attribuzione', allocation, 'Configurazione annuale: l’intero scenario si sposta nel mese scelto, una volta sola.'));
  const quantity = (label, amount) => el('div', { class: 'money-row' }, el('span', {}, label), el('strong', {}, hours(amount)));
  if (value?.status === 'ok') {
    node.append(quantity('Ore utili residue dello scenario annuale', value.accumulatedHours),
      el('div', { class: 'thirteenth-amounts' }, el('div', {}, el('span', { class: 'stat-label' }, 'Lordo tredicesima'), el('strong', { class: 'stat-value' }, money(value.gross))), el('div', {}, el('span', { class: 'stat-label' }, 'Netto scenario'), el('strong', { class: 'stat-value' }, money(value.net)))),
      el('details', {}, el('summary', {}, 'Contributi, imposte e liquidazioni'), amountRow('Contributi', value.contributions), amountRow('Imposte', value.taxes), amountRow('Imponibile IRPEF', value.taxable), quantity('Ore già liquidate', value.paidHours), amountRow('Anticipi già considerati', value.advances), el('p', { class: 'small muted' }, `Paga utile: ${number(value.payRate)} €/ora`)));
  } else {
    node.append(notice(value?.reason || (calculating ? 'Calcolo della tredicesima in corso.' : 'Scenario annuale non disponibile: completa le ore utili documentate o esplicitamente previste nei Parametri.'), value?.status === 'error' ? 'danger' : 'info'),
      button('Apri parametri dei ratei', () => { settingsYear = state.selectedYear; settingsScope = 'month'; settingsMonths = [paymentMonth]; setSection('settings'); const group = document.querySelector('[data-parameter-group="Ore, assenze e festività"]'); if (group) { group.open = true; group.scrollIntoView({ block: 'center' }); } }, 'button outline small'));
  }
  if (paymentMonth < Number(value?.accruedThroughMonth)) node.append(notice(`Scenario annuale: include anche ore utili configurate fino a ${MONTHS[Number(value.accruedThroughMonth) - 1]}, successive al mese scelto; non è reddito già maturato a ${MONTHS[paymentMonth - 1]}.`, 'info'));
  node.append(el('p', { class: 'small muted thirteenth-caption' }, value?.status === 'ok' ? `Inclusa una sola volta nel pagamento di ${MONTHS[paymentMonth - 1]} e nei totali annuali. Somma di stime autonome, non garanzia del bonifico finale; nessun conguaglio annuo automatico.` : `Attribuita a ${MONTHS[paymentMonth - 1]}: finché lo scenario è incompleto, il pagamento totale di quel mese non è disponibile e il totale annuale resta parziale.`));
  return node;
}
function discardOtherSettingsChanges(form = null) {
  const pending = [...document.querySelectorAll('#settings-content form[data-dirty="true"]')].some(item => item !== form);
  return !pending || confirm('Scartare le altre modifiche non salvate nei Parametri?');
}
function openFourteenthSettings() {
  settingsYear = state.selectedYear;
  settingsScope = 'annual';
  setSection('settings');
  $('fourteenth-settings')?.scrollIntoView({ block: 'start' });
}
function renderFourteenthAnnual() {
  const node = card(el('h3', {}, 'Quattordicesima annuale'));
  node.classList.add('thirteenth-card');
  const entries = (calculation?.months || []).filter(item => item.fourteenth);
  const known = entries.filter(item => item.fourteenth.status === 'ok');
  if (known.length) {
    const gross = known.reduce((sum, item) => sum + Number(item.fourteenth.gross), 0);
    const net = known.reduce((sum, item) => sum + Number(item.fourteenth.net), 0);
    node.append(el('div', { class: 'thirteenth-amounts' }, el('div', {}, el('span', { class: 'stat-label' }, 'Lordo quattordicesima'), el('strong', { class: 'stat-value' }, money(gross))), el('div', {}, el('span', { class: 'stat-label' }, 'Netto stimato'), el('strong', { class: 'stat-value' }, money(net)))),
      el('details', {}, el('summary', {}, 'Pagamenti, contributi e imposte'), known.map(item => el('div', {}, el('h3', {}, MONTHS[Number(item.month) - 1]), amountRow('Lordo', item.fourteenth.gross), amountRow('Netto stimato', item.fourteenth.net), amountRow('Contributi', item.fourteenth.contributions), amountRow('Imposte', item.fourteenth.taxes)))));
  } else node.append(notice(calculation ? 'Nessun importo di quattordicesima inserito. Configura i mesi di pagamento nei Parametri.' : 'Calcolo della quattordicesima in corso.', 'info'));
  for (const item of entries.filter(item => item.fourteenth.status !== 'ok')) node.append(notice(`${MONTHS[Number(item.month) - 1]}: ${item.fourteenth.reason || item.fourteenth.error}`, 'danger'));
  node.append(el('p', { class: 'small muted' }, 'Riepilogo degli importi inseriti, non una maturazione automatica. Inclusi una sola volta nei rispettivi mesi e nei totali annuali; i pagamenti mensili incompleti restano esclusi dai totali.'),
    button('Apri parametri quattordicesima', openFourteenthSettings, 'button outline small'));
  return node;
}
function renderFourteenthSettings(targetYear) {
  const target = state.years[String(targetYear)];
  const enabled = check('Abilita quattordicesima', target.fourteenthEnabled);
  enabled.input.id = 'fourteenth-enabled';
  const node = card(el('h3', {}, `Quattordicesima · ${targetYear}`), enabled.node);
  node.id = 'fourteenth-settings';
  let hasPendingChanges = () => false;
  enabled.input.addEventListener('change', () => {
    if (!discardOtherSettingsChanges()) { enabled.input.checked = target.fourteenthEnabled; return; }
    if (!change(draft => { draft.years[String(targetYear)].fourteenthEnabled = enabled.input.checked; }, { recalculate: targetYear === state.selectedYear, message: enabled.input.checked ? 'Quattordicesima attivata' : 'Quattordicesima disattivata' })) enabled.input.checked = target.fourteenthEnabled;
  });
  if (!target.fourteenthEnabled) {
    node.append(el('p', { class: 'small muted' }, 'Opzione annuale: attivala per mostrare il riepilogo nelle Statistiche e includere gli importi nei pagamenti. Disattivandola, gli importi già inseriti si conservano ma non vengono conteggiati.'));
    return node;
  }
  const configured = Object.keys(target.months).filter(key => target.months[key].fourteenthGross != null).map(Number).sort((a, b) => a - b);
  let editingMonth = configured.includes(state.selectedMonth) ? state.selectedMonth : configured[0] || 6;
  const month = select(MONTHS.map((name, index) => [index + 1, name]), editingMonth, { id: 'fourteenth-month' });
  const savedAmount = () => target.months[pad(editingMonth)]?.fourteenthGross ?? '';
  const gross = decimalInput(savedAmount(), { id: 'fourteenth-gross', placeholder: 'Non inserita' });
  hasPendingChanges = () => decimalText(gross.value) !== String(savedAmount());
  month.addEventListener('change', () => {
    if (hasPendingChanges() && !confirm('Scartare l’importo non salvato prima di cambiare mese?')) { month.value = String(editingMonth); return; }
    editingMonth = Number(month.value);
    gross.value = savedAmount();
  });
  const { form } = formShell(error => {
    if (!discardOtherSettingsChanges(form)) return;
    change(draft => { ensureMonth(draft.years[String(targetYear)], pad(editingMonth)).fourteenthGross = gross.value.trim() ? decimalText(gross.value) : null; }, { recalculate: targetYear === state.selectedYear, message: `Quattordicesima salvata · ${MONTHS[editingMonth - 1]} ${targetYear}`, errorNode: error });
  }, el('div', { class: 'field-grid' }, field('Mese da configurare', month), field('Lordo quattordicesima (€)', gross, 'Importo attribuito soltanto al mese scelto. Vuoto: nessun pagamento in quel mese. Il netto usa il modello delle mensilità aggiuntive, senza duplicare le detrazioni ordinarie.')), el('div', { class: 'form-actions' }, el('button', { type: 'submit', class: 'button primary' }, 'Salva quattordicesima')));
  node.append(form, el('p', { class: 'small muted' }, 'La casella vale per tutto l’anno. Puoi configurare uno o più mesi; gli altri importi e i calcoli ordinari non vengono modificati.'));
  return node;
}
function renderPay() {
  const root = $('pay-content');
  const result = monthResult();
  const payment = result?.payment;
  root.replaceChildren(card(monthSwitcher()));
  const statusNotice = calculationNotice();
  if (statusNotice) root.append(statusNotice);
  if (payment?.status === 'ok') {
    const components = [...(result.status === 'ok' ? ['ordinario'] : []), ...(payment.includesThirteenth ? ['tredicesima'] : []), ...(payment.includesFourteenth ? ['quattordicesima'] : [])];
    const hero = el('div', { class: 'card pay-hero' }, el('h3', {}, 'Netto da pagare stimato'), el('div', { class: 'hero-number' }, money(payment.net)), el('p', { class: 'small muted' }, `${monthTitle()} · ${components.length > 1 ? `${components.join(' + ')}, somma di stime autonome` : components[0] === 'ordinario' ? 'netto di cassa ordinario' : components[0]}`), button('Esplora il dettaglio', () => showPayDetails(result)), el('p', { class: 'small muted', style: { margin: '18px 0 0' } }, `Netto contabile ${money(payment.netAccounting)} · differenza cassa ${money(payment.cashDifference)}`));
    root.append(renderGroupedLines(result), el('div', { class: 'two-column' }, hero, renderDonut(payment)));
    const netAdjustment = result.details?.['Variazione netta personalizzata'];
    const summary = card(el('h3', {}, 'Dal lordo al netto del pagamento'), amountRow('Lordo totale del mese', payment.gross, 'total'), amountRow('Contributi a tuo carico', payment.contributions), amountRow('Imposte (incl. sostitutiva)', payment.taxes), amountRow('Altre trattenute', payment.otherDeductions), amountRow('Netto contabile', payment.netAccounting, 'total'),
      Number(netAdjustment) ? amountRow('Rettifiche nette ordinarie (post-imposte)', netAdjustment) : null,
      amountRow('Arrotondamenti e riporti di cassa', payment.cashRounding), amountRow('Netto da pagare', payment.net, 'total'));
    const quantities = card(el('h3', {}, 'Ore e ratei ordinari'), el('div', { class: 'money-row' }, el('span', {}, 'Ore lavorate / retribuite'), el('strong', {}, `${number(result.workedHours)} / ${number(result.paidHours)} h`)),
      ...[['Ferie maturate', 'leave'], ['ROL maturati', 'rol'], ['Saldo ferie', 'leaveBalance'], ['Saldo ROL', 'rolBalance']].map(([label, key]) => el('div', { class: 'money-row' }, el('span', {}, label), el('strong', {}, hours(result.accruals?.[key])))));
    root.append(el('details', { class: 'card' }, el('summary', {}, 'Ore, ratei e riconciliazione di cassa'), el('div', { class: 'two-column', style: { marginTop: '18px' } }, summary, quantities)));
  } else if (result) {
    const empty = payment?.status === 'empty';
    root.append(card(el('h3', {}, empty ? 'Un mese ancora da scrivere' : 'Pagamento totale non disponibile'), notice(payment?.error || result.error || (empty ? 'Nessuna retribuzione calcolata per i giorni vuoti.' : 'Dati ordinari o mensilità aggiuntive incompleti: il totale mensile non è noto.'), empty ? 'info' : 'danger'), result.status === 'ok' ? el('div', {}, amountRow('Solo lordo ordinario noto · non è il totale', result.gross), amountRow('Solo netto ordinario noto · non è il totale', result.net), button('Dettagli ordinari', () => showPayDetails(result), 'button outline')) : button('Apri calendario', () => setSection('calendar'))));
  }
  if (state.selectedMonth === Number(yearData().thirteenthPaymentMonth || 12)) root.append(renderThirteenth());
  if (result?.fiscalBreakdown || result?.status === 'ok') root.append(renderFiscal(result));
  root.append(renderActualInputs(), el('details', { class: 'card' }, el('summary', {}, 'Malattia · dati documentati'), renderSickness()));
  root.append(el('p', { class: 'small muted' }, 'Stima informativa: nessun conguaglio annuo automatico. I valori reali servono solo al confronto e non modificano mai il calcolo.'));
}
function renderDonut(result) {
  const gross = Number(result.gross);
  const pieces = [{ label: 'Netto contabile', value: Number(result.netAccounting), color: '#224d3a' }, { label: 'Contributi', value: Number(result.contributions), color: '#b5c987' }, { label: 'Imposte', value: Number(result.taxes), color: '#e1d1ee' }, { label: 'Altre trattenute', value: Number(result.otherDeductions), color: '#e8c99a' }];
  const node = card(el('h3', {}, 'Come si compone il lordo'));
  if (!(gross > 0) || pieces.some(part => part.value < 0 || !Number.isFinite(part.value))) {
    node.append(el('p', { class: 'small muted' }, 'Ripartizione numerica: rettifiche o importi negativi non sono rappresentabili come quote di un anello.'), ...pieces.map(part => amountRow(part.label, part.value)), amountRow('Totale riconciliato al lordo', gross, 'total'));
    return node;
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 120 120'); svg.setAttribute('class', 'donut'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `Lordo ${money(gross)}: ${pieces.map(part => `${part.label} ${money(part.value)}, ${number(part.value / gross * 100)}%`).join(', ')}`);
  let offset = 0;
  for (const part of pieces) {
    const circle = document.createElementNS(svg.namespaceURI, 'circle');
    for (const [key, value] of Object.entries({ cx: 60, cy: 60, r: 46, fill: 'none', stroke: part.color, 'stroke-width': 14, pathLength: 100, 'stroke-dasharray': `${part.value / gross * 100} ${100 - part.value / gross * 100}`, 'stroke-dashoffset': -offset, transform: 'rotate(-90 60 60)' })) circle.setAttribute(key, value);
    svg.append(circle); offset += part.value / gross * 100;
  }
  for (const [text, y, cls] of [['LORDO', 54, 'chart-center'], [money(gross), 69, 'chart-center-value']]) { const label = document.createElementNS(svg.namespaceURI, 'text'); label.setAttribute('x', '60'); label.setAttribute('y', y); label.setAttribute('class', cls); label.textContent = text; svg.append(label); }
  node.append(el('div', { class: 'chart-wrap' }, svg, el('div', { class: 'chart-legend' }, pieces.map(part => el('div', { class: 'chart-key' }, el('i', { style: { background: part.color } }), el('span', {}, part.label), el('strong', {}, money(part.value), el('small', { class: 'chart-percent' }, `${number(part.value / gross * 100)}%`)))))));
  node.append(el('p', { class: 'small muted', style: { margin: '15px 0 0' } }, 'Quote del lordo, riconciliate al centesimo. Il netto di cassa è mostrato separatamente.'));
  return node;
}
function renderGroupedLines(result) {
  const groups = new Map();
  const names = { 'Ore ordinarie': 'Retribuzione ordinaria', 'Ferie godute': 'Quote ferie', 'ROL goduti': 'Quote ROL', 'Assemblea': 'Assemblea retribuita', 'Gettoni': 'Gettoni', 'Premio mensile': 'Premio mensile', 'Superminimo mensile': 'Superminimo' };
  for (const line of result.lines || []) {
    if (!Number(line.amount)) continue;
    const label = line.label.startsWith('Maggiorazione ') ? 'Maggiorazioni turni' : line.label.startsWith('Malattia ') ? 'Malattia' : ['Festività godute', 'Festività non godute', 'Patrono domenicale'].includes(line.label) ? 'Quote festive' : names[line.label] || line.label;
    if (!groups.has(label)) groups.set(label, {amount:0,hours:0});
    const group = groups.get(label);
    group.amount += Number(line.amount);
    if (label === 'Retribuzione ordinaria') group.hours += Number(line.quantity);
  }
  const node = card(el('h3', {}, 'Il tuo stipendio, in breve'));
  const order = ['Retribuzione ordinaria','Quote festive','Quote ferie','Quote ROL','Assemblea retribuita','Malattia','Maggiorazioni turni','Gettoni','Premio mensile','Superminimo'];
  for (const label of [...order,...[...groups.keys()].filter(key=>!order.includes(key))]) {
    const group = groups.get(label);
    if (group) node.append(amountRow(group.hours ? `${label} · ${number(group.hours)} h` : label, group.amount));
  }
  if (result.payment.includesThirteenth) node.append(amountRow('Tredicesima annuale', calculation.thirteenth.gross));
  if (result.payment.includesFourteenth) node.append(amountRow('Quattordicesima', result.fourteenth.gross));
  node.append(amountRow('Lordo finale del pagamento', result.payment.gross, 'total'));
  return node;
}
const detailLabels = {
  gross: 'Lordo', net: 'Netto di cassa', netAccounting: 'Netto contabile', workedHours: 'Ore lavorate', paidHours: 'Ore retribuite', contributions: 'Contributi', taxes: 'Imposte totali', otherDeductions: 'Altre trattenute', taxable: 'Imponibile fiscale', substituteTax: 'Imposta sostitutiva', detraction: 'Detrazione applicata', irpefGross: 'IRPEF lorda', irpefNet: 'IRPEF netta', carry: 'Riporto arrotondamento', usedAllowance: 'Plafond utilizzato nel mese', cumulativeTaxable: 'Imponibile progressivo', cumulativeAllowance: 'Plafond progressivo', marginalRate: 'Aliquota marginale', nextThreshold: 'Prossima soglia', shiftCounts: 'Conteggio turni', accruals: 'Ratei e saldi', details: 'Dati analitici', leave: 'Ferie maturate', rol: 'ROL maturati', thirteenthHours: 'Ore tredicesima', thirteenthGross: 'Lordo tredicesima maturato', leaveBalance: 'Saldo ferie', rolBalance: 'Saldo ROL', label: 'Voce', quantity: 'Quantità', rate: 'Tariffa', amount: 'Importo', lines: 'Voci', warnings: 'Avvisi', status: 'Stato', month: 'Mese', customRules: 'Regole personali', netAdjustments: 'Rettifiche nette', progressiveUncertain: 'Progressivi incerti', baseGross: 'Lordo base delle regole percentuali', sickness: 'Malattia', inps: 'Indennità INPS', employer: 'Integrazione azienda'
};
function humanLabel(key) { return detailLabels[key] || key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' '); }
function detailTree(value, label = 'Dettagli', depth = 0) {
  if (value !== null && typeof value === 'object') {
    const node = el('details', { class: 'detail-node', open: depth < 1 }, el('summary', {}, label));
    for (const [key, entry] of Object.entries(value)) node.append(detailTree(entry, Array.isArray(value) ? `Voce ${Number(key) + 1}` : humanLabel(key), depth + 1));
    return node;
  }
  return el('div', { class: 'detail-value' }, el('span', {}, label), el('span', {}, value == null ? 'Non disponibile' : typeof value === 'boolean' ? value ? 'Sì' : 'No' : String(value)));
}
function showPayDetails(result) {
  const contents = el('div', {}, el('p', { class: 'small muted' }, 'Importi in euro; quantità e aliquote sono indicate nelle rispettive voci. I dettagli provengono dal motore di calcolo locale.'), detailTree(result, monthTitle()), el('div', { class: 'form-actions' }, button('Chiudi dettaglio', closeDialog, 'button primary')));
  openDialog(`Dettaglio · ${monthTitle()}`, contents);
}
function renderFiscal(result) {
  const breakdown = result.fiscalBreakdown;
  const uncertain = breakdown?.certain === false || result.details?.progressiveUncertain;
  const node = card(el('h3', {}, 'La tua posizione fiscale'), el('p', { class: 'small' }, 'Il lordo non è l’imponibile IRPEF: si sottraggono contributi del lavoratore e basi tassate separatamente al 5%/15%; il progressivo riguarda i mesi indicati, non il netto pagato.'));
  if (uncertain) node.append(notice('Storico o tredicesima incompleti: il progressivo è incerto, non un totale confermato.', 'danger'));
  if (breakdown) node.append(el('p', { class: 'small muted' }, breakdown.fromMonth ? `Periodo di riconciliazione: ${MONTHS[Number(breakdown.fromMonth) - 1]} – ${MONTHS[Number(breakdown.throughMonth) - 1]} ${state.selectedYear}. Il valore iniziale precede questo periodo; eventuali ripartenze mensili lo sostituiscono.` : `Nessun movimento retributivo fino a ${MONTHS[Number(breakdown.throughMonth) - 1]} ${state.selectedYear}; è mostrato soltanto l’eventuale imponibile iniziale.`), amountRow('Imponibile iniziale (+)', breakdown.openingTaxable), amountRow('Lordo del periodo (+)', breakdown.gross), amountRow('Contributi del periodo (−)', breakdown.contributions), amountRow('Basi a imposta sostitutiva 5%/15% (−)', breakdown.substituteBases), amountRow('Imponibile ordinario riconciliato', breakdown.ordinaryTaxable, 'total'), el('p', { class: 'small muted' }, 'La tredicesima è compresa dal mese di attribuzione, una volta sola; non genera basi agevolate.'));
  node.append(el('div', { class: 'field-grid' }, el('div', {}, el('div', { class: 'stat-label' }, 'Imponibile progressivo'), el('strong', { class: 'stat-value' }, money(result.cumulativeTaxable))), el('div', {}, el('div', { class: 'stat-label' }, 'Aliquota marginale corrente'), el('strong', { class: 'stat-value' }, `${number(result.marginalRate)}%`))));
  if (result.nextThreshold != null && Number(result.nextThreshold) > 0) {
    const ratio = Math.min(100, Math.max(0, Number(result.cumulativeTaxable) / Number(result.nextThreshold) * 100));
    node.append(el('div', { class: 'progress-track', role: 'progressbar', 'aria-label': 'Progressione verso la prossima soglia fiscale', 'aria-valuemin': 0, 'aria-valuemax': Number(result.nextThreshold), 'aria-valuenow': Math.max(0, Math.min(Number(result.nextThreshold), Number(result.cumulativeTaxable))), 'aria-valuetext': `${money(result.cumulativeTaxable)} di ${money(result.nextThreshold)}` }, el('div', { class: 'progress-fill', style: { width: `${ratio}%` } })), el('p', { class: 'small muted' }, `Prossima soglia ${money(result.nextThreshold)}`));
  } else node.append(el('p', { class: 'small muted', style: { marginTop: '15px' } }, 'Nessuna soglia successiva indicata dal motore.'));
  const settings = { ...DEFAULT_SETTINGS, ...yearData().settings, ...yearData().months[pad(Number(result.month))]?.settings };
  node.append(el('p', { class: 'small muted' }, `Scaglioni marginali: ${number(settings.taxRate1)}% fino a ${money(settings.taxThreshold1)}, ${number(settings.taxRate2)}% fino a ${money(settings.taxThreshold2)}, poi ${number(settings.taxRate3)}%. Solo la parte eccedente entra nello scaglione successivo. Questo indicatore non è un conguaglio annuo.`));
  node.append(el('p', { class: 'small muted' }, `Plafond imponibile agevolato turni: ${money(result.cumulativeAllowance)} utilizzati su ${money(1500)}. Non è un bonus aggiuntivo.`));
  if (state.selectedYear !== 2026) node.append(notice(`Anno ${state.selectedYear}: viene riutilizzato il modello fiscale 2026, salvo i parametri modificati. Non è una previsione normativa verificata.`, 'info'));
  return node;
}
function renderActualInputs() {
  const data = monthData();
  const net = decimalInput(data.actualNet, { placeholder: 'Non inserito' });
  const gross = decimalInput(data.actualGross, { placeholder: 'Non inserito' });
  const result = monthResult();
  const { form } = formShell(error => {
    const actualNet = net.value.trim() ? decimalText(net.value) : null;
    const actualGross = gross.value.trim() ? decimalText(gross.value) : null;
    for (const value of [actualNet, actualGross]) if (value != null && (!Number.isFinite(Number(value)) || Number(value) < 0)) throw new Error('Inserisci importi non negativi oppure lascia vuoto. Zero è un valore valido.');
    change(draft => { Object.assign(ensureMonth(draft.years[draft.selectedYear]), { actualNet, actualGross }); }, { recalculate: false, message: 'Confronti reali aggiornati', errorNode: error });
  }, el('div', { class: 'field-grid' }, field('Netto reale (opzionale)', net, 'Solo confronto. Zero non equivale a dato mancante.'), field('Lordo reale (opzionale)', gross, 'Solo confronto. Non corregge la stima.')), el('div', { class: 'form-actions' }, el('button', { type: 'submit', class: 'button' }, 'Salva confronto')));
  const node = card(el('h3', {}, 'La busta reale, se vuoi'), el('p', { class: 'small muted' }, 'Inserisci solo gli importi che conosci. Non diventano mai obiettivi o ingredienti del calcolo.'), form);
  if (result?.payment?.status === 'ok') {
    for (const [label, actual, estimated] of [['Netto totale', data.actualNet, result.payment.net], ['Lordo totale', data.actualGross, result.payment.gross]]) if (actual != null && actual !== '') node.append(el('p', { class: 'small muted', style: { marginBottom: 0 } }, `${label}: stimato − reale ${money(Number(estimated) - Number(actual))} · ${Number(actual) === 0 ? 'percentuale n/d (reale zero)' : `${number((Number(estimated) - Number(actual)) / Math.abs(Number(actual)) * 100)}% del reale`}`));
  } else if (result?.payment && result.payment.status !== 'empty') node.append(notice('Confronto sospeso: il pagamento totale del mese non è noto. L’eventuale ordinario noto non sostituisce il totale.', 'info'));
  return node;
}
function renderSickness() {
  const existing = monthData().sickness;
  const node = card(el('h3', {}, 'Malattia: solo dati documentati'), el('p', { class: 'small muted' }, 'Il codice M non è una stima automatica. Puoi riportare gli importi mensili documentati, distinguendo indennità INPS (esente da contribuzione) e integrazione azienda (contributiva), oppure fornire lo storico completo degli eventi. Nessun netto obiettivo.'));
  const mode = select([['none', 'Nessun dato documentato'], ['amounts', 'Importi mensili documentati'], ['events', 'Eventi e calendario completi (avanzato)']], existing?.mode || 'none');
  const inps = decimalInput(existing?.mode === 'amounts' ? existing.inps : '', { placeholder: '0,00' });
  const employer = decimalInput(existing?.mode === 'amounts' ? existing.employer : '', { placeholder: '0,00' });
  const reference = input(existing?.mode === 'amounts' ? existing.reference : '', { placeholder: 'Fonte e periodo degli importi' });
  const json = el('textarea', { class: 'json-editor', spellcheck: false, value: existing?.mode === 'events' ? JSON.stringify(existing, null, 2) : '', placeholder: 'Incolla i dati documentati nello schema eventi, non importi o date ipotetici.' });
  const amountsFields = el('div', { class: 'field-grid' }, field('Indennità INPS del mese', inps, '€; esclusa dai contributi'), field('Integrazione azienda del mese', employer, '€; soggetta ai contributi'), el('div', { class: 'wide' }, field('Riferimento documentale', reference, 'Obbligatorio: prospetto, fonte o calcolo documentato. Non inserire dati sanitari.')));
  const schemaHelp = el('details', { class: 'parameter-group' }, el('summary', {}, 'Schema eventi e requisiti'), el('p', { class: 'small muted' }, 'mode: "events", historicalComplete: true. relationship: profile (somministrazione_2025 oppure federmeccanica_industria), hired (data), fixedTerm (booleano), end (data obbligatoria se TD, altrimenti null); opzionali missionEnd, seniorityFrom, probation: false, certifiedDisabilityExtension e previousInpsDays (anno → giorni).'), el('p', { class: 'small muted' }, 'events: elenco con id, start, end, rmgOrdinary e rmgAccruals (importi decimali), rmgReference (fonte obbligatoria). Per ogni nuovo evento a termine: workedDays12Months (intero). Opzionali relapseOf, shortEventExemption, certifiedExtendedProtection e hospitalizations [{start, end, dependents}].'), el('p', { class: 'small muted' }, 'calendar: un oggetto per ogni data dell’evento ancora in rapporto di lavoro, inclusi i riposi: {normalGross: "importo", working: booleano, paidHoliday: booleano, inpsEligible?: booleano, contributionRate?: "percentuale"}. normalGross è il lordo giornaliero garantito reale, non la paga oraria (0 per riposo non pagato). Serve tutta la storia rilevante: se non disponibile, usa gli importi documentati oppure lascia il mese incompleto.'));
  const eventsFields = el('div', {}, field('Dati eventi e calendario (JSON)', json, 'Solo schema dati, nessun codice eseguibile. Dati sanitari non necessari.'), schemaHelp);
  const updateMode = () => { amountsFields.hidden = mode.value !== 'amounts'; eventsFields.hidden = mode.value !== 'events'; };
  mode.addEventListener('change', updateMode); updateMode();
  const { form } = formShell(error => {
    let sickness = null;
    if (mode.value === 'amounts') {
      if (!inps.value.trim() || !employer.value.trim() || !reference.value.trim()) throw new Error('Per gli importi documentati servono entrambe le cifre (anche zero) e il riferimento.');
      const a = decimalText(inps.value), b = decimalText(employer.value);
      if (![a, b].every(value => Number.isFinite(Number(value)) && Number(value) >= 0)) throw new Error('Gli importi malattia devono essere numeri non negativi.');
      sickness = { mode: 'amounts', inps: a, employer: b, reference: reference.value.trim() };
    } else if (mode.value === 'events') {
      try { sickness = JSON.parse(json.value); } catch { throw new Error('JSON non valido: controlla parentesi, virgolette e virgole. I dati precedenti sono conservati.'); }
      if (!sickness || sickness.mode !== 'events' || sickness.historicalComplete !== true || !sickness.relationship || !Array.isArray(sickness.events) || !sickness.calendar) throw new Error('Servono mode events, storico completo dichiarato, relationship, events e calendar.');
    }
    change(draft => { const target = ensureMonth(draft.years[draft.selectedYear]); if (sickness) target.sickness = sickness; else delete target.sickness; }, { message: 'Dati malattia salvati; verifica gli avvisi del motore', errorNode: error });
  }, field('Modalità', mode), el('div', { style: { marginTop: '15px' } }, amountsFields, eventsFields), el('div', { class: 'form-actions' }, el('button', { type: 'submit', class: 'button' }, 'Salva dati malattia')));
  node.append(form);
  return node;
}
function renderStatistics() {
  const root = $('statistics-content');
  const results = calculation?.months || [];
  const available = results.filter(item => item.payment?.status === 'ok');
  const incomplete = results.filter(item => ['incomplete', 'error'].includes(item.payment?.status));
  const totals = calculation?.totals;
  root.replaceChildren();
  const statusNotice = calculationNotice(); if (statusNotice) root.append(statusNotice);
  if (state.selectedYear !== 2026) root.append(notice(`Anno ${state.selectedYear}: modello fiscale 2026 riutilizzato salvo i parametri modificati. Non è una previsione normativa verificata.`, 'info'));
  const partial = totals?.status === 'partial';
  const missingCount = totals?.incompleteMonths ?? incomplete.length;
  root.append(el('p', { class: 'small muted' }, `${state.selectedYear} · ${available.length} pagamenti calcolabili su 12. ${partial ? `${missingCount} mesi incompleti / in errore: i valori seguenti sono subtotali parziali, non il totale annuale completo.` : 'I mesi vuoti non vengono trattati come stipendi pari a zero.'}`));
  const caption = partial ? `Subtotale dei ${available.length} pagamenti noti · ${missingCount} mesi esclusi` : 'Pagamenti calcolabili · mensilità aggiuntive incluse una sola volta';
  const totalMoney = key => available.length ? money(totals?.[key]) : '—';
  root.append(el('div', { class: 'three-column' }, statCard('Lordo totale stimato', totalMoney('gross'), caption), statCard('Netto totale stimato', totalMoney('net'), `${caption} · somma di stime autonome`), statCard('Ore lavorate', hours(totals?.workedHours), 'Dati e ipotesi del calendario')));
  root.append(el('div', { class: 'three-column' }, statCard('Contributi', totalMoney('contributions'), partial ? 'Subtotale parziale' : ''), statCard('Imposte', totalMoney('taxes'), partial ? 'Subtotale parziale' : ''), statCard('Altre trattenute', totalMoney('otherDeductions'), partial ? 'Subtotale parziale' : '')));
  root.append(renderThirteenth());
  if (yearData().fourteenthEnabled) root.append(renderFourteenthAnnual());
  root.append(renderAnnualChart());
  const table = el('table', {}, el('caption', { class: 'sr-only' }, `Riepilogo mensile ${state.selectedYear}`), el('thead', {}, el('tr', {}, ['Mese', 'Ore lavorate', 'Lordo stima', 'Lordo reale', 'Δ lordo stimato − reale', 'Errore lordo %', 'Netto stima', 'Netto reale', 'Δ netto stimato − reale', 'Errore netto %', 'Contributi', 'Imposte'].map(text => el('th', { scope: 'col' }, text)))));
  const body = el('tbody');
  for (let month = 1; month <= 12; month++) {
    const result = calculation?.months?.find(item => Number(item.month) === month);
    const payment = result?.payment;
    const actual = yearData().months[pad(month)]?.actualNet;
    const matched = payment?.status === 'ok' && actual != null && actual !== '';
    const actualGross = yearData().months[pad(month)]?.actualGross;
    const grossMatched = payment?.status === 'ok' && actualGross != null && actualGross !== '';
    const status = payment?.status === 'incomplete' ? 'Totale incompleto' : payment?.status === 'error' ? 'Errore' : payment?.status === 'empty' ? 'Vuoto' : 'In attesa';
    body.append(el('tr', {},
      el('td', {}, button(`${MONTHS[month - 1]}${payment?.includesThirteenth ? ' · 13ª' : ''}${payment?.includesFourteenth ? ' · 14ª' : ''}`, () => { changeMonth(month); setSection('pay'); }, 'table-button')),
      el('td', {}, result?.status === 'ok' ? number(result.workedHours) : '—'),
      el('td', {}, payment?.status === 'ok' ? money(payment.gross) : status), el('td', {}, money(actualGross)),
      el('td', {}, grossMatched ? money(Number(payment.gross) - Number(actualGross)) : '—'),
      el('td', {}, grossMatched ? Number(actualGross) === 0 ? 'n/d' : `${number((Number(payment.gross) - Number(actualGross)) / Math.abs(Number(actualGross)) * 100)}%` : '—'),
      el('td', {}, payment?.status === 'ok' ? money(payment.net) : '—'), el('td', {}, money(actual)),
      el('td', {}, matched ? money(Number(payment.net) - Number(actual)) : '—'),
      el('td', {}, matched ? Number(actual) === 0 ? 'n/d' : `${number((Number(payment.net) - Number(actual)) / Math.abs(Number(actual)) * 100)}%` : '—'),
      el('td', {}, payment?.status === 'ok' ? money(payment.contributions) : '—'), el('td', {}, payment?.status === 'ok' ? money(payment.taxes) : '—')));
  }
  table.append(body);
  root.append(card(el('h3', {}, 'Mese per mese'), el('div', { class: 'table-scroll', tabIndex: 0, 'aria-label': 'Riepilogo mensile, scorribile orizzontalmente' }, table)));
  const comparisons = card(el('h3', {}, 'Confronti su mesi corrispondenti'), el('p', { class: 'small muted' }, 'Solo mesi con pagamento totale valido e importo reale inserito; la tredicesima entra solo nel mese di attribuzione. Scarto = stimato − reale; l’errore assoluto ignora il segno. Lordo e netto possono avere campioni differenti. Reale zero: percentuale n/d.'));
  for (const [label, actualKey, resultKey] of [['Netto di cassa', 'actualNet', 'net'], ['Lordo', 'actualGross', 'gross']]) {
    const matched = available.filter(item => { const actual = yearData().months[pad(Number(item.month))]?.[actualKey]; return actual != null && actual !== ''; });
    const actual = matched.reduce((total, item) => total + Number(yearData().months[pad(Number(item.month))][actualKey]), 0);
    const estimated = matched.reduce((total, item) => total + Number(item.payment[resultKey]), 0);
    const absolute = matched.reduce((total, item) => total + Math.abs(Number(yearData().months[pad(Number(item.month))][actualKey]) - Number(item.payment[resultKey])), 0);
    comparisons.append(el('h3', { style: { marginTop: '20px' } }, `${label} · ${matched.length} mesi`));
    if (!matched.length) { comparisons.append(el('p', { class: 'small muted' }, 'Nessun confronto disponibile. Aggiungi un importo reale nella sezione Stipendio.')); continue; }
    comparisons.append(amountRow('Totale reale, mesi corrispondenti', actual), amountRow('Totale stima, stessi mesi', estimated), amountRow('Scostamento totale stimato − reale', estimated - actual), amountRow('Somma degli errori assoluti mensili', absolute), amountRow('Errore assoluto medio mensile', absolute / matched.length), el('p', { class: 'small muted', style: { marginTop: '12px' } }, `Scarto percentuale sul totale reale: ${actual === 0 ? 'n/d (totale reale zero)' : `${number((estimated - actual) / Math.abs(actual) * 100)}%`}. Errori assoluti complessivi: ${actual === 0 ? 'n/d' : `${number(absolute / Math.abs(actual) * 100)}%`} del totale reale.`));
  }
  root.append(comparisons);
  const last = results.findLast(item => item.fiscalBreakdown || item.status === 'ok');
  if (last) root.append(renderFiscal(last));
}
function renderAnnualChart() {
  const values = MONTHS.map((label,index)=>{
    const result = calculation?.months?.find(item=>Number(item.month)===index+1);
    const actual = yearData().months[pad(index+1)]?.actualNet;
    return {label,month:index+1,estimated:result?.payment?.status==='ok'?Number(result.payment.net):null,actual:actual!=null&&actual!==''?Number(actual):null};
  });
  const maximum = Math.max(1,...values.flatMap(item=>[Math.abs(item.estimated||0),Math.abs(item.actual||0)]));
  return card(el('h3', {}, 'Il ritmo del tuo anno'), el('p', {class:'small muted'}, 'Netto stimato e reale · i mesi mancanti restano vuoti.'), el('div', {class:'annual-chart-key'}, el('span', {}, el('i', {class:'annual-swatch estimated'}), 'Stima'), el('span', {}, el('i', {class:'annual-swatch actual'}), 'Reale')), el('div', {class:'annual-net-chart'}, values.map(item=>el('div', {class:'annual-month'}, button(item.label.slice(0,3),()=>{changeMonth(item.month);setSection('pay');},'table-button'), el('div', {class:'annual-bar-pair','aria-label':`${item.label}: stima ${money(item.estimated)}, reale ${money(item.actual)}`}, ...[['estimated',item.estimated],['actual',item.actual]].map(([kind,value])=>el('div', {class:'annual-bar-track'}, el('div', {class:`annual-bar ${kind}`,title:money(value),style:{height:`${Math.max(0,value||0)/maximum*100}%`}})))), el('small', {}, money(item.estimated)), el('small', {class:'muted'}, money(item.actual))))));
}

function renderCycles() {
  const root = $('cycles-content');
  root.replaceChildren(notice('L’ancora lega il primo blocco a una data reale: la rotazione continua anche al cambio d’anno, senza ripartire da gennaio. I giorni generati sono pianificati, non osservati.', 'info'), notice('Il calendario di riferimento conserva compensativi ed eccezioni originali. Nei nuovi anni si prosegue la rotazione base: ferie, festività e compensativi non prevedibili non vengono inventati.', 'info'));
  const current = yearData()?.cycle;
  if (current) root.append(card(el('h3', {}, current.name), el('p', { class: 'small muted' }, `Rotazione attiva · ${state.selectedYear} · ancora ${dateObject(current.anchor).toLocaleDateString('it-IT')} · ${current.blocks.reduce((sum, block) => sum + Number(block.days), 0)} giorni per giro`), button('Riapplica al calendario', () => applyCycleDialog(current)), button('Salva una copia', () => editCycle(current, null), 'button outline', { style: { marginLeft: '8px' } })));
  if (!state.cycles.length) root.append(card(el('div', { class: 'empty-state' }, el('h3', {}, 'La tua prossima rotazione'), el('p', { class: 'small' }, 'Crea blocchi di turni e riposi, scegli l’ancora e riutilizzali quando vuoi.'), button('Crea la prima rotazione', () => editCycle(), 'button primary'))));
  for (const [index, cycle] of state.cycles.entries()) {
    const node = el('div', { class: 'card cycle-card' }, el('h3', {}, cycle.name), el('p', { class: 'small muted' }, `Ancora ${dateObject(cycle.anchor).toLocaleDateString('it-IT')} · ${cycle.blocks.reduce((sum, block) => sum + Number(block.days), 0)} giorni`), el('div', { class: 'cycle-blocks' }, cycle.blocks.map(block => el('span', { class: 'cycle-chip', style: shiftStyle(block.code) }, `${block.code || 'vuoto'} × ${block.days}${block.hours != null ? ` · ${number(block.hours)} h` : ''}`))), el('div', { class: 'actions' }, button(yearData() ? 'Applica all’anno' : 'Crea un anno', () => yearData() ? applyCycleDialog(cycle) : createYearDialog(), 'button primary'), button('Modifica', () => editCycle(cycle, index), 'button outline'), button('Duplica', () => editCycle({ ...structuredClone(cycle), name: `${cycle.name} · copia` }, null), 'button outline'), button('Elimina', () => {
      if (!confirm(`Eliminare la rotazione salvata “${cycle.name}”? I calendari già generati non cambiano.`)) return;
      change(draft => { draft.cycles.splice(index, 1); }, { recalculate: false, message: 'Rotazione salvata eliminata' });
    }, 'button small danger')));
    root.append(node);
  }
  root.append(card(el('h3', {}, 'Un nuovo anno, senza perdere il filo'), el('p', { class: 'small muted' }, 'Continua la rotazione dell’anno precedente, scegli una rotazione salvata o parti da un calendario vuoto. Parametri annuali copiati, nessun importo reale o eccezione mensile trascinati.'), button('Crea un anno', createYearDialog, 'button')));
  if (!yearData()) root.append(renderArchive());
}
function editCycle(existing = null, index = null) {
  const name = input(existing?.name || '', { required: true, maxLength: 100, placeholder: 'Es. Mattino · pomeriggio · notte' });
  const anchor = input(existing?.anchor || dateKey(state.selectedYear, 1, 1), { type: 'date', required: true });
  const blocks = el('div');
  function addBlock(block = { code: '1', days: 6, hours: '8' }) {
    const code = select(['0','1','2','3','R','C'].map(value=>[value,`${value} · ${SHIFT_LABELS[value]}`]),block.code);
    const days = input(block.days, { type: 'number', min: 1, max: 366, step: 1, required: true });
    const hours = decimalInput(block.hours, { placeholder: '8' });
    const row = el('div', { class: 'block-row' }, field('Turno', code), field('Giorni', days), field('Ore / giorno', hours), button('×', () => row.remove(), 'icon-button', { 'aria-label': 'Rimuovi blocco' }));
    row.readBlock = () => {
      const duration = Number(days.value);
      const value = hours.value.trim() ? decimalText(hours.value) : null;
      if (!Number.isInteger(duration) || duration < 1 || duration > 366) throw new Error('Ogni blocco deve durare da 1 a 366 giorni.');
      if (value != null && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 8)) throw new Error('Le ore del blocco devono essere comprese tra 0 e 8.');
      return { code: code.value, days: duration, hours: value };
    };
    blocks.append(row);
  }
  for (const block of existing?.blocks || [{ code: '1', days: 6, hours: '8' }, { code: 'R', days: 2, hours: '0' }]) addBlock(block);
  const { form } = formShell(error => {
    const result = { name: name.value.trim(), anchor: anchor.value, blocks: [...blocks.children].map(row => row.readBlock()) };
    if (!result.name || !result.anchor || !result.blocks.length) throw new Error('Inserisci nome, data d’ancora e almeno un blocco.');
    if (change(draft => { if (index == null) draft.cycles.push(result); else draft.cycles[index] = result; }, { recalculate: false, message: 'Rotazione salvata; applicala per aggiornare il calendario', errorNode: error })) closeDialog();
  }, el('div', { class: 'field-grid' }, field('Nome della rotazione', name), field('Inizio del primo blocco (ancora)', anchor)), el('p', { class: 'small muted', style: { marginTop: '16px' } }, 'I blocchi si ripetono in questo ordine, prima e dopo l’ancora. Aggiungili nell’ordine desiderato. Salvare non modifica i calendari già creati.'), blocks, button('+ Aggiungi blocco', () => addBlock(), 'button small outline'), formActions('Salva rotazione'));
  openDialog(index == null ? 'Nuova rotazione' : 'Modifica rotazione', form);
}
function applyCycleDialog(cycle) {
  const preserve = check('Conserva giorni osservati e modifiche manuali', true);
  const start = input(dateKey(state.selectedYear, 1, 1), { type: 'date', required: true });
  const end = input(dateKey(state.selectedYear, 12, 31), { type: 'date', required: true });
  const { form } = formShell(error => {
    if (!start.value || !end.value || start.value > end.value || !start.value.startsWith(`${state.selectedYear}-`) || !end.value.startsWith(`${state.selectedYear}-`)) throw new Error('Scegli un intervallo valido nell’anno selezionato.');
    if (!preserve.input.checked && !confirm('Confermi la sostituzione anche dei giorni osservati e delle modifiche manuali nell’intervallo?')) return;
    if (change(draft => {
      const target = draft.years[draft.selectedYear];
      const generated = generate(draft.selectedYear, cycle);
      for (const [key, day] of Object.entries(generated)) if (key >= start.value && key <= end.value && !(preserve.input.checked && ['manual', 'observed'].includes(target.days[key]?.source))) target.days[key] = day;
      target.cycle = structuredClone(cycle);
    }, { message: 'Rotazione applicata', errorNode: error })) closeDialog();
  }, notice(`Applica “${cycle.name}” al ${state.selectedYear}. L’ancora ${cycle.anchor} rimane invariata. Le impostazioni e i confronti reali non cambiano.`, 'info'), el('div', { class: 'field-grid' }, field('Dal', start), field('Al', end)), el('div', { style: { marginTop: '16px' } }, preserve.node), formActions('Applica rotazione'));
  openDialog('Applica al calendario', form);
}
function createYearDialog() {
  const years = Object.keys(state.years).sort((a, b) => Number(b) - Number(a));
  const suggested = !yearData() ? state.selectedYear : years.length ? Math.min(2100, Number(years[0]) + 1) : localToday().year;
  const year = input(suggested, { type: 'number', min: 2000, max: 2100, required: true });
  const mode = select([...(years.length ? [['continue', 'Continua la rotazione dell’anno precedente']] : []), ...(state.cycles.length ? [['cycle', 'Usa una rotazione salvata']] : []), ['empty', 'Calendario vuoto']], yearData()?.cycle ? 'continue' : state.cycles.length ? 'cycle' : 'empty');
  const cycle = select(state.cycles.length ? state.cycles.map((item, index) => [index, item.name]) : [['', 'Nessuna rotazione salvata']], 0);
  const copy = select(years.length ? years.map(value => [value, `Parametri dal ${value}`]) : [['', 'Parametri predefiniti · nessun anno da copiare']], years.length ? state.selectedYear : '', { disabled: !years.length });
  const cycleField = field('Rotazione salvata', cycle);
  const sync = () => { cycleField.hidden = mode.value !== 'cycle'; };
  mode.addEventListener('change', sync); sync();
  const { form } = formShell(error => {
    const value = Number(year.value);
    if (!Number.isInteger(value) || value < 2000 || value > 2100) throw new Error('Inserisci un anno tra 2000 e 2100.');
    if (state.years[String(value)]) throw new Error('Questo anno esiste già. Selezionalo dal menu in alto: nessun dato è stato sostituito.');
    if (mode.value === 'cycle' && !state.cycles[Number(cycle.value)]) throw new Error('Crea prima una rotazione salvata oppure scegli un calendario vuoto.');
    if (mode.value === 'continue' && !state.years[String(value - 1)]?.cycle) throw new Error('L’anno immediatamente precedente non ha una rotazione attiva. Scegli una rotazione salvata o un calendario vuoto.');
    if (change(draft => { newYear(draft, value, { mode: mode.value, cycle: mode.value === 'cycle' ? draft.cycles[Number(cycle.value)] : undefined, copyFrom: Number(copy.value) }); draft.selectedYear = value; }, { message: `Anno ${value} creato`, errorNode: error })) closeDialog();
  }, notice('Ogni anno diverso dal 2026 riutilizza il modello fiscale 2026, salvo le tue modifiche: non è una previsione normativa verificata. Nessun mese storico o confronto reale viene copiato.', 'info'), el('div', { class: 'field-grid' }, field('Nuovo anno', year), field('Parametri annuali', copy), el('div', { class: 'wide' }, field('Calendario iniziale', mode)), el('div', { class: 'wide' }, cycleField)), formActions('Crea anno'));
  openDialog('Un nuovo anno', form);
}
function renderSettings() {
  const root = $('settings-content');
  if (!state.years[String(settingsYear)]) settingsYear = state.selectedYear;
  settingsMonths ||= [state.selectedMonth];
  const targetYear = settingsYear;
  const annual = settingsScope === 'annual';
  const target = state.years[String(targetYear)];
  const months = annual ? null : [...settingsMonths];
  const dirty = new Set();
  const controls = [];
  let form;
  let previewTimer;
  const retarget = (action, restore) => {
    if (!discardOtherSettingsChanges()) { restore(); return; }
    clearTimeout(previewTimer);
    action();
    renderSettings();
  };
  const yearControl = select(Object.keys(state.years).sort((a, b) => Number(a) - Number(b)).map(year => [year, year]), targetYear, { 'aria-label': 'Anno destinatario dei parametri' });
  yearControl.addEventListener('change', () => retarget(() => { settingsYear = Number(yearControl.value); }, () => { yearControl.value = String(targetYear); }));
  const scope = select([['annual', 'Base annuale'], ['month', 'Uno o più mesi']], settingsScope);
  scope.addEventListener('change', () => retarget(() => { settingsScope = scope.value; }, () => { scope.value = annual ? 'annual' : 'month'; }));
  const monthChoices = el('fieldset', { class: 'month-targets' }, el('legend', {}, 'Mesi destinatari'));
  if (!annual) {
    for (let month = 1; month <= 12; month++) {
      const choice = check(MONTHS[month - 1], settingsMonths.includes(month));
      choice.input.addEventListener('change', () => retarget(() => { settingsMonths = choice.input.checked ? [...settingsMonths, month].sort((a, b) => a - b) : settingsMonths.filter(value => value !== month); }, () => { choice.input.checked = months.includes(month); }));
      monthChoices.append(choice.node);
    }
    monthChoices.append(button('Tutti i mesi', () => retarget(() => { settingsMonths = MONTHS.map((_, index) => index + 1); }, () => {}), 'button small outline'), button('Nessun mese', () => retarget(() => { settingsMonths = []; }, () => {}), 'button small outline'));
  }
  const destination = annual ? `Base annuale ${targetYear}` : `${targetYear} · ${months.length ? months.map(month => MONTHS[month - 1]).join(', ') : 'nessun mese selezionato'}`;
  root.replaceChildren(card(el('h3', {}, 'Destinazione dei parametri'), el('p', { class: 'small muted' }, 'Scegli un anno già creato e la base annuale oppure uno o più mesi. Il calendario aperto non cambia. Si salvano solo i campi modificati, senza sostituire gli altri valori.'), el('div', { class: 'settings-toolbar' }, field('Anno destinatario', yearControl), field('Ambito', scope)), !annual ? monthChoices : null, el('p', { class: 'settings-destination' }, destination)));
  const sources = annual ? [target.settings] : months.map(month => target.months[pad(month)]?.settings || {});
  const inherited = { ...DEFAULT_SETTINGS, ...target.settings };
  const common = values => values.length && values.every(value => value === values[0]) ? { mixed: false, value: values[0] } : { mixed: true, value: null };
  const readPatch = () => {
    const patch = {};
    const assign = ({ key, type, control, label, manualValue }) => {
      const value = (key.startsWith('tariff') ? manualValue : control.value).trim();
      if (!value) patch[key] = null;
      else if (type === 'boolean') {
        if (value !== 'mixed') patch[key] = value === 'true';
      } else {
        const normalized = decimalText(value);
        if (!Number.isFinite(Number(normalized))) throw new Error(`Valore non valido: ${label}.`);
        patch[key] = normalized;
      }
    };
    for (const item of controls) if (dirty.has(item.key) && !item.key.startsWith('tariff')) assign(item);
    const effective = candidates(patch);
    if (effective.length && effective.every(settings => settings.automaticPremiums === false)) {
      for (const item of controls) if (dirty.has(item.key) && item.key.startsWith('tariff')) assign(item);
    }
    return patch;
  };
  const candidates = patch => {
    const updated = source => {
      const settings = { ...source };
      for (const [key, value] of Object.entries(patch)) { if (value == null) delete settings[key]; else settings[key] = value; }
      return settings;
    };
    return annual ? [{ ...DEFAULT_SETTINGS, ...updated(target.settings) }] : sources.map(source => ({ ...inherited, ...updated(source) }));
  };
  const previewStatus = el('p', { class: 'small muted premium-preview', role: 'status' });
  const updatePreview = async () => {
    if (!root.contains(previewStatus)) return;
    const revision = ++premiumPreviewRevision;
    try {
      const effective = candidates(readPatch());
      const manual = effective.length > 0 && effective.every(settings => settings.automaticPremiums === false);
      for (const item of controls.filter(item => item.key.startsWith('tariff'))) {
        item.control.disabled = !manual;
        if (manual) {
          item.control.value = item.manualValue;
          item.control.placeholder = item.placeholder;
          item.help.textContent = item.originalHelp;
        }
      }
      if (!effective.length) { previewStatus.textContent = 'Seleziona almeno un mese per visualizzare le maggiorazioni.'; return; }
      previewStatus.textContent = 'Aggiornamento delle tariffe contrattuali…';
      const previews = await Promise.all(effective.map(settings => previewPremiums(settings)));
      if (revision !== premiumPreviewRevision || !root.contains(previewStatus)) return;
      for (const item of controls.filter(item => item.key.startsWith('tariff'))) {
        const rate = common(previews.map(preview => preview.rates[item.key.slice(6)]));
        if (!manual) {
          item.control.value = rate.mixed ? '' : rate.value ?? '';
          item.control.placeholder = rate.mixed ? 'Tariffe diverse nei mesi selezionati' : 'Non disponibile';
          item.help.textContent = '€/ora · calcolata; modificabile solo in modalità manuale';
        }
      }
      const base = common(previews.map(preview => preview.monthlyBase));
      previewStatus.textContent = manual ? 'Modalità manuale: si applicano le tariffe esplicite. Modifica solo quelle che vuoi sostituire.' : `Maggiorazioni automatiche${base.mixed ? ' · basi mensili diverse nei mesi selezionati' : ` · base mensile ${money(base.value)}`}. Superminimo escluso. Le tariffe calcolate non vengono salvate come eccezioni.`;
      if (!manual && effective.some(settings => settings.automaticPremiums === false)) previewStatus.textContent += ' Modalità diverse nei mesi selezionati: scegli esplicitamente la modalità per modificarne le tariffe.';
    } catch (problem) {
      if (revision === premiumPreviewRevision && root.contains(previewStatus)) {
        previewStatus.textContent = `Anteprima maggiorazioni non disponibile: ${errorText(problem)}`;
        for (const item of controls.filter(item => item.key.startsWith('tariff') && item.control.disabled)) { item.control.value = ''; item.control.placeholder = 'Anteprima non disponibile'; }
      }
    }
  };
  const groups = parameterGroups.map(([title, parameters], index) => {
    const fields = parameters.map(([key, label, help, type]) => {
      const saved = common(sources.map(source => source[key] ?? null));
      const effective = common((annual ? [{ ...DEFAULT_SETTINGS, ...target.settings }] : sources.map(source => ({ ...inherited, ...source }))).map(settings => settings[key] ?? null));
      const inheritedValue = annual ? DEFAULT_SETTINGS[key] : inherited[key];
      let control;
      const inheritLabel = `${annual ? 'Predefinito' : 'Eredita'}: ${type === 'boolean' ? inheritedValue ? 'attivo' : 'disattivo' : inheritedValue ?? 'non specificato'}`;
      if (type === 'boolean') control = select([...(saved.mixed ? [['mixed', 'Valori diversi · invariati']] : []), ['', inheritLabel], ['true', 'Attivo'], ['false', 'Disattivo']], saved.mixed ? 'mixed' : saved.value == null ? '' : String(saved.value));
      else control = decimalInput(saved.mixed ? '' : saved.value ?? '', { placeholder: saved.mixed || effective.mixed ? 'Valori diversi · invariati' : inheritLabel });
      const node = field(label, control, help);
      const item = { key, type, control, label, manualValue: control.value, placeholder: control.placeholder, help: node.lastChild, originalHelp: help };
      controls.push(item);
      const edited = () => {
        dirty.add(key);
        form.dataset.dirty = 'true';
        if (key.startsWith('tariff')) item.manualValue = control.value;
        if (['payRate', 'payDivisor', 'premiumDivisor', 'automaticPremiums'].includes(key) || key.startsWith('tariff')) {
          ++premiumPreviewRevision;
          clearTimeout(previewTimer);
          previewTimer = setTimeout(updatePreview, 180);
        }
      };
      control.addEventListener('input', edited);
      control.addEventListener('change', edited);
      return node;
    });
    return el('details', { class: 'parameter-group', open: index === 0, 'data-parameter-group': title }, el('summary', {}, title), title === 'Maggiorazioni orarie' ? previewStatus : null, el('div', { class: 'field-grid' }, fields));
  });
  ({ form } = formShell(error => {
    if (!annual && !months.length) throw new Error('Seleziona almeno un mese destinatario.');
    const patch = readPatch();
    if (!Object.keys(patch).length) { toast('Nessun parametro modificato.'); return; }
    if (!discardOtherSettingsChanges(form)) return;
    change(draft => applySettings(draft, { year: targetYear, months, patch }), { message: `Parametri salvati · ${destination}`, errorNode: error, recalculate: targetYear === state.selectedYear });
  }, ...groups, el('div', { class: 'form-actions' }, el('button', { type: 'submit', class: 'button primary' }, 'Salva campi modificati'))));
  root.append(card(notice(annual ? 'Base annuale: campo svuotato = valore predefinito. I mesi con eccezioni proprie le conservano.' : 'Mesi selezionati: campo svuotato = eredita la base annuale. Valori diversi restano invariati finché non modifichi quel campo. Zero è un valore esplicito.', 'info'), form));
  if (targetYear !== 2026) root.append(notice(`Il ${targetYear} usa il modello 2026: aggiorna i parametri sulla base di fonti verificate, non considerarlo una previsione normativa.`, 'info'));
  root.append(renderFourteenthSettings(targetYear), renderRules(targetYear), renderArchive());
  updatePreview();
}
function renderRules(targetYear = state.selectedYear) {
  const target = state.years[String(targetYear)];
  const node = card(el('div', { class: 'flex-between' }, el('h3', {}, `Regole personali · ${targetYear}`), button('+ Nuova regola', () => editRule(null, null, targetYear), 'button small')), el('p', { class: 'small muted' }, 'Voci personali senza validazione legale. Le percentuali usano il lordo base prima di tutte le regole (nessun effetto a cascata). Una rettifica netta è post-imposte, non una detrazione fiscale.'));
  if (!target.rules.length) node.append(el('p', { class: 'small muted' }, 'Nessuna regola personale per questo anno.'));
  for (const [index, rule] of target.rules.entries()) {
    const months = rule.months?.length === 12 ? 'tutti i mesi' : (rule.months || []).map(month => MONTHS[month - 1].slice(0, 3)).join(', ');
    const toggle = check(rule.enabled !== false ? 'Attiva' : 'Disattivata', rule.enabled !== false);
    toggle.input.addEventListener('change', () => change(draft => { draft.years[String(targetYear)].rules[index].enabled = toggle.input.checked; }, { message: 'Regola aggiornata', recalculate: targetYear === state.selectedYear }));
    node.append(el('div', { class: `rule-card${rule.enabled === false ? ' disabled' : ''}` }, el('div', { class: 'flex-between' }, el('h3', {}, rule.label), toggle.node), el('p', {}, `${ruleKinds[rule.kind]} · ${rule.kind === 'grossPercent' ? `${number(rule.amount)}%` : money(rule.amount)} · ${months}${rule.shift != null ? ` · turno ${rule.shift || 'vuoto'}` : ''}${rule.from ? ` · dal ${rule.from}` : ''}${rule.to ? ` · al ${rule.to}` : ''}${rule.weekdays?.length ? ` · ${rule.weekdays.map(day => weekdays[day].slice(0, 3)).join(', ')}` : ''}`), el('div', { class: 'actions' }, button('Modifica', () => editRule(rule, index, targetYear), 'button small outline'), button('Elimina regola', () => {
      if (confirm(`Eliminare la regola “${rule.label}”?`)) change(draft => { draft.years[String(targetYear)].rules.splice(index, 1); }, { message: 'Regola eliminata', recalculate: targetYear === state.selectedYear });
    }, 'button small danger'))));
  }
  return node;
}
function editRule(existing = null, index = null, targetYear = state.selectedYear) {
  const name = input(existing?.label || '', { required: true, maxLength: 150 });
  const kind = select(Object.entries(ruleKinds), existing?.kind || 'grossFixed');
  const amount = decimalInput(existing?.amount || '', { required: true, placeholder: 'Anche negativo' });
  const shift = select([['all', 'Tutti i turni / assenze'], ...codes.map(code => [`shift:${code}`, code ? `${code} · ${SHIFT_LABELS[code]}` : 'Solo giorni senza turno'])], existing?.shift == null ? 'all' : `shift:${existing.shift}`);
  const start = input(existing?.from || '', { type: 'date' });
  const end = input(existing?.to || '', { type: 'date' });
  const enabled = check('Regola attiva', existing?.enabled !== false);
  const months = MONTHS.map((name, i) => ({ value: i + 1, ...check(name, existing ? (existing.months || []).includes(i + 1) : true) }));
  const days = weekdays.map((name, i) => ({ value: i, ...check(name, !existing?.weekdays?.length || existing.weekdays.includes(i)) }));
  const { form } = formShell(error => {
    const selectedMonths = months.filter(item => item.input.checked).map(item => item.value);
    const selectedDays = days.filter(item => item.input.checked).map(item => item.value);
    if (!name.value.trim() || !amount.value.trim() || !Number.isFinite(Number(decimalText(amount.value)))) throw new Error('Inserisci un nome e un importo numerico valido.');
    if (!selectedMonths.length || !selectedDays.length) throw new Error('Seleziona almeno un mese e un giorno della settimana.');
    if (start.value && end.value && start.value > end.value) throw new Error('La data finale deve essere successiva o uguale a quella iniziale.');
    const rule = { id: existing?.id || uniqueId(), label: name.value.trim(), kind: kind.value, amount: decimalText(amount.value), months: selectedMonths, from: start.value || null, to: end.value || null, shift: shift.value === 'all' ? null : shift.value.slice(6), weekdays: selectedDays, enabled: enabled.input.checked };
    if (change(draft => { if (index == null) draft.years[String(targetYear)].rules.push(rule); else draft.years[String(targetYear)].rules[index] = rule; }, { message: `Regola personale salvata · ${targetYear}`, errorNode: error, recalculate: targetYear === state.selectedYear })) closeDialog();
  }, el('div', { class: 'field-grid' }, el('div', { class: 'wide' }, field('Nome della voce', name)), field('Tipo di regola', kind), field('Importo / percentuale', amount, 'Valori negativi consentiti; il lordo imponibile finale non può essere negativo.'), el('div', { class: 'wide' }, field('Turno o assenza', shift)), field('Dal (facoltativo)', start), field('Al (facoltativo)', end)), el('fieldset', { class: 'field-group', style: { marginTop: '18px' } }, el('legend', {}, 'Mesi di applicazione'), el('div', { class: 'check-grid' }, months.map(item => item.node))), el('fieldset', { class: 'field-group' }, el('legend', {}, 'Giorni di applicazione'), el('div', { class: 'check-grid' }, days.map(item => item.node))), enabled.node, notice('Importi fissi: una volta per mese applicabile. Voci orarie: solo ore dei giorni corrispondenti ai filtri. Percentuale: lordo base prima delle regole, senza cascata. Rettifica netta: movimento post-imposte, non agevolazione fiscale.', 'info'), formActions('Salva regola'));
  openDialog(index == null ? 'Nuova regola personale' : 'Modifica regola', form);
}
function downloadBackup() {
  const blob = new Blob([toBackup(state)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = el('a', { href: url, download: `meloncino-backup-${todayKey()}.json` });
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function renderArchive() {
  const file = el('input', { type: 'file', accept: '.json,application/json', class: 'sr-only', 'aria-label': 'Scegli backup JSON da importare', onchange: async () => {
    const selected = file.files?.[0]; if (!selected) return;
    try { const imported = fromBackup(await selected.text()); importDialog(imported); } catch (error) { showError(`Importazione non riuscita: ${errorText(error)}. I dati attuali non sono cambiati.`); }
    file.value = '';
  } });
  return card(el('h3', {}, 'I tuoi dati, solo tuoi'), el('p', { class: 'small muted' }, `Archivio locale · formato v${state.version}. Nessun account, nessun invio al server. Un backup contiene turni, note, parametri e valori reali: conservalo in un luogo privato. La pulizia del browser può cancellare i dati.`), file,
    el('div', { class: 'actions' }, button('Esporta backup', () => { try { downloadBackup(); toast('Backup esportato'); } catch (error) { showError(error); } }), button('Importa backup', () => file.click(), 'button outline'), button('Elimina anno', deleteYearDialog, 'button danger', { disabled: !yearData() }), button('Ripristina dati iniziali', resetDialog, 'button outline')),
    el('div', { style: { marginTop: '23px' } }, el('h3', {}, 'Disponibile anche senza rete'), el('p', { class: 'small muted' }, 'Dopo il primo download completo, calendario e motore di calcolo funzionano offline. Con la connessione puoi controllare le nuove versioni senza cancellare i tuoi dati.'), button(offlineBusy ? 'Controllo aggiornamenti…' : offlineReady ? 'Controlla aggiornamenti app' : 'Prepara utilizzo offline', prepareLocalOffline, 'button outline', { disabled: offlineBusy, 'data-offline-action': '' })));
}
function importDialog(imported) {
  const backup = check('Scarica prima un backup dell’archivio attuale', true);
  const confirmation = check('Confermo di sostituire l’intero archivio locale', false);
  const { form } = formShell(error => {
    if (!confirmation.input.checked) throw new Error('Conferma la sostituzione per continuare.');
    try {
      if (backup.input.checked) downloadBackup();
      save(imported, { replace: true });
      state = imported;
      calculation = null;
      $('app-error').hidden = true;
      scheduleCalculation(); render(); closeDialog(); toast('Backup importato');
    } catch (problem) { error.textContent = `Importazione non riuscita: ${errorText(problem)}. I dati precedenti sono conservati.`; error.hidden = false; }
  }, notice(`Il backup contiene ${Object.keys(imported.years).length ? `gli anni ${Object.keys(imported.years).join(', ')}` : 'nessun anno'} e ${imported.cycles.length} rotazioni. La sostituzione riguarda solo questo sito, non altri dati del browser.`, 'info'), el('div', { class: 'stack' }, backup.node, confirmation.node), formActions('Sostituisci archivio'));
  openDialog('Importa il tuo archivio', form);
}
function deleteYearDialog() {
  if (!yearData()) return;
  const target = select(Object.keys(state.years).sort((a, b) => Number(a) - Number(b)).map(year => [year, year]), state.selectedYear);
  const backup = check('Scarica prima un backup dell’intero archivio', true);
  const confirmation = check('Confermo di eliminare definitivamente l’anno selezionato', false);
  target.addEventListener('change', () => { confirmation.input.checked = false; });
  const { form } = formShell(error => {
    const year = Number(target.value);
    if (!confirmation.input.checked) throw new Error('Conferma esplicitamente l’eliminazione dell’anno selezionato.');
    if (backup.input.checked) downloadBackup();
    if (change(draft => deleteYear(draft, year), { message: `Anno ${year} eliminato`, errorNode: error })) closeDialog();
  }, notice('Verranno eliminati tutti i giorni, i parametri, le regole e i confronti reali del solo anno scelto. Gli altri anni e le rotazioni salvate restano. Puoi eliminare anche l’ultimo anno; nessun dato iniziale verrà ripristinato. Operazione annullabile solo importando un backup.', 'danger'), field('Anno da eliminare', target), el('div', { class: 'stack', style: { marginTop: '18px' } }, backup.node, confirmation.node), formActions('Elimina anno'));
  openDialog('Elimina un anno dall’archivio', form);
}
function resetDialog() {
  const backup = check('Scarica prima un backup dei miei dati', true);
  const confirmation = check('Confermo di cancellare le modifiche, gli anni creati e i valori reali', false);
  const { form } = formShell(error => {
    if (!confirmation.input.checked) throw new Error('Conferma la cancellazione per continuare.');
    try {
      const clean = validate(freshState());
      if (backup.input.checked) downloadBackup();
      reset();
      state = clean;
      calculation = null;
      $('app-error').hidden = true;
      scheduleCalculation(); render(); closeDialog(); toast('Ripristinata la base personale iniziale');
    } catch (problem) { error.textContent = errorText(problem); error.hidden = false; }
  }, notice('Ripristina il calendario personale e i parametri iniziali. Elimina soltanto l’archivio Meloncino su questo dispositivo; gli anni eliminati saranno ricreati solo con questo ripristino esplicito. Non è annullabile senza un backup.', 'danger'), el('div', { class: 'stack' }, backup.node, confirmation.node), formActions('Ripristina dati iniziali'));
  openDialog('Ripartire dalla base', form);
}
function updateConnection(text = '') {
  $('offline-state').textContent = text || (navigator.onLine ? offlineReady ? 'Pronto offline' : 'Solo locale' : offlineReady ? 'Offline · pronto' : 'Senza rete');
}
async function prepareLocalOffline() {
  if (offlineBusy) return;
  offlineBusy = true; updateConnection('Download offline…');
  updateOfflineButtons();
  try {
    offlineReady = !!(await prepareOffline());
    if (!offlineReady) throw new Error('Preparazione offline non completata. Riconnettiti e riprova.');
    updateConnection();
  } catch (error) { updateConnection('Offline non pronto'); showError(`Preparazione offline: ${errorText(error)}. Il calendario locale resta disponibile.`); }
  finally { offlineBusy = false; updateOfflineButtons(); }
}
function updateOfflineButtons() {
  for (const node of document.querySelectorAll('[data-offline-action]')) {
    node.disabled = offlineBusy;
    node.textContent = offlineBusy ? 'Controllo aggiornamenti…' : offlineReady ? 'Controlla aggiornamenti app' : 'Prepara utilizzo offline';
  }
}
document.addEventListener('input', event => { const form = event.target.closest('form'); if (form) form.dataset.dirty = 'true'; });
document.addEventListener('change', event => { const form = event.target.closest('form'); if (form) form.dataset.dirty = 'true'; });

$('dialog-close').addEventListener('click', closeDialog);
$('editor-dialog').addEventListener('click', event => { if (event.target !== $('editor-dialog')) return; const rect = $('editor-dialog').getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDialog(); });
$('editor-dialog').addEventListener('close', () => { if (pendingToday) showCurrentCalendar(); });
for (const node of document.querySelectorAll('[data-section]')) node.addEventListener('click', () => setSection(node.dataset.section));
window.addEventListener('hashchange', () => setSection(location.hash.slice(1)));
$('year-select').addEventListener('change', event => change(draft => { draft.selectedYear = Number(event.target.value); }));
$('new-year').addEventListener('click', () => state && createYearDialog());
$('delete-year').addEventListener('click', () => state && deleteYearDialog());
$('batch-edit').addEventListener('click', () => state && editBatch());
$('add-cycle').addEventListener('click', () => state && editCycle());
window.addEventListener('online', () => updateConnection());
window.addEventListener('offline', () => updateConnection());
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); deferredInstall = event; $('install').hidden = false; });
window.addEventListener('appinstalled', () => { deferredInstall = null; $('install').hidden = true; toast('Meloncino installato'); });
$('install').addEventListener('click', async () => {
  if (!deferredInstall) return;
  const prompt = deferredInstall; deferredInstall = null; $('install').hidden = true;
  try { await prompt.prompt(); await prompt.userChoice; } catch (error) { showError(error); }
});
onEngineStatus(status => {
  if (status.phase === 'loading') $('engine-status').textContent = status.message || 'Avvio del motore locale…';
  else if (status.phase === 'error') $('engine-status').textContent = status.message || 'Motore non disponibile; i dati locali sono conservati.';
  else if (!calculating) $('engine-status').textContent = 'Motore locale pronto';
});
async function boot() {
  try {
    const loaded = await load();
    state = loaded.state;
    if (loaded.error) showError(`Archivio locale: ${errorText(loaded.error)}. Puoi importare un backup dai Parametri; nessun dato viene cancellato automaticamente.`);
    showCurrentCalendar({ recalculate: true });
    updateConnection();
    watchLocalDate({ onResume: () => showCurrentCalendar(), onDateChange: () => showCurrentCalendar() });
    prepareLocalOffline();
  } catch (error) {
    $('engine-status').textContent = 'Avvio non riuscito';
    showError(`Impossibile caricare i dati: ${errorText(error)}. Ricarica la pagina; l’archivio non viene cancellato.`);
  }
}
boot();
