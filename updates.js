// Installato prima dell'avvio dell'app: nessun accesso ai dati del calendario.
if ('serviceWorker' in navigator) {
  const serviceWorker = navigator.serviceWorker;
  const banner = document.getElementById('app-update');
  const reloadButton = document.getElementById('reload-app');
  let controller = serviceWorker.controller;
  let wasControlled = Boolean(controller);
  let updatePending = false;
  let reloading = false;
  let updateCheck;
  let lastUpdateCheck = -Infinity;
  const hasUnsavedChanges = () => Boolean(document.querySelector('form[data-dirty="true"]'));
  const reload = () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  };

  serviceWorker.addEventListener('controllerchange', () => {
    const next = serviceWorker.controller;
    if (!next || next === controller || reloading) return;
    controller = next;
    if (!wasControlled) {
      wasControlled = true;
      return;
    }
    if (updatePending || hasUnsavedChanges() || document.querySelector('dialog[open]')) {
      updatePending = true;
      banner.hidden = false;
      return;
    }
    reload();
  });

  reloadButton.addEventListener('click', () => {
    if (!updatePending || reloading) return;
    if (hasUnsavedChanges() && !window.confirm('Ci sono modifiche non salvate. Aggiornare l’app e scartarle?')) return;
    reload();
  });

  const checkForUpdates = () => {
    // Un solo controllo in corso e al massimo uno al minuto, anche senza rete.
    if (navigator.onLine === false || updateCheck || Date.now() - lastUpdateCheck < 60000) return;
    lastUpdateCheck = Date.now();
    updateCheck = (async () => {
      const registration = await serviceWorker.getRegistration(new URL('./',import.meta.url));
      if (registration) await registration.update();
    })().catch(() => {
      // La copia offline e le modifiche locali restano utilizzabili.
    }).finally(() => { updateCheck = undefined; });
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdates();
  });
  window.addEventListener('online', checkForUpdates);
}
