let worker;
let boot;
let serial = 0;
let status = {phase:'loading',message:'Preparazione del motore Python locale…'};
const listeners = new Set();
const pending = new Map();
const results = new Map();
function publish(next) { status = next; for (const listener of listeners) listener(next); }
export function onEngineStatus(callback) { listeners.add(callback); callback(status); return ()=>listeners.delete(callback); }
function start() {
  if (boot) return boot;
  boot = new Promise((resolve,reject) => {
    worker = new Worker(new URL('./payroll-worker.js',import.meta.url));
    const fatal = message => {
      const error = new Error(message);
      publish({phase:'error',message});
      reject(error);
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
    };
    worker.onerror = event => fatal(`Motore locale non disponibile: ${event.message || 'ricarica la pagina dopo aver completato il download'}`);
    worker.onmessage = ({data}) => {
      if (data.type==='status') publish({phase:'loading',message:data.message});
      else if (data.type==='ready') { publish({phase:'ready',message:'Motore Python pronto · calcolo sul dispositivo'}); resolve(); }
      else if (data.type==='fatal') fatal(data.message);
      else if (data.type==='result' || data.type==='error') {
        const entry = pending.get(data.id);
        if (!entry) return;
        pending.delete(data.id);
        if (data.type==='error') entry.reject(new Error(data.message));
        else entry.resolve(data.result);
      }
    };
  });
  return boot;
}
async function request(type,payload) {
  await start();
  const id = ++serial;
  return await new Promise((resolve,reject)=>{
    pending.set(id,{resolve,reject});
    worker.postMessage({type,id,payload});
  });
}
export async function previewPremiums(settings) {
  return await request('premiums',JSON.stringify(settings));
}
export async function calculateYear(yearNumber,yearObject) {
  // Pagamenti reali: solo presentazione, mai input del motore o della sua cache.
  const months = Object.fromEntries(Object.entries(yearObject.months).map(([m,data])=>[m,{settings:data.settings,...(data.sickness?{sickness:data.sickness}:{}),...(data.fourteenthGross!=null?{fourteenthGross:data.fourteenthGross}:{})}]));
  const payload = JSON.stringify({year:Number(yearNumber),settings:yearObject.settings,days:yearObject.days,rules:yearObject.rules,months,thirteenthPaymentMonth:yearObject.thirteenthPaymentMonth??12,...(yearObject.fourteenthEnabled!==undefined?{fourteenthEnabled:yearObject.fourteenthEnabled}:{})});
  if (results.has(payload)) return results.get(payload);
  const result = await request('calculate',payload);
  results.set(payload,result);
  if (results.size>4) results.delete(results.keys().next().value);
  return result;
}
let offlinePromise;
export function prepareOffline() {
  if (offlinePromise) return offlinePromise;
  offlinePromise = (async()=>{
    if (!('serviceWorker' in navigator) || !isSecureContext) return false;
    let registration = await navigator.serviceWorker.getRegistration(new URL('./',import.meta.url));
    if (!registration) {
      registration = await navigator.serviceWorker.register(new URL('./sw.js',import.meta.url),{scope:'./',updateViaCache:'none'});
    } else if (navigator.onLine !== false) {
      // L’aggiornamento procede in background: la copia offline pronta resta utilizzabile.
      void registration.update().catch(() => {});
    }
    let timer;
    try {
      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Download offline non completato. Controlla connessione e spazio disponibile, poi ricarica.')),90000);})
      ]);
    } finally { clearTimeout(timer); }
    const active = registration.active;
    if (!active) return false;
    return await new Promise((resolve,reject)=>{
      const channel = new MessageChannel();
      const timer = setTimeout(()=>reject(new Error('Preparazione offline non confermata: riprova al prossimo caricamento.')),30000);
      channel.port1.onmessage = ({data})=>{clearTimeout(timer);channel.port1.close();resolve(data.ready===true);};
      active.postMessage({type:'OFFLINE_STATUS'},[channel.port2]);
    });
  })().finally(()=>{ offlinePromise = undefined; });
  return offlinePromise;
}
