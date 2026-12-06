"""Malattia ordinaria operai: INPS e due CCNL distinti, senza UI né imposte.

API principale: calcola_malattia(eventi, calendario, rapporto, *, storico_completo).
I certificati di continuazione vanno riuniti in un unico EventoMalattia completo;
una ricaduta certificata usa ricaduta_di. Passare lo storico, non ritagliare i
certificati al mese. Gli importi restano Decimal non arrotondati: aggregare per
mese con riepiloga_mese e arrotondare soltanto in fase di cedolino.

La lordizzazione conserva il netto CONTRIBUTIVO, non promette il netto IRPEF.
Per il conguaglio netto contrattuale il chiamante può fornire, per ciascun giorno,
obiettivo_ante_irpef già risolto dal proprio motore fiscale. Vedere il file txt.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from enum import Enum
from typing import Iterable, Mapping

ZERO = Decimal("0")
UNO = Decimal("1")
GIORNO = timedelta(days=1)


class DatiMalattiaNonDeterminabili(ValueError):
    """Dati mancanti, incompatibili o trattamento diverso dal profilo dichiarato."""


class ProfiloMalattia(str, Enum):
    SOMMINISTRAZIONE_2025 = "somministrazione_2025"
    FEDERMECCANICA_INDUSTRIA = "federmeccanica_industria"


def _decimal_non_negativo(nome: str, valore: Decimal) -> None:
    if not isinstance(valore, Decimal) or not valore.is_finite() or valore < ZERO:
        raise DatiMalattiaNonDeterminabili(f"{nome}: richiesto Decimal finito >= 0")


def _intero_non_negativo(nome: str, valore: int) -> None:
    if type(valore) is not int or valore < 0:
        raise DatiMalattiaNonDeterminabili(f"{nome}: richiesto intero >= 0")


def _anniversario(giorno: date, anni: int) -> date:
    # Il 29 febbraio diventa il 28 febbraio negli anni non bisestili.
    try:
        return giorno.replace(year=giorno.year + anni)
    except ValueError:
        return giorno.replace(year=giorno.year + anni, day=28)


@dataclass(frozen=True)
class RetribuzioneMediaGiornaliera:
    """RMG INPS documentata: quota corrente e quota ratei, NON paga oraria.

    Per una ricaduta si deve ripetere la stessa RMG dell'evento originario.
    riferimento identifica il cedolino/prospetto usato, senza dati sanitari.
    """

    ordinaria: Decimal
    ratei: Decimal
    riferimento: str

    def __post_init__(self) -> None:
        _decimal_non_negativo("RMG ordinaria", self.ordinaria)
        _decimal_non_negativo("RMG ratei", self.ratei)
        if self.totale <= ZERO or not self.riferimento.strip():
            raise DatiMalattiaNonDeterminabili("Occorrono RMG positiva e provenienza")

    @property
    def totale(self) -> Decimal:
        return self.ordinaria + self.ratei


@dataclass(frozen=True)
class Ricovero:
    """Estremi inclusivi; l'ultimo giorno è quello delle dimissioni.

    Un day hospital è un intervallo di un giorno. La riduzione INPS ai 2/5
    non si applica al giorno di dimissione.
    """

    inizio: date
    fine: date
    familiari_a_carico: bool

    def __post_init__(self) -> None:
        if self.fine < self.inizio:
            raise DatiMalattiaNonDeterminabili("Ricovero con date invertite")


@dataclass(frozen=True)
class EventoMalattia:
    """Evento clinico completo, inclusi riposi e proroghe già conosciute.

    ricaduta_di è ammesso solo per il precedente evento, con certificazione
    medica di ricaduta entro 30 giorni (non basta la vicinanza delle date).
    giorni_lavorati_12_mesi è indispensabile per ogni nuovo evento a TD:
    è il periodo utile INPS, incluse giornate retribuite e riposi equiparati,
    non il solo numero delle presenze né i giorni trascorsi dall'assunzione.
    esclusione_eventi_brevi è l'esenzione certificata prevista dal CCNL industria.
    comporto_prolungato_attestato non è inferito dalla diagnosi: il diritto deve
    essere verificato dal datore; un evento continuo >=91 giorni lo attiva da sé.
    """

    identificativo: str
    inizio: date
    fine: date
    rmg: RetribuzioneMediaGiornaliera
    giorni_lavorati_12_mesi: int | None = None
    ricaduta_di: str | None = None
    esclusione_eventi_brevi: bool = False
    ricoveri: tuple[Ricovero, ...] = ()
    comporto_prolungato_attestato: bool = False
    natura: str = "malattia"

    def __post_init__(self) -> None:
        if not self.identificativo.strip() or self.fine < self.inizio:
            raise DatiMalattiaNonDeterminabili("Evento senza identificativo o date invertite")
        if self.natura != "malattia":
            raise DatiMalattiaNonDeterminabili("Infortunio/INAIL e malattia professionale sono distinti")
        if self.giorni_lavorati_12_mesi is not None:
            _intero_non_negativo("giorni lavorati nei 12 mesi", self.giorni_lavorati_12_mesi)
        precedente = None
        for ricovero in sorted(self.ricoveri, key=lambda r: r.inizio):
            if ricovero.inizio < self.inizio or ricovero.fine > self.fine:
                raise DatiMalattiaNonDeterminabili("Ricovero esterno all'evento")
            if precedente is not None and ricovero.inizio <= precedente:
                raise DatiMalattiaNonDeterminabili("Ricoveri sovrapposti")
            precedente = ricovero.fine

    @property
    def durata(self) -> int:
        return (self.fine - self.inizio).days + 1


@dataclass(frozen=True)
class GiornoRetributivo:
    """Dati di calendario e retribuzione persa forniti dal chiamante.

    normale_lorda include soltanto voci garantite per QUEL giorno. Per un riposo
    non retribuito usare 0, non 8 ore fittizie. Il sabato resta indennizzabile
    INPS anche se lavorativo=False. festivo_retribuito comprende il patrono.
    obiettivo_ante_irpef, se presente, è il target finale DOPO l'applicazione
    della percentuale CCNL, non una base cui applicarla nuovamente.
    """

    normale_lorda: Decimal
    aliquota_contributiva_lavoratore: Decimal
    lavorativo: bool
    festivo_retribuito: bool
    obiettivo_ante_irpef: Decimal | None = None
    diritto_inps: bool = True

    def __post_init__(self) -> None:
        _decimal_non_negativo("normale lorda", self.normale_lorda)
        _decimal_non_negativo("aliquota contributiva", self.aliquota_contributiva_lavoratore)
        if self.aliquota_contributiva_lavoratore >= UNO:
            raise DatiMalattiaNonDeterminabili("Aliquota contributiva deve essere < 1")
        if self.obiettivo_ante_irpef is not None:
            _decimal_non_negativo("obiettivo ante IRPEF", self.obiettivo_ante_irpef)


@dataclass(frozen=True)
class RapportoMalattia:
    """Profilo esplicito: nessun automatismo 'D2 = CCNL datore metalmeccanici'.

    anzianita_da può includere anzianità contrattualmente riconosciuta. Per il
    CCNL somministrazione non determina le percentuali. In prova il trattamento
    non è determinato dai profili ordinari: viene rifiutato.
    """

    profilo: ProfiloMalattia
    assunzione: date
    tempo_determinato: bool
    fine_rapporto: date | None = None
    fine_missione: date | None = None
    anzianita_da: date | None = None
    in_prova: bool = False
    disabilita_comporto_2026_attestata: bool = False
    giorni_inps_pregressi: tuple[tuple[int, int], ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.profilo, ProfiloMalattia):
            raise DatiMalattiaNonDeterminabili("Selezionare un ProfiloMalattia esplicito")
        if self.tempo_determinato and self.fine_rapporto is None:
            raise DatiMalattiaNonDeterminabili("Per TD occorre la scadenza del rapporto")
        anni = set()
        for anno, giorni in self.giorni_inps_pregressi:
            _intero_non_negativo("anno INPS pregresso", anno)
            _intero_non_negativo("giorni INPS pregressi", giorni)
            if anno in anni or not 1 <= anno <= 9999 or giorni > 366:
                raise DatiMalattiaNonDeterminabili("Contatori INPS pregressi duplicati o non validi")
            anni.add(anno)
        for fine in (self.fine_rapporto, self.fine_missione):
            if fine is not None and fine < self.assunzione:
                raise DatiMalattiaNonDeterminabili("Scadenza precedente all'assunzione")
        if self.anzianita_da is not None and self.anzianita_da > self.assunzione:
            raise DatiMalattiaNonDeterminabili("Anzianità riconosciuta successiva all'assunzione")
        if self.in_prova:
            raise DatiMalattiaNonDeterminabili("Trattamento in prova da verificare separatamente")


@dataclass(frozen=True)
class RisultatoGiornoMalattia:
    data: date
    evento: str
    progressivo_evento_inps: int
    progressivo_anno_inps: int
    progressivo_trattamento_ccnl: int
    percentuale_ccnl: Decimal
    percentuale_inps: Decimal
    giorno_carenza: bool
    indennizzabile_inps: bool
    indennita_inps: Decimal
    indennita_inps_ratei: Decimal
    integrazione_datore: Decimal
    carenza_datore: Decimal
    imponibile_contributivo: Decimal
    contributi_lavoratore: Decimal
    imponibile_fiscale: Decimal
    inps_lordizzata: Decimal
    target_ante_irpef: Decimal
    conguaglio_netto_fiscale_necessario: bool
    motivo_inps: str
    motivo_ccnl: str

    @property
    def totale_competenze(self) -> Decimal:
        return self.indennita_inps + self.integrazione_datore + self.carenza_datore


@dataclass(frozen=True)
class TotaliMalattia:
    indennita_inps: Decimal
    indennita_inps_ratei: Decimal
    integrazione_datore: Decimal
    carenza_datore: Decimal
    imponibile_contributivo: Decimal
    contributi_lavoratore: Decimal
    imponibile_fiscale: Decimal

    @property
    def totale_competenze(self) -> Decimal:
        return self.indennita_inps + self.integrazione_datore + self.carenza_datore


def _fascia(rapporto: RapportoMalattia, inizio: date) -> int:
    anzianita = rapporto.anzianita_da or rapporto.assunzione
    if inizio <= _anniversario(anzianita, 3):
        return 0
    if inizio <= _anniversario(anzianita, 6):
        return 1
    return 2


def calcola_malattia(
    eventi: Iterable[EventoMalattia],
    calendario: Mapping[date, GiornoRetributivo],
    rapporto: RapportoMalattia,
    *,
    storico_completo: bool,
) -> tuple[RisultatoGiornoMalattia, ...]:
    """Calcola senza effetti collaterali tutte le giornate degli eventi.

    storico_completo=True dichiara che eventi contiene anche le assenze pregresse
    rilevanti: anno INPS, brevi nell'anno, trattamento economico e triennio CCNL.
    Il calendario deve contenere ogni giorno ancora in rapporto, anche i riposi.
    Dopo la scadenza TD gli importi sono zero; dopo una cessazione TI o la fine
    missione TI si richiedono dati/regime diversi e il calcolo fallisce.
    """
    if storico_completo is not True:
        raise DatiMalattiaNonDeterminabili("Occorre lo storico completo, non solo il mese")
    ordinati = sorted(eventi, key=lambda e: e.inizio)
    risultati: list[RisultatoGiornoMalattia] = []
    identificativi: set[str] = set()
    anno_inps: dict[int, int] = dict(rapporto.giorni_inps_pregressi)
    anno_ccnl: dict[int, int] = {}
    brevi: dict[int, int] = {}
    assenze_triennio: list[date] = []
    precedente: EventoMalattia | None = None
    progressivo_inps = 0
    progressivo_ccnl = 0
    giorni_ricovero_aggiuntivi = 0
    massimo_td = 180

    for evento in ordinati:
        if evento.identificativo in identificativi:
            raise DatiMalattiaNonDeterminabili("Identificativo evento duplicato")
        identificativi.add(evento.identificativo)
        if evento.inizio < rapporto.assunzione:
            raise DatiMalattiaNonDeterminabili("Evento precedente al rapporto: fornire contatori separati al consulente")
        if precedente is not None and evento.inizio <= precedente.fine:
            raise DatiMalattiaNonDeterminabili("Eventi sovrapposti: unificare i certificati")
        if evento.ricaduta_di is not None:
            if (precedente is None or evento.ricaduta_di != precedente.identificativo
                    or not 1 <= (evento.inizio - precedente.fine).days <= 30):
                raise DatiMalattiaNonDeterminabili("Ricaduta senza precedente valido entro 30 giorni")
            if (evento.rmg.ordinaria != precedente.rmg.ordinaria
                    or evento.rmg.ratei != precedente.rmg.ratei):
                raise DatiMalattiaNonDeterminabili("La ricaduta conserva la RMG dell'evento precedente")
        else:
            if precedente is not None and evento.inizio == precedente.fine + GIORNO:
                raise DatiMalattiaNonDeterminabili("Certificati contigui: unificare oppure attestare la ricaduta")
            progressivo_inps = 0
            if rapporto.tempo_determinato:
                if evento.giorni_lavorati_12_mesi is None:
                    raise DatiMalattiaNonDeterminabili("TD: mancano giorni lavorati nei 12 mesi precedenti")
                massimo_td = min(180, max(30, evento.giorni_lavorati_12_mesi)) if evento.giorni_lavorati_12_mesi else 0
        # 61 giorni INTERI dalla ripresa: ripresa = precedente.fine + 1.
        if precedente is None or (evento.inizio - precedente.fine).days - 1 >= 61:
            progressivo_ccnl = 0
            giorni_ricovero_aggiuntivi = 0

        fascia = _fascia(rapporto, evento.inizio)
        piena = (122, 153, 214)[fascia]
        breve = (183, 274, 365)[fascia]
        prolungato = (274, 411, 548)[fascia]
        # Il requisito clinico delle altre causali non è inferito da sole date.
        diritto_prolungato = evento.durata >= 91 or evento.comporto_prolungato_attestato
        limite_comporto = prolungato if diritto_prolungato else breve
        extra_disabilita = (30, 45, 60)[fascia] if rapporto.disabilita_comporto_2026_attestata else 0
        inizio_triennio = _anniversario(evento.inizio, -3)
        assenze_triennio = [d for d in assenze_triennio if d >= inizio_triennio]
        esente_breve = evento.esclusione_eventi_brevi or bool(evento.ricoveri)
        numero_breve = 0
        if evento.durata <= 5 and not esente_breve:
            if evento.ricaduta_di is not None and rapporto.profilo == ProfiloMalattia.FEDERMECCANICA_INDUSTRIA:
                raise DatiMalattiaNonDeterminabili("Ricaduta breve: classificazione degli eventi brevi CCNL da attestare")
            brevi[evento.inizio.year] = brevi.get(evento.inizio.year, 0) + 1
            numero_breve = brevi[evento.inizio.year]

        for indice in range(evento.durata):
            giorno = evento.inizio + timedelta(days=indice)
            progressivo_inps += 1
            anno_inps[giorno.year] = anno_inps.get(giorno.year, 0) + 1
            anno_ccnl[giorno.year] = anno_ccnl.get(giorno.year, 0) + 1
            annuale = anno_inps[giorno.year]
            carenza = progressivo_inps <= 3
            ricovero = next((r for r in evento.ricoveri if r.inizio <= giorno <= r.fine), None)
            aggiuntivo = (rapporto.profilo == ProfiloMalattia.FEDERMECCANICA_INDUSTRIA
                          and ricovero is not None and (ricovero.fine - ricovero.inizio).days + 1 > 10
                          and giorni_ricovero_aggiuntivi < 61)
            if aggiuntivo:
                giorni_ricovero_aggiuntivi += 1
            else:
                progressivo_ccnl += 1
            assenze_triennio.append(giorno)

            oltre_td = (rapporto.tempo_determinato and rapporto.fine_rapporto is not None
                        and giorno > rapporto.fine_rapporto)
            if not oltre_td:
                if rapporto.fine_rapporto is not None and giorno > rapporto.fine_rapporto:
                    raise DatiMalattiaNonDeterminabili("Cessazione TI: applicare disciplina disoccupati/sospesi separatamente")
                if (rapporto.profilo == ProfiloMalattia.SOMMINISTRAZIONE_2025
                        and rapporto.fine_missione is not None and giorno > rapporto.fine_missione):
                    raise DatiMalattiaNonDeterminabili("Fine missione: verificare disponibilità TI o scadenza rapporto TD")
                if giorno not in calendario:
                    raise DatiMalattiaNonDeterminabili(f"Manca calendario retributivo del {giorno.isoformat()}")
                base = calendario[giorno]
            else:
                base = None

            p_inps = ZERO if carenza else (Decimal("0.50") if progressivo_inps <= 20 else Decimal("0.6666"))
            if ricovero is not None and not ricovero.familiari_a_carico and giorno < ricovero.fine:
                p_inps *= Decimal("0.4")
            if oltre_td:
                motivo_inps = "rapporto_td_cessato"
            elif base is not None and not base.diritto_inps:
                motivo_inps = "diritto_inps_non_riconosciuto"
            elif annuale > 180:
                motivo_inps = "massimo_annuo_180"
            elif rapporto.tempo_determinato and progressivo_inps > massimo_td:
                motivo_inps = "massimo_td_per_evento"
            elif rapporto.tempo_determinato and massimo_td == 30 and annuale > 30:
                # La garanzia minima TD è di 30 giorni di calendario nell'anno,
                # non una nuova dotazione per ciascun episodio (circ. 160/1983).
                motivo_inps = "massimo_td_annuo_30"
            elif carenza:
                motivo_inps = "carenza"
            elif giorno.weekday() == 6:
                motivo_inps = "domenica_operaio"
            elif base is not None and base.festivo_retribuito:
                motivo_inps = "festivo_retribuito"
            else:
                motivo_inps = "indennizzabile"
            indennizzabile = motivo_inps == "indennizzabile"
            inps = evento.rmg.totale * p_inps if indennizzabile else ZERO
            inps_ratei = evento.rmg.ratei * p_inps if indennizzabile else ZERO

            motivo_ccnl = "ordinario"
            if oltre_td:
                percentuale = ZERO
                motivo_ccnl = "rapporto_td_cessato"
            elif rapporto.profilo == ProfiloMalattia.SOMMINISTRAZIONE_2025:
                percentuale = UNO if carenza or progressivo_inps > 20 else Decimal("0.75")
                if anno_ccnl[giorno.year] > 180:
                    raise DatiMalattiaNonDeterminabili("Oltre comporto somministrazione: verificare aspettativa e terapie salvavita")
                if motivo_inps in ("massimo_td_per_evento", "massimo_td_annuo_30",
                                   "massimo_annuo_180", "diritto_inps_non_riconosciuto"):
                    percentuale = ZERO
                    motivo_ccnl = "art41_comma5_senza_indennita"
            else:
                percentuale = UNO if aggiuntivo or progressivo_ccnl <= piena else Decimal("0.80")
                if len(assenze_triennio) > limite_comporto:
                    if (extra_disabilita and giorno >= date(2026, 1, 1)
                            and len(assenze_triennio) <= limite_comporto + extra_disabilita):
                        percentuale = Decimal("0.80")
                        motivo_ccnl = "estensione_disabilita_2026"
                    else:
                        raise DatiMalattiaNonDeterminabili("Comporto superato: verificare prolungamento/aspettativa")
                if numero_breve >= 4 and indice < 3:
                    percentuale = Decimal("0.66") if numero_breve == 4 else Decimal("0.50")
                    motivo_ccnl = "riduzione_eventi_brevi"
                elif aggiuntivo:
                    motivo_ccnl = "ricovero_aggiuntivo_100"

            aliquota = base.aliquota_contributiva_lavoratore if base is not None else ZERO
            target = ZERO
            if base is not None and percentuale:
                target = (base.obiettivo_ante_irpef if base.obiettivo_ante_irpef is not None
                          else base.normale_lorda * percentuale * (UNO - aliquota))
            lordizzata = inps / (UNO - aliquota)
            azienda = max(ZERO, (target - inps) / (UNO - aliquota))
            quota_carenza = azienda if carenza else ZERO
            integrazione = ZERO if carenza else azienda
            contributi = azienda * aliquota
            risultati.append(RisultatoGiornoMalattia(
                giorno, evento.identificativo, progressivo_inps, annuale, progressivo_ccnl,
                percentuale, p_inps, carenza, indennizzabile, inps, inps_ratei,
                integrazione, quota_carenza, azienda, contributi,
                inps + azienda - contributi, lordizzata, target,
                base is not None and base.obiettivo_ante_irpef is None and azienda > ZERO,
                motivo_inps, motivo_ccnl,
            ))
        precedente = evento
    return tuple(risultati)


def riepiloga_mese(
    giorni: Iterable[RisultatoGiornoMalattia], anno: int, mese: int,
) -> TotaliMalattia:
    """Somma le sole quote malattia; non arrotonda e non aggiunge ferie/TFR/ratei."""
    date(anno, mese, 1)
    totali = [ZERO] * 7
    for giorno in giorni:
        if giorno.data.year == anno and giorno.data.month == mese:
            valori = (giorno.indennita_inps, giorno.indennita_inps_ratei,
                      giorno.integrazione_datore, giorno.carenza_datore,
                      giorno.imponibile_contributivo, giorno.contributi_lavoratore,
                      giorno.imponibile_fiscale)
            for i, valore in enumerate(valori):
                totali[i] += valore
    return TotaliMalattia(*totali)
