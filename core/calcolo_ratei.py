"""Ratei orari in somministrazione: maturazione distinta dalla liquidazione.

CCNL Assolavoro 2025, art. 30, commi 7 e 11. Le ore utili e la paga utile
sono input contrattuali espliciti, non desunti da turni, importi o giorni INPS.
Nessuna funzione quantizza: ore e valori si arrotondano solo alla destinazione
contabile o alla visualizzazione, non a ogni evento di maturazione.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

D = Decimal
ZERO = D("0")


def _finito(nome: str, valore: Decimal) -> None:
    if not isinstance(valore, Decimal):
        raise TypeError(f"{nome} deve essere Decimal")
    if not valore.is_finite():
        raise ValueError(f"{nome} deve essere finito")


def _non_negativo(nome: str, valore: Decimal) -> None:
    _finito(nome, valore)
    if valore < ZERO:
        raise ValueError(f"{nome} non può essere negativo")


def _positivo(nome: str, valore: Decimal) -> None:
    _finito(nome, valore)
    if valore <= ZERO:
        raise ValueError(f"{nome} deve essere positivo")


@dataclass(frozen=True)
class RisultatoTredicesima:
    lordo_maturato: Decimal
    quota_ratei_inps_lorda_gia_corrisposta: Decimal
    anticipi_lordi: Decimal
    lordo_da_liquidare: Decimal


def maturazione_tredicesima(
    ore_utili: Decimal, *, coefficiente: Decimal = D("0.0833")
) -> Decimal:
    """Restituisce il credito in ore di tredicesima, senza arrotondamenti.

    L'8,33% è il coefficiente scritto nel CCNL, non l'approssimazione di 1/12.
    Un coefficiente differente richiede una previsione contrattuale esplicita.
    Non si applica alcuna soglia di giorni per il mese parziale di missione.
    """
    _non_negativo("ore_utili", ore_utili)
    _positivo("coefficiente", coefficiente)
    return ore_utili * coefficiente


def liquida_tredicesima(
    ore_maturate: Decimal,
    paga_oraria_utile: Decimal,
    *,
    quota_ratei_inps_lorda_gia_corrisposta: Decimal = ZERO,
    anticipi_lordi: Decimal = ZERO,
) -> RisultatoTredicesima:
    """Valorizza tutte le ore alla paga utile del mese di pagamento.

    Le deduzioni sono quote contabili lorde già corrisposte, riferite alla
    tredicesima liquidata. Non sono l'indennità INPS totale, né quote nette
    convertite automaticamente in debito lordo. Il chiamante cura l'eventuale
    arrotondamento monetario e la successiva fiscalità, senza dedurle di nuovo.
    """
    _non_negativo("ore_maturate", ore_maturate)
    _positivo("paga_oraria_utile", paga_oraria_utile)
    _non_negativo("quota_ratei_inps_lorda_gia_corrisposta",
                  quota_ratei_inps_lorda_gia_corrisposta)
    _non_negativo("anticipi_lordi", anticipi_lordi)
    lordo = ore_maturate * paga_oraria_utile
    gia_corrisposto = quota_ratei_inps_lorda_gia_corrisposta + anticipi_lordi
    if gia_corrisposto > lordo:
        raise ValueError("Le quote già corrisposte superano il lordo maturato")
    return RisultatoTredicesima(
        lordo, quota_ratei_inps_lorda_gia_corrisposta, anticipi_lordi,
        lordo - gia_corrisposto,
    )


def maturazione_istituto(
    ore_utili: Decimal, ore_annue: Decimal, divisore_mensile: Decimal
) -> Decimal:
    """Matura ferie, ROL o altro istituto, con input separati per ciascuno.

    ore_utili comprende soltanto le ore lavorate e quelle dovute che danno
    diritto a questo specifico istituto. ore_annue non è un valore universale.
    """
    _non_negativo("ore_utili", ore_utili)
    _non_negativo("ore_annue", ore_annue)
    _positivo("divisore_mensile", divisore_mensile)
    return ore_utili * ore_annue / (divisore_mensile * D("12"))


def saldo_istituto(
    saldo_iniziale: Decimal,
    maturato: Decimal,
    goduto: Decimal,
    liquidato: Decimal = ZERO,
) -> Decimal:
    """Saldo in ore: iniziale + maturato - goduto - liquidato.

    Un saldo negativo è ammesso (ferie anticipate). Le quantità godute e
    liquidate sono movimenti distinti: non registrare due volte le stesse ore.
    """
    _finito("saldo_iniziale", saldo_iniziale)
    _non_negativo("maturato", maturato)
    _non_negativo("goduto", goduto)
    _non_negativo("liquidato", liquidato)
    return saldo_iniziale + maturato - goduto - liquidato
