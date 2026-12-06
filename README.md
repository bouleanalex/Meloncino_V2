# Meloncino

Calendario dei turni e stima dello stipendio, utilizzabile dal browser o come app installata sul telefono. I calcoli vengono eseguiti sul dispositivo e funzionano anche offline dopo il primo download.

## Funzionalità

- **Calendario:** apertura sul mese corrente, giorno odierno evidenziato, modifica dei singoli giorni e di intervalli di date.
- **Ore programmate:** quando un turno lavorativo non ha ore esplicite, vengono usate automaticamente quelle dei Parametri del mese. Le ore inserite manualmente, anche zero, hanno la precedenza.
- **Rotazioni:** creazione di cicli personali e applicazione al calendario.
- **Straordinari:** ore aggiuntive con maggiorazione impostabile separatamente.
- **Maggiorazione giornaliera manuale:** sostituisce le maggiorazioni automatiche sulle ore ordinarie del giorno, mantenendo il gettone previsto. Per esempio, il 75% non viene sommato nuovamente alle maggiorazioni base del turno.
- **Stipendio:** stima di lordo, netto, contributi, imposte e voci retributive, con dettagli consultabili.
- **Mensilità aggiuntive:** scenario della tredicesima e quattordicesima opzionale, attivabile nei Parametri con importi lordi da inserire nei mesi di pagamento.
- **Statistiche:** riepiloghi annuali, progressivi fiscali e confronto con gli importi reali inseriti. Gli importi reali servono al confronto e non modificano la stima.
- **Backup:** esportazione e importazione dell’archivio in formato JSON.

Le spiegazioni dei campi nell’editor giornaliero sono raccolte nel pulsante **i**.

## Pubblicazione su GitHub Pages

Questa cartella contiene la versione pronta da pubblicare. Non sono necessari un backend o un server Python: il motore Python viene eseguito nel browser tramite Pyodide.

1. Crea un repository GitHub, ad esempio `meloncino`. Con GitHub Free il repository deve essere pubblico per usare Pages.
2. Carica **il contenuto di questa cartella** nella radice del repository, mantenendo le sottocartelle `core` e `vendor`.
3. Verifica che `index.html` e il file vuoto `.nojekyll` siano nella radice. `.nojekyll` disattiva il passaggio Jekyll: non eliminarlo.
4. Apri **Settings → Pages**.
5. Imposta **Source: Deploy from a branch**, **Branch: main**, **Folder: / (root)** e salva.
6. Attendi il completamento della pubblicazione e apri il collegamento mostrato da GitHub Pages.

Con un repository chiamato `meloncino`, l’indirizzo avrà questo formato:

```text
https://NOME-UTENTE.github.io/meloncino/
```

Sostituisci `NOME-UTENTE` con il tuo nome utente GitHub. La pubblicazione può richiedere fino a 10 minuti.

[Guida ufficiale GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site).

## Installazione e utilizzo offline

1. Apri il sito con una connessione attiva e attendi **Pronto offline**: il primo avvio deve scaricare anche il motore di calcolo.
2. Su Android usa il pulsante **Installa**, quando disponibile, oppure il menu di installazione del browser.
3. Su iPhone apri il sito in Safari e usa **Condividi → Aggiungi alla schermata Home**.
4. Dopo il download completo, calendario e calcoli restano disponibili senza connessione.

Il sito pubblicato deve usare HTTPS per l’installazione e il funzionamento del service worker. GitHub Pages fornisce un indirizzo HTTPS.

La data è quella **locale del dispositivo**, anche offline. All’apertura e al ritorno nell’app viene mostrato il calendario corrente; il giorno evidenziato viene aggiornato anche al cambio di data. Eventuali modifiche non salvate vengono protette prima del ritorno al calendario. Se l’anno corrente non è ancora stato creato, viene mostrato il mese vuoto senza inventare turni o stipendi.

## Dati e backup

Non sono richiesti account. Le modifiche personali vengono salvate nel browser del dispositivo: non c’è sincronizzazione automatica fra dispositivi o browser diversi.

I dati iniziali distribuiti con l’app sono contenuti in `seed.json` e sono pubblicamente accessibili quando il sito viene pubblicato. Le modifiche successive effettuate nell’interfaccia non vengono inviate a GitHub.

Per conservare o trasferire il tuo archivio:

- usa **Parametri → Esporta backup**;
- sul nuovo dispositivo o indirizzo usa **Parametri → Importa backup**;
- conserva il file JSON in un luogo privato e non caricarlo nel repository.

I dati salvati nella versione locale non vengono trasferiti automaticamente al sito GitHub Pages. Cancellare i dati del browser può eliminare l’archivio: effettua backup periodici.

## Aggiornamenti

Per pubblicare una nuova versione, sostituisci i file nel medesimo repository con quelli della cartella pubblicabile aggiornata, conservando `.nojekyll`, `core` e `vendor`.

Con connessione attiva puoi usare **Parametri → Controlla aggiornamenti app**. Quando una nuova versione è pronta, l’app si ricarica se non ci sono modifiche in corso; altrimenti mostra **Aggiorna app** e permette di salvare prima di procedere.

## Limiti della stima

Gli importi sono stime informative, non un cedolino ufficiale o una consulenza fiscale. Non viene eseguito un conguaglio annuo automatico.

Il modello fiscale di riferimento è quello del **2026**. Gli altri anni riutilizzano quel modello salvo modifiche ai Parametri: non rappresentano una verifica della normativa applicabile. Festività, malattia, ratei e altre voci richiedono i dati previsti nei relativi campi.

## Componenti di terze parti

Il runtime Pyodide e le relative licenze sono inclusi nella cartella `vendor`. Vedi [gli avvisi delle dipendenze](vendor/NOTICE.txt).
