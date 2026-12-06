"""Stima del lordo dai turni standard di 8 ore, senza interfaccia o calcolo fiscale.

Le regole delle maggiorazioni sono empiriche per codice turno e giorno d'inizio,
con quantità confrontate con le causali Zucchetti. Eventi e premi sono input separati.
Eseguire: python calcolo_lordo.py
"""

from __future__ import annotations

import argparse
import csv
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Iterable

D = Decimal
ZERO = D("0")
OTTO = D("8")
TARIFFE = {10: D("1.17087"), 20: D("2.34173"), 25: D("2.92717"),
           35: D("4.09803"), 45: D("5.26890"), 50: D("5.85434"),
           60: D("7.02520")}
CODICI = frozenset(("0", "1", "2", "3", "R", "C", "COMP", "F", "P", "ROL", "H"))
PATRONO_AZIENDALE = (9, 13)  # Festa dell'uva, comunicata dall'utente.


def centesimi(importo: Decimal) -> Decimal:
    return importo.quantize(D("0.01"), rounding=ROUND_HALF_UP)


@dataclass(frozen=True)
class Giorno:
    data: date
    codice: str
    ore_visibili: Decimal | None = None


@dataclass(frozen=True)
class ConfigurazioneLordo:
    """Tariffe contrattuali esplicite; non modifica le costanti del modello."""
    tariffe: tuple[tuple[int, Decimal], ...] = tuple(TARIFFE.items())
    gettone_diurno: Decimal = D("2")
    gettone_notturno: Decimal = D("4")
    gettone_festivo_diurno: Decimal = D("30")
    gettone_festivo_notturno: Decimal = D("35")

    def __post_init__(self) -> None:
        if (len(self.tariffe) != len(TARIFFE)
                or {p for p, _ in self.tariffe} != set(TARIFFE)):
            raise ValueError("Occorrono tutte le tariffe delle maggiorazioni")
        valori = tuple(v for _, v in self.tariffe) + (
            self.gettone_diurno, self.gettone_notturno,
            self.gettone_festivo_diurno, self.gettone_festivo_notturno)
        if any(not isinstance(v, Decimal) or not v.is_finite() or v < ZERO
               for v in valori):
            raise ValueError("Tariffe e gettoni devono essere Decimal finiti non negativi")


@dataclass(frozen=True)
class EventiMese:
    paga_oraria: Decimal
    premio_mensile: Decimal
    ore_festivita_goduta: Decimal = ZERO
    ore_festivita_non_goduta: Decimal = ZERO
    ore_assemblea: Decimal = ZERO
    ore_assemblea_incluse_nelle_visibili: Decimal = ZERO
    ore_visita_medica_pagate: Decimal = ZERO
    ore_rol_al_posto_di_ferie: Decimal = ZERO
    festivi: frozenset[date] = frozenset()
    configurazione: ConfigurazioneLordo = ConfigurazioneLordo()


@dataclass(frozen=True)
class Risultato:
    base: Decimal
    premio_mensile: Decimal
    gettoni: Decimal
    maggiorazioni: Decimal
    ore_ordinarie: Decimal
    ore_ferie: Decimal
    ore_rol: Decimal
    ore_maggiorazioni: tuple[tuple[int, Decimal], ...]
    ore_assemblea: Decimal
    ore_festivita_goduta: Decimal

    @property
    def lordo(self) -> Decimal:
        return self.base + self.premio_mensile + self.gettoni + self.maggiorazioni


def leggi_turni(percorso: Path) -> list[Giorno]:
    """Legge solo la sezione DATI di Turni.txt, conservando le celle ore vuote."""
    giorni = []
    with percorso.open(encoding="utf-8-sig", newline="") as file:
        for linea in file:
            if linea.strip() == "Data;Giorno;Codice;Ore_visibili":
                break
        else:
            raise ValueError("Sezione DATI non trovata in Turni.txt")
        for campi in csv.reader(file, delimiter=";"):
            if not campi:
                continue
            data, _, codice, ore = campi
            giorni.append(Giorno(date.fromisoformat(data), codice,
                                 D(ore.replace(",", ".")) if ore else None))
    return giorni


def calcola_mese(giorni: Iterable[Giorno], eventi: EventiMese) -> Risultato:
    """Calcola un singolo mese o periodo parziale di contratto.

    Per le maggiorazioni si ipotizza il turno programmato completo: anche un'ora
    pagata di assemblea conserva il trattamento del turno. Questa ipotesi è
    compatibile con giugno, ma non è una regola contrattuale dimostrata.
    Gli importi figurativi non sono input monetari e non entrano nel risultato.
    """
    if eventi.paga_oraria <= ZERO:
        raise ValueError("La paga oraria deve essere positiva")
    ore_eventi = (eventi.ore_festivita_goduta, eventi.ore_festivita_non_goduta,
                  eventi.ore_assemblea, eventi.ore_assemblea_incluse_nelle_visibili,
                  eventi.ore_visita_medica_pagate, eventi.ore_rol_al_posto_di_ferie)
    if any(ore < ZERO for ore in ore_eventi):
        raise ValueError("Le ore degli eventi non possono essere negative")
    if eventi.ore_assemblea_incluse_nelle_visibili > eventi.ore_assemblea:
        raise ValueError("Le ore assemblea incluse superano le ore assemblea totali")

    viste: set[date] = set()
    mese = None
    ore_ordinarie = ore_ferie = ore_rol = gettoni = ZERO
    ore_patrono = ZERO
    tariffe = dict(eventi.configurazione.tariffe)
    ore_maggiorazioni = {percentuale: ZERO for percentuale in tariffe}
    contiene_h = False

    for giorno in giorni:
        if giorno.data in viste:
            raise ValueError(f"Data duplicata: {giorno.data}")
        viste.add(giorno.data)
        mese_giorno = (giorno.data.year, giorno.data.month)
        if mese is None:
            mese = mese_giorno
        elif mese_giorno != mese:
            raise ValueError("Calcolare un solo mese alla volta")
        if giorno.codice not in CODICI:
            raise ValueError(f"Codice non supportato: {giorno.codice}")
        if giorno.ore_visibili is not None and not ZERO <= giorno.ore_visibili <= OTTO:
            raise ValueError(f"Ore fuori dal modello di turno standard: {giorno.data}")
        patrono = (giorno.data.month, giorno.data.day) == PATRONO_AZIENDALE
        if patrono and giorno.data.weekday() == 6:
            # Quota domenicale aggiuntiva, anche se il turno è lavorato.
            ore_patrono = D("6.67")

        codice = giorno.codice
        if codice in ("0", "1", "2", "3"):
            if giorno.ore_visibili is None:
                raise ValueError(f"Ore mancanti per il turno del {giorno.data}")
            ore_ordinarie += giorno.ore_visibili
        elif codice == "F":
            # F senza ore identifica una giornata intera; P/ROL invece è variabile.
            ore_ferie += OTTO if giorno.ore_visibili is None else giorno.ore_visibili
        elif codice in ("P", "ROL"):
            if giorno.ore_visibili is None:
                raise ValueError(f"Specificare le ore di permesso del {giorno.data}")
            ore_rol += giorno.ore_visibili
        elif codice == "H":
            if not (patrono and giorno.data.weekday() == 6):
                contiene_h = True
        if codice not in ("1", "2", "3"):
            continue

        festivo = patrono or giorno.data in eventi.festivi
        weekend_o_festivo = giorno.data.weekday() >= 5 or festivo
        notte = codice == "3"
        configurazione = eventi.configurazione
        gettoni += (configurazione.gettone_notturno if notte
                    else configurazione.gettone_diurno)
        if weekend_o_festivo:
            gettoni += (configurazione.gettone_festivo_notturno if notte
                        else configurazione.gettone_festivo_diurno)

        # La notte 22-06 mantiene il giorno d'inizio: non si divide a mezzanotte.
        # Il 25% riguarda tutte le notti e si aggiunge al 10% feriale o 50% festivo.
        if notte:
            ore_maggiorazioni[25] += OTTO
            percentuale, ore = (50 if weekend_o_festivo else 10), OTTO
        elif festivo or giorno.data.weekday() == 6:
            percentuale, ore = (35 if codice == "1" else 60), OTTO
        elif giorno.data.weekday() == 5:
            percentuale, ore = (20 if codice == "1" else 45), OTTO
        elif codice == "2":
            percentuale, ore = 20, D("4")
        else:
            continue
        ore_maggiorazioni[percentuale] += ore

    if mese is None:
        raise ValueError("Nessun giorno da calcolare")
    if contiene_h and eventi.ore_festivita_goduta + eventi.ore_festivita_non_goduta == ZERO:
        raise ValueError("Specificare il trattamento economico delle giornate H")
    if eventi.ore_rol_al_posto_di_ferie > ore_ferie:
        raise ValueError("La conversione ferie/ROL supera le ferie del calendario")

    ore_ordinarie += eventi.ore_visita_medica_pagate
    ore_ordinarie -= eventi.ore_assemblea_incluse_nelle_visibili
    if ore_ordinarie < ZERO:
        raise ValueError("Le ore assemblea superano le ore ordinarie visibili")
    ore_ferie -= eventi.ore_rol_al_posto_di_ferie
    ore_rol += eventi.ore_rol_al_posto_di_ferie
    quantita_base = (ore_ordinarie, ore_ferie, ore_rol, eventi.ore_assemblea,
                     eventi.ore_festivita_goduta, eventi.ore_festivita_non_goduta,
                     ore_patrono)
    base = sum((centesimi(ore * eventi.paga_oraria) for ore in quantita_base), ZERO)
    maggiorazioni = sum((centesimi(ore * tariffe[p])
                         for p, ore in ore_maggiorazioni.items()), ZERO)
    return Risultato(base, centesimi(eventi.premio_mensile), gettoni, maggiorazioni,
                     ore_ordinarie, ore_ferie, ore_rol,
                     tuple(sorted(ore_maggiorazioni.items())),
                     eventi.ore_assemblea, eventi.ore_festivita_goduta)


# Input documentati, non coefficienti per adattare le maggiorazioni ai totali.
# Patrono aziendale: 13 settembre; quota domenicale ricavata dalla data,
# separata dalla retribuzione e dalle maggiorazioni dell'eventuale turno lavorato.
EVENTI_DOCUMENTATI = {
    "2026-05": EventiMese(D("11.41182"), ZERO),
    "2026-06": EventiMese(D("11.68638"), D("43.33"),
                          ore_festivita_goduta=OTTO, ore_assemblea=D("1"),
                          festivi=frozenset((date(2026, 6, 2),))),
    "2026-07": EventiMese(D("11.68638"), D("51.67"),
                          ore_visita_medica_pagate=D("2.5")),
    "2026-08": EventiMese(D("11.68638"), D("51.67"),
                          ore_festivita_non_goduta=D("6.67"),
                          ore_rol_al_posto_di_ferie=D("16"),
                          festivi=frozenset((date(2026, 8, 15),))),
    "2026-09": EventiMese(D("11.68638"), D("51.67")),
    "2026-10": EventiMese(D("11.68638"), D("51.67"),
                          ore_festivita_non_goduta=D("6.67"),
                          ore_assemblea=D("1"), ore_assemblea_incluse_nelle_visibili=D("1"),
                          festivi=frozenset((date(2026, 10, 4),))),
}

# Usati soltanto DOPO il calcolo, per il confronto: mai per stimare un importo.
LORDI_RICOSTRUITI = {
    "2026-05": D("456.47"), "2026-06": D("2377.01"),
    "2026-07": D("2860.18"), "2026-08": D("2920.59"),
    "2026-09": D("3043.06"), "2026-10": D("2562.78"),
}


def confronta(percorso: Path) -> list[tuple[str, Risultato, Decimal]]:
    per_mese: dict[str, list[Giorno]] = {}
    for giorno in leggi_turni(percorso):
        chiave = giorno.data.strftime("%Y-%m")
        per_mese.setdefault(chiave, []).append(giorno)
    return [(mese, calcola_mese(per_mese[mese], eventi), LORDI_RICOSTRUITI[mese])
            for mese, eventi in EVENTI_DOCUMENTATI.items()]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("turni", nargs="?", type=Path,
                        default=Path(__file__).with_name("Turni.txt"))
    args = parser.parse_args()
    print("Mese;Lordo_stimato;Lordo_ricostruito;Scarto_euro;Errore_percentuale")
    for mese, risultato, effettivo in confronta(args.turni):
        scarto = risultato.lordo - effettivo
        errore = abs(scarto) / effettivo * 100
        valori = (risultato.lordo, effettivo, scarto, centesimi(errore))
        print(mese + ";" + ";".join(f"{v:.2f}".replace(".", ",") for v in valori))
    print("Confronto condizionato agli eventi documentati; non è una garanzia sui mesi futuri.")
    print("Novembre e dicembre esclusi: ore incomplete e cedolini di confronto assenti.")


if __name__ == "__main__":
    main()
