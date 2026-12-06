"""Self-contained browser adapter for the approved Decimal payroll engines.

MonthOverrides.sickness has two explicit modes:
* amounts: {mode, inps, employer, reference}, documented monthly gross totals;
* events: {mode, historicalComplete:true, relationship, events, calendar}.
  relationship: profile (somministrazione_2025 / federmeccanica_industria),
  hired, fixedTerm, end (required for TD), optional missionEnd, seniorityFrom,
  probation, certifiedDisabilityExtension, previousInpsDays {year:integer}.
  events: [{id,start,end,rmgOrdinary,rmgAccruals,rmgReference,
    workedDays12Months (required new TD event), relapseOf, shortEventExemption,
    certifiedExtendedProtection, hospitalizations:[{start,end,dependents}]}].
  calendar: {ISO-date:{normalGross,working,paidHoliday,inpsEligible?,
    contributionRate?}} for EVERY event day still employed, including rest.
  normalGross is the documented normal guaranteed DAILY gross, not hourly pay;
  contributionRate is a percentage (defaults to that month's IVS + FSBS).
  All relevant previous events must be included; no inferred net targets.
Decimal values are strings. Dates are ISO dates. Booleans must be booleans.
Actual salary comparison values are deliberately never read by this adapter.
"""
from __future__ import annotations

import calendar
import json
from datetime import date
from decimal import Context, Decimal, InvalidOperation, ROUND_CEILING, ROUND_HALF_UP, localcontext

from calcolo_lordo import ConfigurazioneLordo, EventiMese, Giorno, calcola_mese, centesimi
from calcolo_netto import (DatiNettoMese, ProfiloFiscale, ScaglioniIrpef,
                          calcola_netto, calcola_netto_tredicesima)
from calcolo_ratei import (liquida_tredicesima, maturazione_istituto,
                          maturazione_tredicesima, saldo_istituto)
from calcolo_malattia import (EventoMalattia, GiornoRetributivo, ProfiloMalattia,
                             RapportoMalattia, RetribuzioneMediaGiornaliera,
                             Ricovero, calcola_malattia)

D = Decimal
ZERO = D('0')
DEFAULTS = {
    'payRate': '11.68638', 'bonus': '51.67', 'superminimo': '0',
    'automaticPremiums': True, 'payDivisor': '173.33', 'premiumDivisor': '173',
    'superminimoThirteenth': False, 'assumedHours': '8',
    'paidHolidayHours': '0', 'unpaidHolidayHours': '0', 'assemblyHours': '0',
    'assemblyIncludedHours': '0', 'medicalHours': '0', 'rolConversionHours': '0',
    'deductionDays': None, 'annualDeduction': '1955', 'previousIncome': '0',
    'ivsRate': '9.19', 'fsbsRate': '0.15', 'shiftRelief': True,
    'renewalRelief': True, 'renewalIncrement': '0.27456', 'meal': '0',
    'additionalTaxes': '0', 'otherDeductions': '0', 'openingTaxable': '0',
    'openingRelief': '0', 'openingCarry': '0', 'roundCash': True,
    'taxThreshold1': '28000', 'taxThreshold2': '50000',
    'taxRate1': '23', 'taxRate2': '33', 'taxRate3': '43',
    'tariff10': '1.17087', 'tariff20': '2.34173', 'tariff25': '2.92717',
    'tariff35': '4.09803', 'tariff45': '5.26890', 'tariff50': '5.85434',
    'tariff60': '7.02520', 'dayToken': '2', 'nightToken': '4',
    'weekendDayToken': '30', 'weekendNightToken': '35',
    'annualLeaveHours': '160', 'annualRolHours': '104', 'monthlyDivisor': '173.33',
    'thirteenthCoefficient': '0.0833', 'thirteenthPayRate': '11.68638',
    'openingLeave': '0', 'openingRol': '0', 'usefulHours': None,
    'thirteenthPaidHours': '0', 'thirteenthAdvances': '0',
}
BOOLS = {'automaticPremiums', 'superminimoThirteenth', 'shiftRelief', 'renewalRelief', 'roundCash'}
PREMIUMS = (10, 20, 25, 35, 45, 50, 60)
CODES = {'', '0', '1', '2', '3', 'R', 'C', 'F', 'ROL', 'H', 'M'}
WORK = {'0', '1', '2', '3'}


class Incomplete(ValueError):
    """The calendar is valid but documented payroll inputs are missing."""


def number(value, name, *, negative=False):
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise ValueError(f'{name}: occorre un numero decimale')
    try:
        result = D(value)
    except (InvalidOperation, ValueError):
        raise ValueError(f'{name}: numero non valido') from None
    if not result.is_finite() or (not negative and result < ZERO):
        raise ValueError(f'{name}: numero non finito o fuori intervallo')
    return result


def integer(value, name, low=0, high=9999):
    result = number(value, name)
    if result != result.to_integral_value() or not low <= result <= high:
        raise ValueError(f'{name}: intero fuori intervallo')
    return int(result)


def boolean(value, name):
    if type(value) is not bool:
        raise ValueError(f'{name}: occorre vero o falso')
    return value


def iso(value):
    if not isinstance(value, str):
        raise ValueError('Data ISO richiesta')
    result = date.fromisoformat(value)
    if result.isoformat() != value:
        raise ValueError('Usare date YYYY-MM-DD')
    return result


def text(value, name):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'{name}: riferimento obbligatorio')
    return value.strip()


def fmt(value):
    return format(value, 'f')


def settings(annual, monthly):
    result = dict(DEFAULTS)
    for source in (annual, monthly):
        if not isinstance(source, dict):
            raise ValueError('Parametri mensili/annuali non validi')
        for key, value in source.items():
            if key in DEFAULTS and value not in (None, ''):
                result[key] = value
    automatic = boolean(result['automaticPremiums'], 'automaticPremiums')
    for key in result:
        if key in BOOLS:
            result[key] = boolean(result[key], key)
        elif automatic and key.startswith('tariff'):
            continue
        elif key == 'deductionDays':
            if result[key] is not None:
                result[key] = integer(result[key], key, 0, 31)
        elif key == 'usefulHours' and result[key] is None:
            continue
        else:
            result[key] = number(result[key], key,
                                 negative=key in ('openingLeave', 'openingRol'))
    for key in ('payRate', 'payDivisor', 'premiumDivisor', 'monthlyDivisor',
                'thirteenthCoefficient', 'thirteenthPayRate'):
        if result[key] <= ZERO:
            raise ValueError(f'{key}: deve essere positivo')
    if result['assumedHours'] > 8:
        raise ValueError('assumedHours: massimo 8 ore')
    if result['openingRelief'] > 1500:
        raise ValueError('openingRelief: massimo 1500')
    return result


def effective_premiums(s):
    """Resolve the same contractual tariffs for payroll and worker previews."""
    monthly_base = centesimi(s['payRate'] * s['payDivisor'])
    if s['automaticPremiums']:
        hourly_base = monthly_base / s['premiumDivisor']
        rates = {p: (hourly_base * p / 100).quantize(D('0.00001'), rounding=ROUND_HALF_UP)
                 for p in PREMIUMS}
    else:
        rates = {p: s[f'tariff{p}'] for p in PREMIUMS}
    return rates, {
        'rates': {str(p): fmt(rate) for p, rate in rates.items()},
        'monthlyBase': fmt(monthly_base), 'automatic': s['automaticPremiums'],
        'payDivisor': fmt(s['payDivisor']), 'premiumDivisor': fmt(s['premiumDivisor']),
    }


def contractual_rate(s, percent):
    return (centesimi(s['payRate'] * s['payDivisor']) / s['premiumDivisor']
            * percent / 100).quantize(D('0.00001'), rounding=ROUND_HALF_UP)


def day_options(item, day):
    code = item.get('code', '')
    premium = item.get('premiumPercent')
    premium = None if premium is None else number(premium, f'Maggiorazione {day}')
    overtime = number(item.get('overtimeHours', '0'), f'Straordinari {day}')
    extra = number(item.get('overtimePremiumPercent', '0'), f'Maggiorazione straordinari {day}')
    hours = item.get('hours')
    if hours not in (None, ''):
        hours = number(hours, f'Ore {day}')
        if hours > 8 or hours + overtime > 24:
            raise ValueError(f'{day}: ore ordinarie massimo 8 e totale massimo 24')
    if premium is not None and (code not in WORK or premium > 1000):
        raise ValueError(f'{day}: maggiorazione manuale ammessa solo su lavoro, massimo 1000%')
    if extra > 1000 or overtime > 24 or ((overtime or extra) and code not in WORK | {'R', 'C'}):
        raise ValueError(f'{day}: straordinari non validi')
    return premium, overtime, extra


def sickness(spec, year, month, s, days):
    """Return current-month INPS/employer and dates replaced by sickness."""
    sick_dates = {day for day, item in days if item['code'] == 'M'}
    if spec is None:
        if sick_dates:
            raise Incomplete('Malattia M: documentare RMG, normale garantita e rapporto oppure importi INPS/datore')
        return ZERO, ZERO, set(), []
    if not isinstance(spec, dict):
        raise ValueError('Malattia: oggetto richiesto')
    if spec.get('mode') == 'amounts':
        reference = text(spec.get('reference'), 'Malattia documentata')
        return (number(spec.get('inps'), 'Indennità INPS'),
                number(spec.get('employer'), 'Quota datore'), sick_dates,
                [{'Modalità': 'Importi mensili documentati', 'Riferimento': reference}])
    if spec.get('mode') != 'events':
        raise Incomplete('Malattia: selezionare modalità events o amounts')
    rel = spec.get('relationship', {})
    if not isinstance(rel, dict):
        raise ValueError('Rapporto malattia non valido')
    relationship = RapportoMalattia(
        ProfiloMalattia(rel.get('profile')), iso(rel.get('hired')),
        boolean(rel.get('fixedTerm'), 'Tempo determinato'),
        fine_rapporto=iso(rel['end']) if rel.get('end') else None,
        fine_missione=iso(rel['missionEnd']) if rel.get('missionEnd') else None,
        anzianita_da=iso(rel['seniorityFrom']) if rel.get('seniorityFrom') else None,
        in_prova=boolean(rel.get('probation', False), 'In prova'),
        disabilita_comporto_2026_attestata=boolean(rel.get('certifiedDisabilityExtension', False), 'Estensione certificata'),
        giorni_inps_pregressi=tuple((integer(k, 'Anno INPS', 1), integer(v, 'Giorni INPS', 0, 366))
                                   for k, v in rel.get('previousInpsDays', {}).items()))
    events = []
    for event in spec.get('events', []):
        events.append(EventoMalattia(
            text(event.get('id'), 'Identificativo evento'), iso(event.get('start')),
            iso(event.get('end')), RetribuzioneMediaGiornaliera(
                number(event.get('rmgOrdinary'), 'RMG ordinaria'),
                number(event.get('rmgAccruals'), 'RMG ratei'),
                text(event.get('rmgReference'), 'Provenienza RMG')),
            giorni_lavorati_12_mesi=(integer(event['workedDays12Months'], 'Giorni utili TD', 0, 366)
                                    if event.get('workedDays12Months') is not None else None),
            ricaduta_di=event.get('relapseOf') or None,
            esclusione_eventi_brevi=boolean(event.get('shortEventExemption', False), 'Esenzione eventi brevi'),
            comporto_prolungato_attestato=boolean(event.get('certifiedExtendedProtection', False), 'Comporto prolungato'),
            ricoveri=tuple(Ricovero(iso(h.get('start')), iso(h.get('end')),
                                   boolean(h.get('dependents'), 'Familiari a carico'))
                           for h in event.get('hospitalizations', []))))
    pay_calendar = {}
    for key, item in spec.get('calendar', {}).items():
        rate = number(item.get('contributionRate', s['ivsRate'] + s['fsbsRate']), 'Contributi malattia') / 100
        pay_calendar[iso(key)] = GiornoRetributivo(
            number(item.get('normalGross'), 'Normale lorda garantita'), rate,
            boolean(item.get('working'), 'Giorno lavorativo'),
            boolean(item.get('paidHoliday'), 'Festivo retribuito'),
            diritto_inps=boolean(item.get('inpsEligible', True), 'Diritto INPS'))
    calculated = calcola_malattia(events, pay_calendar, relationship,
                                 storico_completo=spec.get('historicalComplete') is True)
    current = [item for item in calculated if item.data.year == year and item.data.month == month]
    covered = {item.data for item in current}
    if not sick_dates <= covered:
        raise Incomplete('Giornate M non coperte dagli eventi di malattia documentati')
    if not current:
        raise Incomplete('Nessun evento di malattia documentato nel mese')
    detail = [{'Data': item.data.isoformat(), 'Evento': item.evento,
               'INPS': fmt(item.indennita_inps),
               'Datore': fmt(item.integrazione_datore + item.carenza_datore),
               'Motivo INPS': item.motivo_inps, 'Trattamento CCNL': item.motivo_ccnl,
               'Garanzia netta finale': ('Da verificare separatamente: normale lorda documentata, non target netto fiscale.'
                                         if item.conguaglio_netto_fiscale_necessario else 'Nessuna lordizzazione fiscale richiesta.')}
              for item in current]
    return (sum((item.indennita_inps for item in current), ZERO),
            sum((item.integrazione_datore + item.carenza_datore for item in current), ZERO), covered, detail)


def scoped_rules(rules, year, month, days, paid, worked, base):
    gross_lines, net_lines = [], []
    for rule in rules:
        if not isinstance(rule, dict):
            raise ValueError('Regola personalizzata non valida')
        if not boolean(rule.get('enabled', True), 'Regola abilitata'):
            continue
        months = rule.get('months', list(range(1, 13)))
        if not isinstance(months, list):
            raise ValueError('Mesi della regola non validi')
        months = [integer(m, 'Mese della regola', 1, 12) for m in months]
        if month not in months:
            continue
        start = iso(rule['from']) if rule.get('from') else None
        end = iso(rule['to']) if rule.get('to') else None
        if start and end and end < start:
            raise ValueError('Intervallo regola invertito')
        shift = rule.get('shift')
        if shift is not None and shift not in CODES:
            raise ValueError('Turno della regola non valido')
        weekdays = rule.get('weekdays')
        if weekdays is not None:
            if not isinstance(weekdays, list):
                raise ValueError('Giorni della regola non validi')
            weekdays = [integer(d, 'Giorno settimana', 0, 6) for d in weekdays] or None
        matched = [(day, item) for day, item in days
                   if (not start or day >= start) and (not end or day <= end)
                   and (shift is None or item['code'] == shift)
                   and (weekdays is None or (day.weekday() + 1) % 7 in weekdays)]
        if not matched:
            continue
        kind = rule.get('kind')
        scoped = start is not None or end is not None or shift is not None or weekdays is not None
        if kind in ('grossFixed', 'netFixed'):
            quantity = D('1')
        elif kind == 'workedHour':
            quantity = sum((worked.get(day, ZERO) for day, _ in matched), ZERO)
        elif kind == 'paidHour':
            quantity = (sum((paid.get(day, ZERO) for day, _ in matched), ZERO)
                        if scoped else paid[None])
        elif kind == 'grossPercent':
            quantity = base / 100
        else:
            raise ValueError('Tipo di regola non supportato')
        amount = number(rule.get('amount'), 'Importo regola', negative=True)
        line = {'label': text(rule.get('label'), 'Nome regola'), 'quantity': fmt(quantity),
                'rate': fmt(amount), 'amount': fmt(centesimi(quantity * amount)), 'group': 'custom'}
        (net_lines if kind == 'netFixed' else gross_lines).append(line)
    return gross_lines, net_lines


def fiscal_profile(s):
    brackets = ScaglioniIrpef(s['taxThreshold1'], s['taxThreshold2'],
                             s['taxRate1'] / 100, s['taxRate2'] / 100, s['taxRate3'] / 100)
    return ProfiloFiscale(None, None, 365, s['previousIncome'],
                         aliquota_ivs=s['ivsRate'] / 100,
                         aliquota_fsbs=s['fsbsRate'] / 100,
                         applica_sostitutiva_turni=s['shiftRelief'],
                         applica_sostitutiva_rinnovi=s['renewalRelief'],
                         detrazione_annua_anticipata=s['annualDeduction'], scaglioni=brackets)


def annual_thirteenth(annual, overrides, grouped, payment_month):
    """Value the entire configured annual credit once, at the payment profile."""
    scenario = {'paymentMonth': payment_month, 'accruedThroughMonth': 0}
    balance = advances = paid = ZERO
    missing, errors = [], []
    for month in range(1, 13):
        key = f'{month:02d}'
        override = overrides.get(key, {})
        try:
            if not isinstance(override, dict):
                raise ValueError('Dati mensili non validi')
            monthly = override.get('settings', {})
            if not isinstance(monthly, dict):
                raise ValueError('Parametri mensili non validi')
            explicit = any(monthly.get(name) not in (None, '') for name in
                           ('usefulHours', 'thirteenthPaidHours', 'thirteenthAdvances'))
            if not grouped[month] and not explicit:
                continue
            scenario['accruedThroughMonth'] = month
            s = settings(annual, monthly)
            if s['usefulHours'] is None:
                missing.append(key)
                continue
            hours = maturazione_tredicesima(s['usefulHours'], coefficiente=s['thirteenthCoefficient'])
            balance = saldo_istituto(balance, hours, s['thirteenthPaidHours'])
            advances += s['thirteenthAdvances']
            paid += s['thirteenthPaidHours']
        except (ValueError, TypeError, KeyError, AttributeError, InvalidOperation) as exc:
            scenario['accruedThroughMonth'] = month
            errors.append(f'{key}: {exc}')
    if errors:
        return dict(scenario, status='error', reason='Ratei non validi: ' + '; '.join(errors))
    if missing:
        return dict(scenario, status='incomplete',
                    reason='Storico dei ratei incompleto: ore utili non documentate per '
                    + ', '.join(missing)
                    + '; completare le ore utili nei parametri dei mesi indicati.')
    if not scenario['accruedThroughMonth']:
        return dict(scenario, status='empty')
    try:
        override = overrides.get(f'{payment_month:02d}', {})
        if not isinstance(override, dict):
            raise ValueError('Dati mensili non validi')
        s = settings(annual, override.get('settings', {}))
        pay = s['thirteenthPayRate']
        if s['superminimoThirteenth']:
            pay += s['superminimo'] / s['monthlyDivisor']
        remaining = liquida_tredicesima(balance, pay, anticipi_lordi=advances)
        gross = centesimi(remaining.lordo_da_liquidare)
        net = calcola_netto_tredicesima(gross, fiscal_profile(s))
        return dict(scenario, status='ok', accumulatedHours=fmt(balance), gross=fmt(gross),
                    net=fmt(net.netto_contabile), contributions=fmt(net.contributi),
                    taxes=fmt(net.irpef_netta + net.imposta_sostitutiva),
                    taxable=fmt(net.imponibile_ordinario), payRate=fmt(pay),
                    advances=fmt(advances), paidHours=fmt(paid))
    except (ValueError, TypeError, KeyError, AttributeError, InvalidOperation) as exc:
        return dict(scenario, status='error', reason=str(exc))


PAYMENT_FIELDS = ('gross', 'net', 'netAccounting', 'contributions', 'taxes',
                  'otherDeductions', 'taxable')


def allocate_payments(results, scenario, payment_month):
    for month, result in enumerate(results, 1):
        selected = month == payment_month
        ordinary_status = result['status']
        includes = selected and scenario['status'] == 'ok'
        fourteenth = result.get('fourteenth', {'status': 'empty'})
        includes_fourteenth = fourteenth['status'] == 'ok'
        payment = {'status': ordinary_status, 'includesThirteenth': includes,
                   'includesFourteenth': includes_fourteenth}
        result['payment'] = payment
        if ordinary_status in ('error', 'incomplete'):
            payment['error'] = result['error']
            continue
        if selected and scenario['status'] in ('error', 'incomplete'):
            payment.update(status=scenario['status'], error=scenario['reason'])
            continue
        if fourteenth['status'] == 'error':
            payment.update(status='error', error=fourteenth['reason'])
            continue
        if ordinary_status == 'empty' and not includes and not includes_fourteenth:
            continue
        payment['status'] = 'ok'
        for field in PAYMENT_FIELDS:
            ordinary = D(result[field]) if ordinary_status == 'ok' else ZERO
            extra = (D(scenario['net' if field == 'netAccounting' else field])
                     if includes and field != 'otherDeductions' else ZERO)
            payment[field] = fmt(ordinary + extra)
            if includes_fourteenth and field != 'otherDeductions':
                payment[field] = fmt(D(payment[field]) + D(
                    fourteenth['net' if field == 'netAccounting' else field]))
        payment['cashDifference'] = fmt(D(payment['net']) - D(payment['netAccounting']))
        payment['cashRounding'] = fmt(
            D(result['carry']) - D(result['details']['Arrotondamento precedente'])
            if ordinary_status == 'ok' else ZERO)


def fiscal_progress(results, annual, overrides, initial, scenario, payment_month):
    opening = initial['openingTaxable']
    gross = contributions = substitute = ZERO
    certain, from_month = True, None
    for month, result in enumerate(results, 1):
        override = overrides.get(f'{month:02d}', {})
        monthly = override.get('settings', {}) if isinstance(override, dict) else {}
        try:
            s = settings(annual, monthly)
            brackets = fiscal_profile(s).scaglioni
        except (ValueError, TypeError, KeyError, AttributeError, InvalidOperation):
            certain = False
            s = None
        if s is not None and monthly.get('openingTaxable') not in (None, ''):
            opening = s['openingTaxable']
            gross = contributions = substitute = ZERO
            certain, from_month = True, month
        if result['status'] == 'ok':
            if from_month is None:
                from_month = month
            gross += D(result['gross'])
            contributions += D(result['contributions'])
            substitute += D(result['substituteBases'])
        elif result['status'] != 'empty':
            if from_month is None:
                from_month = month
            certain = False
        if month == payment_month and scenario['status'] != 'empty':
            if from_month is None:
                from_month = month
            if scenario['status'] == 'ok':
                gross += D(scenario['gross'])
                contributions += D(scenario['contributions'])
            else:
                certain = False
        fourteenth = result.get('fourteenth')
        if fourteenth:
            if from_month is None:
                from_month = month
            if fourteenth['status'] == 'ok':
                gross += D(fourteenth['gross'])
                contributions += D(fourteenth['contributions'])
            else:
                certain = False
        taxable = opening + gross - contributions - substitute
        result['fiscalBreakdown'] = {
            'openingTaxable': fmt(opening), 'gross': fmt(gross),
            'contributions': fmt(contributions), 'substituteBases': fmt(substitute),
            'ordinaryTaxable': fmt(taxable), 'fromMonth': from_month,
            'throughMonth': month, 'certain': certain,
        }
        result['cumulativeTaxable'] = fmt(taxable)
        if s is not None:
            result['marginalRate'] = fmt(s['taxRate1'] if taxable < brackets.soglia1
                                       else s['taxRate2'] if taxable < brackets.soglia2
                                       else s['taxRate3'])
            threshold = (brackets.soglia1 if taxable < brackets.soglia1
                         else brackets.soglia2 if taxable < brackets.soglia2 else None)
            result['nextThreshold'] = fmt(threshold) if threshold is not None else None
        result['details']['Progressivo fiscale'] = (
            'Confermato sui dati inseriti' if certain
            else 'Provvisorio: mesi o tredicesima incompleti')


def payment_totals(results):
    valid = [item for item in results if item['payment']['status'] == 'ok']
    ordinary = [item for item in results if item['status'] == 'ok']
    incomplete = sum(item['payment']['status'] in ('incomplete', 'error') for item in results)
    totals = {field: fmt(sum((D(item['payment'][field]) for item in valid), ZERO))
              for field in PAYMENT_FIELDS}
    totals.update(status='partial' if incomplete else 'ok' if valid else 'empty',
                  workedHours=fmt(sum((D(item['workedHours']) for item in ordinary), ZERO)),
                  ordinaryGross=fmt(sum((D(item['gross']) for item in ordinary), ZERO)),
                  ordinaryNet=fmt(sum((D(item['net']) for item in ordinary), ZERO)),
                  validMonths=len(valid), incompleteMonths=incomplete)
    for field in ('gross', 'net'):
        totals['thirteenth' + field.capitalize()] = fmt(sum((
            D(item['payment'][field]) - (D(item[field]) if item['status'] == 'ok' else ZERO)
            - (D(item['fourteenth'][field]) if item['payment']['includesFourteenth'] else ZERO)
            for item in valid if item['payment']['includesThirteenth']), ZERO))
        totals['fourteenth' + field.capitalize()] = fmt(sum((
            D(item['fourteenth'][field]) for item in valid
            if item['payment']['includesFourteenth']), ZERO))
    return totals


def _calculate_year(payload):
    if not isinstance(payload, dict):
        raise ValueError('Oggetto anno richiesto')
    year = integer(payload.get('year'), 'Anno', 1, 9999)
    fourteenth_enabled = boolean(payload.get('fourteenthEnabled', True), 'Quattordicesima attiva')
    payment_month = integer(payload.get('thirteenthPaymentMonth', 12),
                            'Mese di attribuzione tredicesima', 1, 12)
    annual = payload.get('settings', {})
    initial = settings(annual, {})
    raw_days = payload.get('days', {})
    overrides = payload.get('months', {})
    rules = payload.get('rules', [])
    if not isinstance(raw_days, dict) or not isinstance(overrides, dict) or not isinstance(rules, list):
        raise ValueError('Calendario, mesi o regole non validi')
    grouped = {month: [] for month in range(1, 13)}
    for key, item in raw_days.items():
        day = iso(key)
        if day.year != year:
            raise ValueError('Data esterna all’anno selezionato')
        if not isinstance(item, dict):
            raise ValueError('Giornata non valida')
        code = item.get('code', '')
        if code not in CODES:
            raise ValueError(f'Codice non valido: {code}')
        if not code:
            day_options(item, day)
        if code:
            grouped[day.month].append((day, item))
    warnings = ['Stima delle ritenute mensili: nessun conguaglio annuo automatico.']
    if year != 2026:
        warnings.append(f'Anno {year}: riuso del modello fiscale 2026, normativa non verificata.')
    allowance = initial['openingRelief']
    carry = initial['openingCarry']
    leave_balance, rol_balance = initial['openingLeave'], initial['openingRol']
    certain = accrual_certain = True
    results = []
    for month in range(1, 13):
        key = f'{month:02d}'
        result = {'month': key, 'status': 'empty', 'warnings': [], 'lines': [],
                  'details': {'Metodo': 'Motori Decimal; ritenuta ordinaria mensile, non conguaglio.'}}
        results.append(result)
        days = sorted(grouped[month], key=lambda pair: pair[0])
        if not days:
            continue
        previous_state = (allowance, carry, leave_balance, rol_balance)
        try:
            override = overrides.get(key, {})
            if not isinstance(override, dict):
                raise ValueError('Dati mensili non validi')
            monthly_settings = override.get('settings', {})
            s = settings(annual, monthly_settings)
            tariffs, premium_preview = effective_premiums(s)
            for name in ('openingRelief', 'openingCarry', 'openingLeave', 'openingRol'):
                if name in monthly_settings and monthly_settings[name] not in (None, ''):
                    if name == 'openingRelief':
                        allowance = s[name]
                    elif name == 'openingCarry':
                        carry = s[name]
                    elif name == 'openingLeave':
                        leave_balance = s[name]
                    else:
                        rol_balance = s[name]
            configuration = ConfigurazioneLordo(
                tuple(tariffs.items()),
                s['dayToken'], s['nightToken'], s['weekendDayToken'], s['weekendNightToken'])
            try:
                inps, employer, covered, illness_details = sickness(override.get('sickness'), year, month, s, days)
            except (ValueError, TypeError, KeyError, AttributeError) as exc:
                raise Incomplete(f'Malattia non determinabile: {exc}') from exc
            gross_days, worked, paid = [], {}, {}
            removed_premiums = {p: ZERO for p in PREMIUMS}
            manual_hours, overtime_hours = {}, {}
            counts = {}
            holiday_dates = set()
            for day, item in days:
                code = item['code']
                counts[code] = counts.get(code, 0) + 1
                if boolean(item.get('holiday', False), 'Festivo'):
                    holiday_dates.add(day)
                if day in covered:
                    continue
                if code == 'M':
                    raise Incomplete('Malattia M senza trattamento documentato')
                hours = item.get('hours')
                if hours in (None, '') and code in WORK | {'ROL'}:
                    if code in WORK:
                        hours = s['assumedHours']
                        result['warnings'].append(f'{day}: ore programmate da Parametri {fmt(hours)}.')
                    else:
                        raise Incomplete(f'{day}: ore mancanti per ROL.')
                hours = None if hours in (None, '') else number(hours, f'Ore {day}')
                if hours is not None and hours > 8:
                    raise ValueError(f'{day}: ore fuori intervallo 0–8')
                if code in WORK and hours < 8 and code != '0':
                    result['warnings'].append(f'{day}: gettoni e maggiorazioni ipotizzati su turno completo.')
                premium, overtime, overtime_premium = day_options(item, day)
                if (hours or ZERO) + overtime > 24:
                    raise ValueError(f'{day}: totale ore oltre 24')
                if premium is not None:
                    manual_hours[premium] = manual_hours.get(premium, ZERO) + hours
                    original = calcola_mese([Giorno(day, code, hours)], EventiMese(
                        s['payRate'], ZERO, festivi=frozenset(holiday_dates),
                        configurazione=configuration))
                    for p, quantity in original.ore_maggiorazioni:
                        removed_premiums[p] += quantity
                overtime_hours[overtime_premium] = overtime_hours.get(overtime_premium, ZERO) + overtime
                worked[day] = hours if code in WORK else ZERO
                paid[day] = (hours if code in WORK | {'ROL'} else
                             (D('8') if hours is None else hours) if code == 'F' else
                             (hours or ZERO) if code == 'H' else ZERO)
                worked[day] += overtime
                paid[day] += overtime
                gross_days.append(Giorno(day, code, hours))
            if not gross_days:
                # A non-patron figurative day lets the pure gross API calculate only
                # explicitly supplied monthly events/bonus; sickness replaces shifts.
                gross_days = [Giorno(date(year, month, 1), 'C')]
            events = EventiMese(s['payRate'], s['bonus'], s['paidHolidayHours'],
                               s['unpaidHolidayHours'], s['assemblyHours'],
                               s['assemblyIncludedHours'], s['medicalHours'],
                               s['rolConversionHours'], frozenset(holiday_dates), configuration)
            try:
                gross_result = calcola_mese(gross_days, events)
            except ValueError as exc:
                if 'giornate H' in str(exc):
                    raise Incomplete(str(exc)) from exc
                raise
            patron = (D('6.67') if month == 9
                      and date(year, month, 13).weekday() == 6
                      and any(day.data.day == 13 for day in gross_days) else ZERO)
            paid_total = (gross_result.ore_ordinarie + gross_result.ore_ferie + gross_result.ore_rol
                          + s['assemblyHours'] + s['paidHolidayHours'] + s['unpaidHolidayHours'] + patron)
            premium_hours = {p: quantity - removed_premiums[p]
                             for p, quantity in gross_result.ore_maggiorazioni}
            premium_adjustment = sum((centesimi(quantity * tariffs[p])
                                      for p, quantity in premium_hours.items()), ZERO) - gross_result.maggiorazioni
            option_lines = [
                {'label': f'Maggiorazione manuale {fmt(p)}%', 'quantity': fmt(quantity),
                 'rate': fmt(contractual_rate(s, p)),
                 'amount': fmt(centesimi(quantity * contractual_rate(s, p))), 'group': 'premiums'}
                for p, quantity in manual_hours.items() if quantity]
            overtime_total = sum(overtime_hours.values(), ZERO)
            if overtime_total:
                option_lines.append({'label': 'Ore straordinarie', 'quantity': fmt(overtime_total),
                                     'rate': fmt(s['payRate']),
                                     'amount': fmt(centesimi(overtime_total * s['payRate'])), 'group': 'overtime'})
            option_lines.extend(
                {'label': f'Maggiorazione straordinari {fmt(p)}%', 'quantity': fmt(quantity),
                 'rate': fmt(contractual_rate(s, p)),
                 'amount': fmt(centesimi(quantity * contractual_rate(s, p))), 'group': 'overtime'}
                for p, quantity in overtime_hours.items() if p and quantity)
            paid_total += overtime_total
            paid[None] = paid_total
            # Effective calendar hours include scheduled work; monthly
            # medical/assembly/holiday adjustments remain unscoped.
            base = (gross_result.lordo + premium_adjustment
                    + sum((D(line['amount']) for line in option_lines), ZERO)
                    + centesimi(s['superminimo']) + centesimi(inps) + centesimi(employer))
            gross_rules, net_rules = scoped_rules(rules, year, month, days, paid, worked, base)
            custom_gross = sum((D(line['amount']) for line in gross_rules), ZERO)
            custom_net = sum((D(line['amount']) for line in net_rules), ZERO)
            gross = base + custom_gross
            if gross < ZERO:
                raise ValueError('Le regole producono un lordo negativo')
            deduction_days = s['deductionDays']
            if deduction_days is None:
                deduction_days = calendar.monthrange(year, month)[1]
            profile = fiscal_profile(s)
            net = calcola_netto(DatiNettoMese(
                gross, deduction_days, indennita_inps_esente_contributi=centesimi(inps),
                quota_turni_lorda_ammissibile=centesimi(premium_hours[25] * tariffs[25]),
                quota_rinnovi_lorda_ammissibile=centesimi(gross_result.ore_ordinarie * s['renewalIncrement']),
                imponibile_turni_gia_agevolato=allowance, mensa=s['meal'],
                rate_addizionali=s['additionalTaxes'], altre_trattenute=s['otherDeductions']), profile)
            previous_carry = carry
            accounting = net.netto_contabile + custom_net
            cash = accounting - previous_carry
            carry = ZERO
            if s['roundCash']:
                rounded = cash.to_integral_value(rounding=ROUND_CEILING)
                carry = rounded - cash
                cash = rounded
            allowance += net.imponibile_turni_agevolato
            quantities = [('Ore ordinarie', gross_result.ore_ordinarie),
                          ('Ferie godute', gross_result.ore_ferie), ('ROL goduti', gross_result.ore_rol),
                          ('Assemblea', s['assemblyHours']), ('Festività godute', s['paidHolidayHours']),
                          ('Festività non godute', s['unpaidHolidayHours']), ('Patrono domenicale', patron)]
            lines = [{'label': label, 'quantity': fmt(quantity), 'rate': fmt(s['payRate']),
                      'amount': fmt(centesimi(quantity * s['payRate'])),
                      'group': 'base' if label in ('Ore ordinarie', 'Ferie godute', 'ROL goduti') else 'events'}
                     for label, quantity in quantities if quantity]
            lines.extend({'label': f'Maggiorazione {p}%', 'quantity': fmt(hours), 'group': 'premiums',
                          'rate': fmt(tariffs[p]), 'amount': fmt(centesimi(hours * tariffs[p]))}
                         for p, hours in premium_hours.items() if hours)
            lines.extend(option_lines)
            for label, amount in [('Premio mensile', gross_result.premio_mensile),
                                  ('Gettoni', gross_result.gettoni), ('Superminimo mensile', centesimi(s['superminimo'])),
                                  ('Malattia INPS (esente contributi)', centesimi(inps)),
                                  ('Malattia datore', centesimi(employer))]:
                if amount:
                    group = 'premiums' if label == 'Gettoni' else 'events' if label.startswith('Malattia') else 'base'
                    lines.append({'label': label, 'quantity': '1', 'rate': fmt(amount), 'amount': fmt(amount), 'group': group})
            if not lines:
                lines.append({'label': 'Nessuna voce monetaria; calendario figurativo', 'quantity': '0', 'rate': '0', 'amount': '0', 'group': 'base'})
            result.update(status='ok', lines=lines + gross_rules, gross=fmt(gross), net=fmt(cash),
                          netAccounting=fmt(net.netto_contabile), workedHours=fmt(sum(worked.values(), ZERO)),
                          paidHours=fmt(paid_total), shiftCounts={k: str(v) for k, v in counts.items()},
                          contributions=fmt(net.contributi),
                          taxes=fmt(net.irpef_netta + net.imposta_sostitutiva + s['additionalTaxes']),
                          otherDeductions=fmt(s['meal'] + s['otherDeductions']),
                          taxable=fmt(net.imponibile_ordinario), substituteTax=fmt(net.imposta_sostitutiva),
                          substituteBases=fmt(net.imponibile_turni_agevolato + net.imponibile_rinnovi_agevolato),
                          detraction=fmt(net.detrazione_lavoro), irpefGross=fmt(net.irpef_lorda),
                          irpefNet=fmt(net.irpef_netta), carry=fmt(carry), usedAllowance=fmt(net.imponibile_turni_agevolato),
                          cumulativeAllowance=fmt(allowance),
                          premiumRates=premium_preview)
            result['details'].update({
                'Giorni detrazione': str(deduction_days), 'Detrazione annua ricorrente': fmt(s['annualDeduction']),
                'Contributi IVS': fmt(net.contributi_ivs), 'Contributi FSBS': fmt(net.contributi_fsbs),
                'Imponibile previdenziale arrotondato': fmt(net.imponibile_previdenziale),
                'Imponibile rinnovi sostitutivo': fmt(net.imponibile_rinnovi_agevolato),
                'Base percentuali regole': fmt(base), 'Regole nette dopo imposte': net_rules,
                'Variazione netta personalizzata': fmt(custom_net), 'Arrotondamento precedente': fmt(previous_carry),
                'Arrotondamento corrente': fmt(carry), 'Malattia': illness_details or 'Nessun evento',
                'Ore figurative C': 'Non monetarie; escluse dal lordo',
                'Ore pagate regole con filtro': 'Ore effettive del calendario, incluse le ore programmate da Parametri; eventi mensili non attribuiti ai singoli giorni.'})
            if gross_rules or net_rules:
                result['warnings'].append('Regole personalizzate: nessuna validazione legale; percentuali sul lordo prima delle regole.')
            if not certain:
                result['warnings'].append('Progressivi, plafond e arrotondamento provvisori: un mese precedente è incompleto.')
            useful = s['usefulHours']
            result['accruals'] = {}
            if useful is None:
                accrual_certain = False
                result['warnings'].append('Ratei non confermati: specificare le ore utili del mese.')
                result['details']['Ratei'] = 'Ore utili non documentate; nessuna maturazione presunta.'
            else:
                leave = maturazione_istituto(useful, s['annualLeaveHours'], s['monthlyDivisor'])
                rol = maturazione_istituto(useful, s['annualRolHours'], s['monthlyDivisor'])
                hours13 = maturazione_tredicesima(useful, coefficiente=s['thirteenthCoefficient'])
                pay13 = s['thirteenthPayRate'] + (s['superminimo'] / s['monthlyDivisor'] if s['superminimoThirteenth'] else ZERO)
                liquidation = liquida_tredicesima(hours13, pay13)
                leave_balance = saldo_istituto(leave_balance, leave, gross_result.ore_ferie)
                rol_balance = saldo_istituto(rol_balance, rol, gross_result.ore_rol)
                result['accruals'].update(leave=fmt(leave), rol=fmt(rol), thirteenthHours=fmt(hours13),
                                          thirteenthGross=fmt(liquidation.lordo_maturato))
                result['details']['Tredicesima'] = {'Paga utile': fmt(pay13), 'Ore liquidate': fmt(s['thirteenthPaidHours']),
                    'Anticipi lordi del mese': fmt(s['thirteenthAdvances']),
                    'Trattamento': 'Maturazione e movimenti separati; non aggiunti al lordo/netto ordinario.'}
                if accrual_certain:
                    result['accruals'].update(leaveBalance=fmt(leave_balance), rolBalance=fmt(rol_balance))
                else:
                    result['warnings'].append('Saldi ferie/ROL non confermati: mancano ore utili precedenti.')
        except (ValueError, TypeError, KeyError, AttributeError, InvalidOperation) as exc:
            allowance, carry, leave_balance, rol_balance = previous_state
            result.clear()
            result.update(month=key, status='incomplete' if isinstance(exc, Incomplete) else 'error',
                          error=str(exc), warnings=['I progressivi successivi saranno provvisori.'], lines=[],
                          details={'Dati mancanti o non validi': str(exc)})
            certain = accrual_certain = False
    for month, result in enumerate(results, 1):
        if not fourteenth_enabled:
            break
        override = overrides.get(f'{month:02d}', {})
        if not isinstance(override, dict):
            continue
        value = override.get('fourteenthGross')
        if value is None:
            continue
        try:
            s = settings(annual, override.get('settings', {}))
            gross14 = centesimi(number(value, 'Lordo quattordicesima'))
            net14 = calcola_netto_tredicesima(gross14, fiscal_profile(s))
            result['fourteenth'] = dict(status='ok', gross=fmt(gross14),
                net=fmt(net14.netto_contabile), contributions=fmt(net14.contributi),
                taxes=fmt(net14.irpef_netta + net14.imposta_sostitutiva),
                taxable=fmt(net14.imponibile_ordinario))
        except (ValueError, TypeError, KeyError, AttributeError, InvalidOperation) as exc:
            result['fourteenth'] = dict(status='error', reason=str(exc), error=str(exc))
    scenario = annual_thirteenth(annual, overrides, grouped, payment_month)
    allocate_payments(results, scenario, payment_month)
    fiscal_progress(results, annual, overrides, initial, scenario, payment_month)
    return {'year': year, 'warnings': warnings, 'months': results,
            'thirteenth': scenario, 'thirteenthPaymentMonth': payment_month,
            'totals': payment_totals(results)}


def calculate_year(payload):
    """Calculate chronological months without mutating input or global engine state."""
    with localcontext(Context(prec=28)):
        return _calculate_year(payload)


def _json_payload(json_text):
    def invalid_constant(value):
        raise ValueError(f'Costante JSON non valida: {value}')
    return json.loads(json_text, parse_float=Decimal, parse_constant=invalid_constant)


def calculate_json(json_text):
    """Worker entry point; reject nonstandard NaN/Infinity JSON values."""
    return json.dumps(calculate_year(_json_payload(json_text)), ensure_ascii=False,
                      allow_nan=False, separators=(',', ':'))


def premium_rates_json(json_text):
    """Pure worker preview using the payroll settings and tariff resolver."""
    with localcontext(Context(prec=28)):
        _, preview = effective_premiums(settings(_json_payload(json_text), {}))
        return json.dumps(preview, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
