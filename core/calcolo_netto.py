"""Netto 2026: riconciliazione dei PDF e stima separata dai turni.

Le voci originali sono in Cedolini dati fiscali.json. Una riconciliazione con
parametri letti dal cedolino non è una previsione fiscale indipendente.
"""

from __future__ import annotations

import argparse
import json
from dataclasses import dataclass, replace
from decimal import Decimal, ROUND_CEILING, ROUND_DOWN, ROUND_HALF_UP
from pathlib import Path

from calcolo_lordo import EVENTI_DOCUMENTATI, TARIFFE, Risultato, centesimi, confronta

D = Decimal
ZERO = D("0")


def _irpef_non_arrotondata(reddito: Decimal) -> Decimal:
    if reddito < ZERO:
        raise ValueError("Il reddito non può essere negativo")
    return (min(reddito, D("28000")) * D("0.23")
            + max(ZERO, min(reddito, D("50000")) - D("28000")) * D("0.33")
            + max(ZERO, reddito - D("50000")) * D("0.43"))


def irpef_annua(reddito: Decimal) -> Decimal:
    """Art. 11 TUIR, aliquote 2026: 23%, 33%, 43%."""
    return centesimi(_irpef_non_arrotondata(reddito))


def _detrazione_base(reddito: Decimal) -> Decimal:
    # Art. 13, comma 6 TUIR: il rapporto reddituale si tronca a quattro decimali.
    if reddito <= D("15000"):
        return D("1955")
    if reddito <= D("28000"):
        rapporto = ((D("28000") - reddito) / D("13000")).quantize(D("0.0001"), rounding=ROUND_DOWN)
        return D("1910") + D("1190") * rapporto
    if reddito <= D("50000"):
        rapporto = ((D("50000") - reddito) / D("22000")).quantize(D("0.0001"), rounding=ROUND_DOWN)
        return D("1910") * rapporto
    return ZERO


def detrazione_lavoro_annua(reddito: Decimal, giorni: int, *, determinato: bool) -> Decimal:
    """Detrazione teorica annua: minimo TD 1.380/TI 690, poi capienza IRPEF esterna."""
    if reddito < ZERO or not 0 <= giorni <= 365:
        raise ValueError("Reddito o giorni annui non validi")
    if giorni == 0:
        return ZERO
    detrazione = _detrazione_base(reddito) * D(giorni) / D("365")
    if reddito <= D("15000"):
        detrazione = max(detrazione, D("1380") if determinato else D("690"))
    if D("25000") < reddito <= D("35000"):
        detrazione += D("65")  # Incremento annuo non proporzionato ai giorni.
    return centesimi(detrazione)


def detrazione_lavoro_mese(reddito_presunto: Decimal, giorni: int) -> Decimal:
    """Acconto mensile gg/365; il minimo annuo va verificato al conguaglio.

    L'incremento 65 è anticipato per 1/12: la sua spettanza annua non si
    riduce ai giorni; l'eventuale differenza resta da conguagliare.
    """
    if reddito_presunto < ZERO or not 0 <= giorni <= 31:
        raise ValueError("Reddito o giorni del mese non validi")
    if giorni == 0:
        return ZERO
    detrazione = _detrazione_base(reddito_presunto) * D(giorni) / D("365")
    if D("25000") < reddito_presunto <= D("35000"):
        detrazione += D("65") / D("12")
    return centesimi(detrazione)


def cuneo_fiscale(reddito_complessivo: Decimal, reddito_lavoro: Decimal,
                  giorni_annui: int, giorni_mese: int,
                  imponibile_lavoro_mese: Decimal) -> tuple[Decimal, Decimal]:
    """Somma non imponibile e ulteriore detrazione, mantenute distinte."""
    if not 1 <= giorni_annui <= 365 or not 0 <= giorni_mese <= 31:
        raise ValueError("Giorni non validi per il cuneo fiscale")
    if min(reddito_complessivo, reddito_lavoro, imponibile_lavoro_mese) < ZERO:
        raise ValueError("Redditi non validi per il cuneo fiscale")
    if reddito_complessivo <= D("20000"):
        annualizzato = reddito_lavoro * D("365") / D(giorni_annui)
        aliquota = (D("0.071") if annualizzato <= D("8500") else
                    D("0.053") if annualizzato <= D("15000") else D("0.048"))
        return centesimi(imponibile_lavoro_mese * aliquota), ZERO
    if reddito_complessivo <= D("32000"):
        quota = D("1000")
    elif reddito_complessivo < D("40000"):
        quota = D("1000") * (D("40000") - reddito_complessivo) / D("8000")
    else:
        return ZERO, ZERO
    return ZERO, centesimi(quota * D(giorni_mese) / D("365"))


def trattamento_integrativo_mese(reddito_complessivo: Decimal,
                                  reddito_lavoro: Decimal, giorni_annui: int,
                                  giorni_mese: int, *, determinato: bool,
                                  quote_sostitutive_annue: Decimal = ZERO,
                                  oneri_qualificati_aggiuntivi: Decimal = ZERO) -> Decimal:
    """TI con capienza distinta: oneri 15-28k soltanto se ammessi dalla legge.

    Le quote sostitutive rientrano SOLO nel test dell'imposta sui redditi di
    lavoro. Gli oneri aggiuntivi non includono il nuovo cuneo fiscale.
    """
    if not 1 <= giorni_annui <= 365 or not 0 <= giorni_mese <= 31:
        raise ValueError("Giorni non validi per il trattamento integrativo")
    if min(reddito_complessivo, reddito_lavoro, quote_sostitutive_annue,
           oneri_qualificati_aggiuntivi) < ZERO:
        raise ValueError("Redditi o oneri non validi per il trattamento integrativo")
    if reddito_complessivo > D("28000"):
        return ZERO
    detrazione = detrazione_lavoro_annua(reddito_complessivo, giorni_annui,
                                        determinato=determinato)
    soglia = detrazione - D("75") * D(giorni_annui) / D("365")
    if irpef_annua(reddito_lavoro + quote_sostitutive_annue) <= soglia:
        return ZERO
    credito_annuo = D("1200") * D(giorni_annui) / D("365")
    if reddito_complessivo > D("15000"):
        incapienza = max(ZERO, detrazione + oneri_qualificati_aggiuntivi
                         - irpef_annua(reddito_complessivo))
        credito_annuo = min(credito_annuo, incapienza)
    return centesimi(credito_annuo * D(giorni_mese) / D(giorni_annui))


def addizionali_annue_soave_veneto(reddito: Decimal, irpef_netta_annua: Decimal
                                  ) -> tuple[Decimal, Decimal]:
    """Importi ordinari 2026: NON le rate da trattenere automaticamente nel mese."""
    if reddito < ZERO:
        raise ValueError("Il reddito non può essere negativo")
    if irpef_netta_annua <= ZERO:
        return ZERO, ZERO
    regionale = centesimi(reddito * D("0.0123"))
    if reddito <= D("7500"):
        return regionale, ZERO
    comunale = (min(reddito, D("15000")) * D("0.003")
                + max(ZERO, min(reddito, D("28000")) - D("15000")) * D("0.004")
                + max(ZERO, min(reddito, D("50000")) - D("28000")) * D("0.006")
                + max(ZERO, reddito - D("50000")) * D("0.007"))
    return regionale, centesimi(comunale)


@dataclass(frozen=True)
class ScaglioniIrpef:
    """Scaglioni annuali per la ritenuta mensile, senza conguaglio implicito."""
    soglia1: Decimal = D("28000")
    soglia2: Decimal = D("50000")
    aliquota1: Decimal = D("0.23")
    aliquota2: Decimal = D("0.33")
    aliquota3: Decimal = D("0.43")

    def __post_init__(self) -> None:
        valori = (self.soglia1, self.soglia2, self.aliquota1,
                  self.aliquota2, self.aliquota3)
        if any(not isinstance(v, Decimal) or not v.is_finite() for v in valori):
            raise ValueError("Scaglioni e aliquote devono essere Decimal finiti")
        if not ZERO < self.soglia1 < self.soglia2:
            raise ValueError("Soglie IRPEF non crescenti")
        if any(not ZERO <= v <= D("1") for v in valori[2:]):
            raise ValueError("Aliquote IRPEF fuori intervallo")


@dataclass(frozen=True)
class ProfiloFiscale:
    reddito_complessivo_presunto: Decimal | None
    reddito_lavoro_presunto: Decimal | None
    giorni_annui_presunti: int
    reddito_lavoro_2025: Decimal | None
    determinato: bool = True
    aliquota_ivs: Decimal = D("0.0919")
    aliquota_fsbs: Decimal = D("0.0015")
    applica_cuneo: bool = False
    applica_trattamento_integrativo: bool = False
    applica_sostitutiva_turni: bool = False
    applica_sostitutiva_rinnovi: bool = False
    quote_sostitutive_annue_presunte: Decimal = ZERO
    oneri_qualificati_ti_aggiuntivi: Decimal = ZERO
    detrazione_annua_anticipata: Decimal | None = None
    scaglioni: ScaglioniIrpef = ScaglioniIrpef()


@dataclass(frozen=True)
class DatiNettoMese:
    lordo_monetario: Decimal
    giorni_detrazione: int
    indennita_inps_esente_contributi: Decimal = ZERO
    quota_turni_lorda_ammissibile: Decimal = ZERO
    quota_rinnovi_lorda_ammissibile: Decimal = ZERO
    imponibile_turni_gia_agevolato: Decimal = ZERO
    mensa: Decimal = ZERO
    rate_addizionali: Decimal = ZERO
    altre_trattenute: Decimal = ZERO
    altre_detrazioni_irpef: Decimal = ZERO
    quota_minimo_detrazione_mese: Decimal = ZERO
    imponibile_turni_documentato: Decimal | None = None
    imponibile_rinnovi_documentato: Decimal | None = None
    detrazione_lavoro_documentata: Decimal | None = None
    arrotondamento_precedente: Decimal = ZERO
    arrotonda_netto_euro: bool = False


@dataclass(frozen=True)
class RisultatoNetto:
    netto: Decimal
    imponibile_previdenziale: Decimal
    contributi_ivs: Decimal
    contributi_fsbs: Decimal
    imponibile_ordinario: Decimal
    imponibile_turni_agevolato: Decimal
    imponibile_rinnovi_agevolato: Decimal
    imposta_sostitutiva: Decimal
    irpef_lorda: Decimal
    detrazione_lavoro: Decimal
    ulteriore_detrazione: Decimal
    irpef_netta: Decimal
    somma_cuneo: Decimal
    trattamento_integrativo: Decimal
    netto_contabile: Decimal
    arrotondamento_attuale: Decimal

    @property
    def contributi(self) -> Decimal:
        return self.contributi_ivs + self.contributi_fsbs


def calcola_netto(dati: DatiNettoMese, profilo: ProfiloFiscale) -> RisultatoNetto:
    """Ritenuta mensile ordinaria; non è il conguaglio annuale né la tredicesima.

    Le quote agevolabili devono essere confermate dal CCNL: il nome della causale
    non prova il diritto, e le somme da soli accordi aziendali sono escluse.
    Il reddito annuo presunto deve essere già al netto delle quote sostitutive.
    """
    if not 0 <= dati.giorni_detrazione <= 31 or not 1 <= profilo.giorni_annui_presunti <= 365:
        raise ValueError("Giorni fiscali non validi")
    importi = (dati.lordo_monetario, dati.indennita_inps_esente_contributi,
               dati.quota_turni_lorda_ammissibile, dati.quota_rinnovi_lorda_ammissibile,
               dati.imponibile_turni_gia_agevolato, dati.mensa, dati.rate_addizionali,
               dati.altre_trattenute, dati.altre_detrazioni_irpef,
               dati.quota_minimo_detrazione_mese, dati.arrotondamento_precedente,
               profilo.quote_sostitutive_annue_presunte,
               profilo.oneri_qualificati_ti_aggiuntivi)
    opzionali = (profilo.reddito_complessivo_presunto, profilo.reddito_lavoro_presunto,
                 profilo.detrazione_annua_anticipata, dati.imponibile_turni_documentato,
                 dati.imponibile_rinnovi_documentato, dati.detrazione_lavoro_documentata)
    if any(v is not None and v < ZERO for v in opzionali):
        raise ValueError("Redditi, basi o detrazioni documentate non validi")
    if (profilo.applica_cuneo or profilo.applica_trattamento_integrativo) and (
            profilo.reddito_complessivo_presunto is None or profilo.reddito_lavoro_presunto is None):
        raise ValueError("Serve il reddito annuo presunto per calcolare cuneo o trattamento integrativo")
    for quota_lorda, documentato in (
            (dati.quota_turni_lorda_ammissibile, dati.imponibile_turni_documentato),
            (dati.quota_rinnovi_lorda_ammissibile, dati.imponibile_rinnovi_documentato)):
        if documentato is not None and quota_lorda != ZERO:
            raise ValueError("Fornire la quota lorda oppure l'imponibile documentato, non entrambi")
    if min(importi) < ZERO:
        raise ValueError("Gli importi non possono essere negativi")
    if not ZERO <= profilo.aliquota_ivs + profilo.aliquota_fsbs < D("1"):
        raise ValueError("Aliquota contributiva non valida")
    if min(profilo.aliquota_ivs, profilo.aliquota_fsbs) < ZERO:
        raise ValueError("Aliquota contributiva negativa")
    contributivo = dati.lordo_monetario - dati.indennita_inps_esente_contributi
    if contributivo < ZERO:
        raise ValueError("L'indennità INPS supera il lordo monetario")
    if dati.quota_turni_lorda_ammissibile + dati.quota_rinnovi_lorda_ammissibile > contributivo:
        raise ValueError("Quote agevolabili sovrapposte o superiori alla retribuzione contributiva")
    if dati.imponibile_turni_gia_agevolato > D("1500"):
        raise ValueError("Progressivo agevolato superiore al limite annuo di 1500")
    if profilo.reddito_lavoro_2025 is not None and profilo.reddito_lavoro_2025 < ZERO:
        raise ValueError("Reddito 2025 non valido")
    if (profilo.applica_sostitutiva_turni or profilo.applica_sostitutiva_rinnovi) and profilo.reddito_lavoro_2025 is None:
        raise ValueError("Serve il reddito 2025 per verificare le imposte sostitutive")

    imponibile_previdenziale = contributivo.quantize(D("1"), rounding=ROUND_HALF_UP)
    ivs = centesimi(imponibile_previdenziale * profilo.aliquota_ivs)
    fsbs = centesimi(imponibile_previdenziale * profilo.aliquota_fsbs)
    contributi = ivs + fsbs
    imponibile_totale = max(ZERO, dati.lordo_monetario - contributi)
    # Riparto proporzionale dei contributi effettivi; le quote non possono sovrapporsi.
    fattore = max(ZERO, (contributivo - contributi) / contributivo) if contributivo else ZERO
    quota_turni = ZERO
    quota_rinnovi = ZERO
    if profilo.applica_sostitutiva_turni and profilo.reddito_lavoro_2025 <= D("40000"):
        ammesso = (dati.imponibile_turni_documentato
                   if dati.imponibile_turni_documentato is not None
                   else centesimi(dati.quota_turni_lorda_ammissibile * fattore))
        quota_turni = min(ammesso, D("1500") - dati.imponibile_turni_gia_agevolato)
    if profilo.applica_sostitutiva_rinnovi and profilo.reddito_lavoro_2025 <= D("33000"):
        quota_rinnovi = (dati.imponibile_rinnovi_documentato
                        if dati.imponibile_rinnovi_documentato is not None
                        else centesimi(dati.quota_rinnovi_lorda_ammissibile * fattore))
    if quota_turni + quota_rinnovi > imponibile_totale:
        raise ValueError("Le basi sostitutive superano l'imponibile fiscale disponibile")
    ordinario = max(ZERO, imponibile_totale - quota_turni - quota_rinnovi)
    sostitutiva = centesimi(quota_turni * D("0.15")) + centesimi(quota_rinnovi * D("0.05"))
    # Soglie e quote d'imposta mensili arrotondate come nei PDF Zucchetti.
    scaglioni = profilo.scaglioni
    limite1 = centesimi(scaglioni.soglia1 / 12)
    limite2 = centesimi(scaglioni.soglia2 / 12)
    irpef_lorda = (centesimi(min(ordinario, limite1) * scaglioni.aliquota1)
                   + centesimi(max(ZERO, min(ordinario, limite2) - limite1) * scaglioni.aliquota2)
                   + centesimi(max(ZERO, ordinario - limite2) * scaglioni.aliquota3))
    if dati.detrazione_lavoro_documentata is not None:
        detrazione = centesimi(dati.detrazione_lavoro_documentata)
    elif profilo.detrazione_annua_anticipata is not None:
        detrazione = centesimi(profilo.detrazione_annua_anticipata * D(dati.giorni_detrazione) / 365)
    elif profilo.reddito_complessivo_presunto is not None:
        detrazione = detrazione_lavoro_mese(profilo.reddito_complessivo_presunto,
                                           dati.giorni_detrazione)
    else:
        raise ValueError("Serve il reddito presunto o una detrazione anticipata/documentata")
    if profilo.reddito_complessivo_presunto is not None and profilo.reddito_complessivo_presunto <= D("15000"):
        # Quota allocata dal sostituto: NON 1.380 euro per ogni mese.
        detrazione = max(detrazione, centesimi(dati.quota_minimo_detrazione_mese))
    somma = ulteriore = ZERO
    if profilo.applica_cuneo:
        somma, ulteriore = cuneo_fiscale(profilo.reddito_complessivo_presunto,
                                        profilo.reddito_lavoro_presunto,
                                        profilo.giorni_annui_presunti,
                                        dati.giorni_detrazione, ordinario)
    irpef_netta = centesimi(max(ZERO, irpef_lorda - detrazione - ulteriore
                               - dati.altre_detrazioni_irpef))
    integrativo = ZERO
    if profilo.applica_trattamento_integrativo:
        integrativo = trattamento_integrativo_mese(profilo.reddito_complessivo_presunto,
                                                   profilo.reddito_lavoro_presunto,
                                                   profilo.giorni_annui_presunti,
                                                   dati.giorni_detrazione,
                                                   determinato=profilo.determinato,
                                                   quote_sostitutive_annue=profilo.quote_sostitutive_annue_presunte,
                                                   oneri_qualificati_aggiuntivi=profilo.oneri_qualificati_ti_aggiuntivi)
    netto_contabile = centesimi(dati.lordo_monetario - contributi - irpef_netta - sostitutiva
                                + somma + integrativo - dati.mensa - dati.rate_addizionali
                                - dati.altre_trattenute)
    netto = netto_contabile - dati.arrotondamento_precedente
    arrotondamento = ZERO
    if dati.arrotonda_netto_euro:
        liquidato = netto.to_integral_value(rounding=ROUND_CEILING)
        arrotondamento = liquidato - netto
        netto = liquidato
    return RisultatoNetto(netto, imponibile_previdenziale, ivs, fsbs, ordinario,
                          quota_turni, quota_rinnovi, sostitutiva, irpef_lorda,
                          detrazione, ulteriore, irpef_netta, somma, integrativo,
                          netto_contabile, arrotondamento)


def calcola_netto_tredicesima(
    lordo_monetario: Decimal, profilo: ProfiloFiscale, *,
    quota_rinnovi_lorda_ammissibile: Decimal = ZERO,
    rate_addizionali: Decimal = ZERO, altre_trattenute: Decimal = ZERO,
    arrotondamento_precedente: Decimal = ZERO, arrotonda_netto_euro: bool = False,
) -> RisultatoNetto:
    """Ritenuta autonoma 2026 sulla tredicesima, NON conguaglio annuo.

    Art. 23, comma 2, lett. b DPR 600/1973: scaglioni mensili senza nuovi
    giorni di detrazione. AE 2/E 2026: ammesso il rinnovo al 5%, escluso il 15%
    turni. La somma cuneo percentuale resta possibile solo se il profilo la
    richiede; non si aggiungono giorni per TI o ulteriore detrazione.
    Lordo e quota rinnovi sono le voci residue effettivamente da liquidare,
    dopo eventuali anticipi/riconciliazioni documentati, non i ratei teorici.
    La contribuzione è quella di un prospetto autonomo, non il differenziale
    su un imponibile previdenziale già aggregato alla paga ordinaria.
    """
    if lordo_monetario < ZERO or quota_rinnovi_lorda_ammissibile < ZERO:
        raise ValueError("Lordo o quota rinnovi negativi")
    if profilo.applica_sostitutiva_turni or profilo.applica_trattamento_integrativo:
        profilo = replace(profilo, applica_sostitutiva_turni=False,
                          applica_trattamento_integrativo=False)
    return calcola_netto(
        DatiNettoMese(
            centesimi(lordo_monetario), 0,
            quota_rinnovi_lorda_ammissibile=centesimi(quota_rinnovi_lorda_ammissibile),
            detrazione_lavoro_documentata=ZERO,
            rate_addizionali=rate_addizionali, altre_trattenute=altre_trattenute,
            arrotondamento_precedente=arrotondamento_precedente,
            arrotonda_netto_euro=arrotonda_netto_euro),
        profilo)


def stima_netto_da_turni(
    lordo: Risultato, giorni_detrazione: int, profilo: ProfiloFiscale, *,
    incremento_rinnovo_orario: Decimal, mensa: Decimal = ZERO,
    progressivo_turni: Decimal = ZERO, arrotondamento_precedente: Decimal = ZERO,
) -> RisultatoNetto:
    """Previsione pura: nessun accesso a cedolini, netti reali o mese da correggere.

    Profilo, voci pagate e stato fiscale precedente sono input dichiarati.
    Le stesse formule valgono per i mesi confrontati e per i mesi futuri.
    """
    if incremento_rinnovo_orario < ZERO:
        raise ValueError("Incremento agevolabile negativo")
    ore = dict(lordo.ore_maggiorazioni)
    quota_turni_lorda = centesimi(ore[25] * TARIFFE[25])
    quota_rinnovi_lorda = centesimi(lordo.ore_ordinarie * incremento_rinnovo_orario)
    return calcola_netto(
        DatiNettoMese(
            lordo.lordo, giorni_detrazione, mensa=mensa,
            quota_turni_lorda_ammissibile=quota_turni_lorda,
            quota_rinnovi_lorda_ammissibile=quota_rinnovi_lorda,
            imponibile_turni_gia_agevolato=progressivo_turni,
            arrotondamento_precedente=arrotondamento_precedente,
            arrotonda_netto_euro=True), profilo)


@dataclass(frozen=True)
class CedolinoFiscale:
    fonte: str
    giorni_detrazione: int
    lordo_monetario: Decimal
    imponibile_previdenziale: Decimal
    ivs: Decimal
    fsbs: Decimal
    base_rinnovi: Decimal
    imposta_rinnovi: Decimal
    base_turni: Decimal
    imposta_turni: Decimal
    imponibile_ordinario: Decimal
    irpef_lorda: Decimal
    detrazione_lavoro: Decimal
    irpef_netta: Decimal
    mensa: Decimal
    arrotondamento_precedente: Decimal
    arrotondamento_attuale: Decimal
    totale_competenze: Decimal
    totale_trattenute: Decimal
    netto_pagato: Decimal
    progressivo_ordinario: Decimal
    progressivo_irpef_lorda: Decimal
    progressivo_detrazioni: Decimal


def leggi_cedolini(percorso: Path | None = None) -> dict[str, CedolinoFiscale]:
    if percorso is None:
        percorso = Path(__file__).with_name("Cedolini dati fiscali.json")
    dati = json.loads(percorso.read_text(encoding="utf-8"))
    return {mese: CedolinoFiscale(**{
        k: v if k in ("fonte", "giorni_detrazione") else D(v)
        for k, v in record.items()}) for mese, record in dati.items()}


@dataclass(frozen=True)
class ConfrontoNetto:
    mese: str
    cedolino: CedolinoFiscale
    ricostruito: RisultatoNetto
    stima_turni: RisultatoNetto
    stima_parametri_documentati: RisultatoNetto
    lordo_turni: Risultato


def confronta_netti(percorso: Path, *, reddito_presunto: Decimal | None = None
                    ) -> list[ConfrontoNetto]:
    """Separa ricostruzione storica, profilo ricorrente e confronto condizionato.

    Il profilo ricorrente usa 1.955 euro annui anticipati osservati in cinque
    cedolini, non attribuisce a settembre una detrazione straordinaria prevista.
    Il confronto condizionato usa invece tutte le basi/detrazioni del PDF.
    """
    cedolini = leggi_cedolini()
    profilo = ProfiloFiscale(
        reddito_presunto, reddito_presunto, 221, ZERO,
        applica_sostitutiva_turni=True, applica_sostitutiva_rinnovi=True,
        detrazione_annua_anticipata=D("1955") if reddito_presunto is None else None)
    righe = []
    progressivo_documentato = progressivo_stimato = ZERO
    arrotondamento_stimato = ZERO
    for mese, lordo_turni, _ in confronta(percorso):
        c = cedolini[mese]
        documentati = DatiNettoMese(
            c.lordo_monetario, c.giorni_detrazione, mensa=c.mensa,
            imponibile_turni_gia_agevolato=progressivo_documentato,
            imponibile_turni_documentato=c.base_turni,
            imponibile_rinnovi_documentato=c.base_rinnovi,
            detrazione_lavoro_documentata=c.detrazione_lavoro,
            arrotondamento_precedente=c.arrotondamento_precedente,
            arrotonda_netto_euro=True)
        ricostruito = calcola_netto(documentati, profilo)
        # Stesse voci fiscali note, ma lordo dai turni: NON previsione indipendente.
        condizionato = calcola_netto(
            DatiNettoMese(
                lordo_turni.lordo, c.giorni_detrazione, mensa=c.mensa,
                imponibile_turni_gia_agevolato=progressivo_documentato,
                imponibile_turni_documentato=c.base_turni,
                imponibile_rinnovi_documentato=c.base_rinnovi,
                detrazione_lavoro_documentata=c.detrazione_lavoro,
                arrotondamento_precedente=c.arrotondamento_precedente,
                arrotonda_netto_euro=True), profilo)
        incremento = max(ZERO, EVENTI_DOCUMENTATI[mese].paga_oraria
                         - EVENTI_DOCUMENTATI["2026-05"].paga_oraria)
        stimato = stima_netto_da_turni(
            lordo_turni, c.giorni_detrazione, profilo,
            incremento_rinnovo_orario=incremento, mensa=c.mensa,
            progressivo_turni=progressivo_stimato,
            arrotondamento_precedente=arrotondamento_stimato)
        righe.append(ConfrontoNetto(mese, c, ricostruito, stimato, condizionato, lordo_turni))
        progressivo_documentato += ricostruito.imponibile_turni_agevolato
        progressivo_stimato += stimato.imponibile_turni_agevolato
        arrotondamento_stimato = stimato.arrotondamento_attuale
    return righe


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("turni", nargs="?", type=Path,
                        default=Path(__file__).with_name("Turni.txt"))
    parser.add_argument("--reddito-presunto", type=D,
                        help="Reddito imponibile ordinario annuo presunto: non il lordo annuo")
    args = parser.parse_args()
    print("Mese;Netto_PDF;Ricostruzione_PDF;Stima_turni_profilo_ricorrente;Errore_percentuale;Stima_turni_parametri_PDF;Errore_condizionato_percentuale")
    for r in confronta_netti(args.turni, reddito_presunto=args.reddito_presunto):
        reale = r.cedolino.netto_pagato
        errore = centesimi(abs(r.stima_turni.netto - reale) / reale * D("100"))
        errore_cond = centesimi(abs(r.stima_parametri_documentati.netto - reale) / reale * D("100"))
        valori = (reale, r.ricostruito.netto, r.stima_turni.netto, errore,
                  r.stima_parametri_documentati.netto, errore_cond)
        print(r.mese + ";" + ";".join(f"{v:.2f}".replace(".", ",") for v in valori))
    print("Ricostruzione PDF e confronto con parametri PDF non sono previsioni indipendenti.")
    if args.reddito_presunto is None:
        print("Profilo ricorrente: detrazione anticipata 1955×giorni/365; nessuna detrazione speciale prevista a settembre.")
    print("Stima turni: 25% delle notti agevolabile, incremento orario ordinario al 5%; non anticipa le rettifiche fiscali.")


if __name__ == "__main__":
    main()
