const pad = value => String(value).padStart(2, '0');

export function localToday(now = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  return { year, month, day, key: `${year}-${pad(month)}-${pad(day)}` };
}

export function watchLocalDate({ onResume, onDateChange }) {
  let previousDay = localToday().key;
  let timer;
  const schedule = () => {
    clearTimeout(timer);
    if (document.visibilityState === 'hidden') return;
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    // La mezzanotte è locale, anche nei giorni di cambio dell’ora legale.
    // Un controllo al minuto intercetta anche correzioni dell’orologio o del fuso.
    timer = setTimeout(() => check(false), Math.min(midnight - now, 60000));
  };
  const check = reopening => {
    if (document.visibilityState === 'hidden') { clearTimeout(timer); return; }
    const today = localToday();
    const changed = today.key !== previousDay;
    previousDay = today.key;
    schedule();
    if (reopening) onResume(today);
    else if (changed) onDateChange(today);
  };
  const resume = () => check(true);
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pageshow', resume);
  window.addEventListener('focus', resume);
  schedule();
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', resume);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('focus', resume);
  };
}
