"""Collegamento delle quote di malattia al lordo e alle ritenute del mese.

Il lordo residuo esclude già il periodo sostituito: non si paga il turno due
volte. RMG e normale retribuzione garantita restano input documentati.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from decimal import Decimal, ROUND_CEILING
from typing import Iterable, Mapping
from datetime import date

from calcolo_lordo import centesimi
from calcolo_malattia import (
    EventoMalattia, GiornoRetributivo, RapportoMalattia,
    TotaliMalattia, calcola_malattia, riepiloga_mese,
)
from calcolo_netto import DatiNettoMese, ProfiloFiscale, RisultatoNetto, calcola_netto

D = Decimal
ZERO = D("0")


@dataclass(frozen=True)
class StipendioConMalattia:
    malattia: TotaliMalattia
    dati_fiscali: DatiNettoMese
    netto: RisultatoNetto
    integrazione_fiscale_aggiuntiva: Decimal
    netto_garantito: Decimal | None
    garanzia_netto_fiscale_da_verificare: bool


def integra_fino_al_netto(dati: DatiNettoMese, profilo: ProfiloFiscale,
                          obiettivo: Decimal) -> tuple[Decimal, RisultatoNetto]:
    """Trova un'integrazione lorda che raggiunge il target netto esplicito.

    Il target deve essere già determinato dalla garanzia contrattuale, non viene
    inventato dal programma. Il reddito annuo presunto è mantenuto fisso durante
    il calcolo: il risultato è condizionato al profilo fiscale fornito.
    Nessuna trattenuta negativa se le quote già spettanti superano il target.
    """
    if not obiettivo.is_finite() or obiettivo < ZERO:
        raise ValueError("Obiettivo netto non valido")
    obiettivo = centesimi(obiettivo)
    base = calcola_netto(dati, profilo)
    if base.netto >= obiettivo:
        return ZERO, base
    # Limite superiore dal massimo marginale IRPEF del 43%, più margine per
    # arrotondamenti. Non è un numero di tentativi scelto arbitrariamente.
    ritenzione_minima = (D("1") - profilo.aliquota_ivs - profilo.aliquota_fsbs) * D("0.57")
    massimo = int(((obiettivo - base.netto + D("2")) / ritenzione_minima
                   * D("100")).to_integral_value(rounding=ROUND_CEILING))

    def valuta(centesimi_aggiunti: int) -> RisultatoNetto:
        return calcola_netto(replace(dati, lordo_monetario=dati.lordo_monetario
                                     + D(centesimi_aggiunti) / D("100")), profilo)

    alto = valuta(massimo)
    if alto.netto < obiettivo:
        raise ArithmeticError("Profilo fiscale incompatibile con il limite di lordizzazione")
    minimo = 0
    # Mantiene netto(minimo)<target<=netto(massimo), anche con i piccoli salti
    # contributivi all'arrotondamento dell'imponibile previdenziale all'euro.
    while massimo - minimo > 1:
        medio = (minimo + massimo) // 2
        risultato = valuta(medio)
        if risultato.netto >= obiettivo:
            massimo, alto = medio, risultato
        else:
            minimo = medio
    return D(massimo) / D("100"), alto


def calcola_stipendio_con_malattia(
    eventi: Iterable[EventoMalattia], calendario: Mapping[date, GiornoRetributivo],
    rapporto: RapportoMalattia, anno: int, mese: int,
    competenze_residue: DatiNettoMese, profilo: ProfiloFiscale, *,
    storico_completo: bool, netto_garantito: Decimal | None = None,
) -> StipendioConMalattia:
    """Calcola malattia e netto senza confondere quote INPS e quote aziendali.

    competenze_residue contiene le sole competenze monetarie del mese NON già
    sostituite dalla malattia, incluse eventuali festività pagate separatamente.
    Se normale_lorda nel calendario comprende una festività, questa non deve
    essere nuovamente presente nelle competenze residue. Maggiorazioni/gettoni
    garantiti vanno determinati dal contratto, non presunti dal codice M.
    L'INPS totale, inclusi i ratei, è già usata per ridurre l'integrazione
    ordinaria: malattia.indennita_inps_ratei non è automaticamente un anticipo
    residuo da sottrarre alla tredicesima, né identifica la sola tredicesima.
    """
    giorni = calcola_malattia(eventi, calendario, rapporto,
                              storico_completo=storico_completo)
    aliquota = profilo.aliquota_ivs + profilo.aliquota_fsbs
    for giorno in giorni:
        if giorno.data.year == anno and giorno.data.month == mese:
            if giorno.data in calendario and calendario[giorno.data].aliquota_contributiva_lavoratore != aliquota:
                raise ValueError("Aliquote contributive malattia e netto non coerenti")
    totali = riepiloga_mese(giorni, anno, mese)
    quota_inps = centesimi(totali.indennita_inps)
    quote_azienda = centesimi(totali.carenza_datore) + centesimi(totali.integrazione_datore)
    dati = replace(competenze_residue,
                   lordo_monetario=competenze_residue.lordo_monetario + quota_inps + quote_azienda,
                   indennita_inps_esente_contributi=competenze_residue.indennita_inps_esente_contributi + quota_inps)
    integrazione = ZERO
    if netto_garantito is None:
        netto = calcola_netto(dati, profilo)
    else:
        integrazione, netto = integra_fino_al_netto(dati, profilo, netto_garantito)
        dati = replace(dati, lordo_monetario=dati.lordo_monetario + integrazione)
    necessita_verifica = netto_garantito is None and any(
        g.data.year == anno and g.data.month == mese and g.conguaglio_netto_fiscale_necessario
        for g in giorni)
    return StipendioConMalattia(totali, dati, netto, integrazione,
                               netto_garantito, necessita_verifica)
