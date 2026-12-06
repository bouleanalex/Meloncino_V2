/* Python runs off the UI thread; no personal data leaves this worker. */
let runtime;
const ready = (async()=>{
  postMessage({type:'status',message:'Caricamento di Python sul dispositivo…'});
  importScripts('./vendor/pyodide/pyodide.js');
  runtime = await loadPyodide({indexURL:new URL('./vendor/pyodide/',self.location.href).href});
  await runtime.loadPackage('pydecimal');
  postMessage({type:'status',message:'Preparazione delle regole di calcolo…'});
  const modules = ['calcolo_lordo.py','calcolo_netto.py','calcolo_ratei.py','calcolo_malattia.py','stipendio_con_malattia.py','payroll_bridge.py'];
  runtime.FS.mkdirTree('/meloncino');
  await Promise.all(modules.map(async name=>{
    const response = await fetch(new URL('./core/'+name,self.location.href));
    if (!response.ok) throw new Error(`Modulo ${name}: HTTP ${response.status}`);
    runtime.FS.writeFile('/meloncino/'+name,await response.text());
  }));
  runtime.runPython("import sys\nsys.path.insert(0, '/meloncino')\nfrom payroll_bridge import calculate_json, premium_rates_json");
  postMessage({type:'ready'});
})().catch(error=>{postMessage({type:'fatal',message:`Impossibile caricare il calcolatore locale: ${error.message}`});throw error;});
ready.catch(()=>{});
let queue = Promise.resolve();
self.onmessage = ({data})=>{
  if (!['calculate','premiums'].includes(data.type)) return;
  queue = queue.then(async()=>{
    try {
      await ready;
      runtime.globals.set('_meloncino_payload',data.payload);
      let text;
      try { text = runtime.runPython(data.type==='premiums'?'premium_rates_json(_meloncino_payload)':'calculate_json(_meloncino_payload)'); }
      finally { runtime.globals.delete('_meloncino_payload'); }
      postMessage({type:'result',id:data.id,result:JSON.parse(text)});
    } catch (error) { postMessage({type:'error',id:data.id,message:error.message}); }
  });
};
