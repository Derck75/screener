#!/usr/bin/env python3
"""
INCREMENT 4 v2 — Postes BRUTS US via SEC frames -> table `comptes2`.

DEUX REGLES QUI CHANGENT TOUT PAR RAPPORT A v1
----------------------------------------------
1. AUCUN AGREGAT. v1 calculait le BFR, la dette et le FCF puis jetait les
   composants. Or le noyau a besoin des creances, stocks et fournisseurs
   SEPARES pour choisir entre ses quatre denominateurs, et des produits
   constates d'avance pour reperer un financement par le cycle d'exploitation.
   En agregeant trop tot, on lui retire ce qui lui permet de bien travailler.
   Les noms de colonnes sont ceux qu'attend `derives()`, au caractere pres.

2. ECRITURE DIFFERENTIELLE. Les comptes annuels bougent quatre fois par an.
   Reecrire 23 000 lignes chaque run epuise le quota D1 sans rien apporter.

MEMOIRE : les frames sont traitees poste par poste et filtrees immediatement
sur l'univers connu. Rien ne reste en memoire au-dela des CIK cibles.
"""

import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from commun import (d1, journal, sonde, budget, verifier_schema,  # noqa: E402
                    ecrire_differentiel, migrer, RUN_TS)

SEC_UA = os.environ.get("SEC_UA", "screener-perso contact@example.com")
FRAMES = "https://data.sec.gov/api/xbrl/frames/us-gaap/{c}/{u}/{p}.json"
# FENETRE LONGUE — 2014-2025. Six exercices ne suffisaient pas : 2020-2025
# contient le choc Covid, la relance de 2021 et le pic inflationniste de 2022,
# soit trois anomalies sur six. Une mediane calculee la-dessus n'est pas un
# pouvoir beneficiaire normalise, et l'EPV capitalisait des sommets de cycle —
# Builders FirstSource ressortait a 219 % du cours. Douze exercices traversent
# le creux petrolier de 2015-2016 et un cycle complet.
# Second effet : le filtre dur du cadre exige dix exercices pour un verdict
# ferme. A six, toute societe etait en fenetre courte.
# FENETRE GLISSANTE (audit M8) : les douze derniers exercices clos, calcules
# a l'execution. Ecrite en dur (2014-2025), elle n'aurait jamais lu 2026.
DERNIER_EXERCICE = time.gmtime().tm_year - 1
EXERCICES = [int(a) for a in (os.environ.get("EXERCICES") or ",".join(
    str(a) for a in range(DERNIER_EXERCICE - 11, DERNIER_EXERCICE + 1))).split(",")]

# Postes de FLUX (periode annuelle). Plusieurs tags par poste : la taxonomie
# en offre plusieurs pour la meme notion, l'ordre est un ordre de preference.
DUREE = {
    # Le chiffre d'affaires se choisit entre quatre postes : voir `revenue_us`.
    "_caContrats": ["RevenueFromContractWithCustomerExcludingAssessedTax"],
    "_caTotal": ["Revenues"],
    "_caTTC": ["RevenueFromContractWithCustomerIncludingAssessedTax"],
    "_caAncien": ["SalesRevenueNet"],
    "_charges": ["CostsAndExpenses"],
    "_interets": ["InterestExpense", "InterestExpenseDebt", "InterestExpenseNonoperating"],
    "ebit": ["OperatingIncomeLoss"],
    "netIncome": ["NetIncomeLoss"],
    "grossProfit": ["GrossProfit"],
    "cfo": ["NetCashProvidedByUsedInOperatingActivities",
            "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
    "capex": ["PaymentsToAcquirePropertyPlantAndEquipment",
              "PaymentsToAcquireProductiveAssets"],
    # Troisieme tag, en dernier recours : Visa ne depose ses amortissements que
    # sous DepreciationAndAmortization (2007-2025). Libelle SEC « nonproduction »
    # : chez un industriel il peut exclure ce qui est loge dans le cout des ventes.
    "da": ["DepreciationDepletionAndAmortization",
           "DepreciationAmortizationAndAccretionNet",
           "DepreciationAndAmortization"],
    "sbc": ["ShareBasedCompensation"],
    "amortAcq": ["AmortizationOfIntangibleAssets"],
    "tax": ["IncomeTaxExpenseBenefit"],
    "pretax": ["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
               "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"],
    "shares": ["WeightedAverageNumberOfDilutedSharesOutstanding"],
}

# Postes de BILAN (instantane de cloture).
INSTANT = {
    "assets": ["Assets"],
    "ppe": ["PropertyPlantAndEquipmentNet"],
    # intangTot et intangExGW sont DEUX POSTES DISTINCTS, pas deux tags du
    # meme : le noyau les compare pour detecter une etiquette dementie.
    "intangTot": ["IntangibleAssetsNetIncludingGoodwill"],
    "intangExGW": ["IntangibleAssetsNetExcludingGoodwill", "FiniteLivedIntangibleAssetsNet"],
    "goodwill": ["Goodwill"],
    "receivables": ["AccountsReceivableNetCurrent"],
    "inventory": ["InventoryNet"],
    "payables": ["AccountsPayableCurrent"],
    "currentLiab": ["LiabilitiesCurrent"],
    "cash": ["CashAndCashEquivalentsAtCarryingValue",
             "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
    "equity": ["StockholdersEquity"],
    "deferredRev": ["ContractWithCustomerLiabilityCurrent", "DeferredRevenueCurrent"],
    "deferredRevNC": ["ContractWithCustomerLiabilityNoncurrent", "DeferredRevenueNoncurrent"],
    # DETTE PAR FAMILLES (audit C4). Deux tags seulement etaient lus :
    # PACCAR, D.R. Horton, Lennar, Deere ressortaient sans dette, donc avec un
    # capital investi errone, et sortaient du crible sous un faux motif. Chaque
    # famille est un poste distinct (un seul tag retenu par famille, dans
    # l'ordre), et la composition se fait plus bas, par candidats.
    "_ltdNC": ["LongTermDebtNoncurrent"],          # emprunts longs, part non courante
    "_ltdTot": ["LongTermDebt"],                   # emprunts longs, part courante COMPRISE
    "_debtCur": ["DebtCurrent"],                   # total de la dette courante
    "_ltdCur": ["LongTermDebtCurrent"],            # part courante des emprunts longs
    "_stb": ["ShortTermBorrowings", "CommercialPaper"],   # emprunts courts
    "_notes": ["NotesPayable"],                    # billets a payer (promoteurs, captives)
    "_total": ["DebtLongtermAndShorttermCombinedAmount"],
    "_ltdLoy": ["LongTermDebtAndCapitalLeaseObligations"],           # loyers financiers compris
    "_ltdCurLoy": ["LongTermDebtAndCapitalLeaseObligationsCurrent"],
    "_finTot": ["FinanceLeaseLiability"],
    "_finCT": ["FinanceLeaseLiabilityCurrent"],
    "_finLT": ["FinanceLeaseLiabilityNoncurrent"],
    # Dette publiee par nature, quand aucun total n'existe.
    "_senior": ["SeniorNotes", "SeniorLongTermNotes"],
    "_garantie": ["SecuredDebt"],
    "_nonGarantie": ["UnsecuredDebt", "UnsecuredLongTermDebt"],
    "_convert": ["ConvertibleNotesPayableNoncurrent", "ConvertibleLongTermNotesPayable"],
    "_billetsLT": ["LongTermNotesAndLoans", "LongTermNotesPayable"],  # Oracle : part longue seule
    "_billetsTot": ["NotesAndLoansPayable"],
    "_totalLoy": ["DebtAndCapitalLeaseObligations"],                  # Air Products : total, loyers financiers compris
    # Loyers IFRS 16 / ASC 842 INCLUS, comme cote analyse.
    "_leaseLT": ["OperatingLeaseLiabilityNoncurrent"],
    "_leaseCT": ["OperatingLeaseLiabilityCurrent"],
    "_leaseTot": ["OperatingLeaseLiability"],
}


# Version du LECTEUR. Une regle de lecture changee modifie des milliers de lignes
# sans qu'aucune societe n'ait retraite ses comptes : rien n'est archive dans
# `comptes_avant` tant qu'un jour entier n'a pas ete lu avec cette version.
LECTEUR = "lecteur 2"


def dette_us(d):
    """Compose `debt` depuis les familles, par CANDIDATS : chaque candidat est
    une decomposition complete et sans recouvrement ; le PLUS GRAND l'emporte.
    Meme doctrine que la composition ESEF et SEC du serveur : une famille
    manquante fait sous-estimer, jamais surestimer.
      A  part non courante + dette courante (totale, ou recomposee)
      B  emprunts longs TOTAUX + emprunts courts (sans la part courante,
         deja comprise dans le total)
      C  billets a payer, ou total tous emprunts confondus
      L  emprunts et loyers financiers deposes ensemble
      D  dette publiee par nature (obligations, garantie, non garantie) :
         seulement si aucun poste long ni total n'existe (foncieres, Teva)
      P  part courante SEULE : dernier recours
    Loyers d'exploitation ajoutes a chaque fois, loyers financiers une fois.

    26/12/2026 — A valait des que la part courante existait : Broadcom sortait
    a 5,7 Md$ au lieu de 68,8, CVS 2,1 au lieu de 66, et l'autre poste long
    (`LongTermDebtAndCapitalLeaseObligations`) n'etait pas lu. 353 societes
    sur 2 644 (actif > 1 Md$) avaient un ecart de plus de 2 % de l'actif."""
    g = d.get

    def som(*x):
        x = [v for v in x if v is not None]
        return sum(x) if x else None

    def maxi(*x):
        x = [v for v in x if v is not None]
        return max(x) if x else None

    court = maxi(g("_debtCur"), som(g("_ltdCur"), g("_stb")), som(g("_ltdCurLoy"), g("_stb")))
    fin_loy = maxi(g("_finTot"), som(g("_finCT"), g("_finLT"))) or 0
    cands = []
    if g("_ltdNC") is not None:
        # Seule part courante connue : elle contient deja les loyers financiers courants.
        sans = maxi(g("_debtCur"), som(g("_ltdCur"), g("_stb")))
        if sans is None and g("_ltdCurLoy") is not None:
            cands.append((g("_ltdNC") + court + max(0, fin_loy - (g("_finCT") or 0)), "A"))
        else:
            cands.append((g("_ltdNC") + (sans or 0) + fin_loy, "A"))
    if g("_ltdTot") is not None:
        cands.append((g("_ltdTot") + (g("_stb") or 0) + fin_loy, "B"))
    for k in ("_notes", "_total"):
        if g(k) is not None:
            cands.append((g(k) + fin_loy, "C"))
    if g("_ltdLoy") is not None:
        cands.append((g("_ltdLoy") + (court or 0), "L"))
    if g("_totalLoy") is not None:
        cands.append((g("_totalLoy"), "L"))
    # Un billet a payer inferieur a la seule part courante n'est pas un total.
    if not any(c != "C" for _, c in cands):
        nature = maxi(som(g("_senior"), g("_garantie")), som(g("_garantie"), g("_nonGarantie")), g("_convert"), g("_billetsTot"),
                      None if g("_billetsLT") is None else g("_billetsLT") + (court or 0))
        if nature is not None:
            cands.append((nature + fin_loy, "D"))
        if court is not None:
            cands.append((court + fin_loy, "P"))
    fin, cand = max(cands) if cands else (fin_loy or None, None)
    loyers = maxi(som(g("_leaseLT"), g("_leaseCT")), g("_leaseTot"))
    if fin is None and loyers is None:
        return None, None
    return (fin or 0) + (loyers or 0), cand


def dette_incomplete(d, dette, cand):
    """Vrai quand les interets payes dementent la dette lue : plus de 12 % l'an
    sur une dette dont aucun total n'est publie. Une emprunteuse dont la dette
    longue est sous un tag propre (AES, NVR, Deere) passait pour peu endettee."""
    i = d.get("_interets")
    return cand in ("P", "D", None) and i is not None and i > 5e6 and i > 0.12 * (dette or 0)


FLUX_JUGES = ("netIncome", "ebit", "pretax", "cfo", "grossProfit", "capex", "da", "sbc", "tax", "amortAcq")


def ecarter_hors_echelle(d):
    """Retire un flux plus de vingt fois superieur A LA FOIS a l'actif et au
    chiffre d'affaires : erreur d'unite du deposant (Medline 2025 : resultat
    net de 1 157 Md$ pour 28 Md$ de ventes). Retire, jamais corrige."""
    ref = [d[k] for k in ("assets", "revenue") if d.get(k) and d[k] > 0]
    if len(ref) < 2:
        return []
    faux = [k for k in FLUX_JUGES if d.get(k) is not None and abs(d[k]) > 20 * max(ref)]
    for k in faux:
        d[k] = None
    return faux


# Republic Services depose sous `Revenues` son montant brut, facturations
# internes comprises : jamais retenu (verifie au rapport annuel).
CA_BRUT = {1060391}


def revenue_us(d, cik=None):
    """Chiffre d'affaires TOTAL. Le premier tag ne couvre que les contrats avec
    les clients (ASC 606) : ni interets, ni loyers, ni negoce hors norme.
    Bunge sortait a 15,6 Md$ au lieu de 53,1, American Tower a 0,8 au lieu de
    10,1. Le total remplace le partiel au-dela de 10 % d'ecart ; l'identite
    total - charges = resultat d'exploitation tranche avant ce seuil. Meme
    regle que le serveur (`chiffreAffairesTotal`, w404)."""
    a, b, ttc, ancien = (d.get(k) for k in ("_caContrats", "_caTotal", "_caTTC", "_caAncien"))
    if a is None:
        # Un `Revenues` minuscule face au chiffre TTC est une ligne annexe (Caleres, EnerSys).
        reste = [x for x in (ttc, ancien) if x is not None]
        if b is not None and not (reste and 0 <= b < 0.5 * max(reste)):
            return b
        return ttc if ttc is not None else ancien if ancien is not None else b
    if b is None or b <= a or cik in CA_BRUT:
        return a
    ch, oi = d.get("_charges"), d.get("ebit")
    if ch is not None and oi is not None:
        if abs(b - ch - oi) <= 0.004 * abs(b):
            return b
        if abs(a - ch - oi) <= 0.004 * abs(a):
            return a
    return b if b > 1.1 * a else a


COLONNES = ["revenue", "netIncome", "ebit", "grossProfit", "cfo", "capex", "da",
            "ebitda", "sbc", "tax", "pretax", "amortAcq", "assets", "ppe",
            "intangTot", "intangExGW", "goodwill", "receivables", "inventory",
            "payables", "currentLiab", "debt", "cash", "equity", "shares",
            "deferredRev", "deferredRevNC", "flottant"]

TICKER_OK = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,14}$")
CANARI = "AAPL"


def frame(concept, unite, periode, s):
    url = FRAMES.format(c=concept, u=unite, p=periode)
    req = urllib.request.Request(url, headers={"User-Agent": SEC_UA,
                                               "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=90) as rep:
            j = json.loads(rep.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        # 404 = ce tag n'existe pas pour cette periode. Fait sur la taxonomie,
        # pas panne : on passe au tag suivant sans le compter comme erreur.
        if e.code != 404:
            s.erreur(f"http_{e.code}", f"{concept}/{periode}")
        return None
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
        s.erreur("reseau_sec", f"{concept}/{periode} {type(e).__name__}")
        return None
    out = {}
    for d in j.get("data", []):
        if d.get("cik") is not None and d.get("val") is not None:
            out[int(d["cik"])] = (float(d["val"]), d.get("end"))
    return out


def periode_instant(clot, annee):
    """Frame instantanee qui porte le bilan de CLOTURE de l'exercice (audit M2).

    Le bilan etait lu au 31 decembre pour tout le monde (`CY{annee}Q4I`) :
    une societe qui clot en juin ou en septembre voyait ses flux d'un exercice
    rapportes au bilan d'un autre, six ou trois mois plus loin — le ROIC du
    screener divergeait de `dossier` pour Microsoft ou Visa. La cloture vient
    du flux annuel du meme exercice ; sans elle, le 31 decembre reste le repli.

    CORRIGE LE 12/10/2026 — FIN DE TRIMESTRE LA PLUS PROCHE, PAS LE TRIMESTRE
    DU MOIS. La SEC range un instant dans la frame dont la fin de trimestre
    calendaire est la PLUS PROCHE (verifie sur NVIDIA : bilan du 25/01/2026
    dans CY2025Q4I, pas CY2026Q1I). Prendre le trimestre du mois de cloture
    envoyait toute cloture de debut de trimestre (janvier, avril, juillet,
    octobre : NVIDIA, les distributeurs americains) lire la frame suivante,
    ou le controle de 20 jours rejetait tout : bilans vides depuis le 03/10,
    NVIDIA exclue en « incomplet », canari perdu, prix et valorisation du
    screener a l'arret."""
    if clot and len(clot) >= 10:
        try:
            d = datetime.date.fromisoformat(clot[:10])
            fins = [datetime.date(d.year - 1, 12, 31), datetime.date(d.year, 3, 31),
                    datetime.date(d.year, 6, 30), datetime.date(d.year, 9, 30),
                    datetime.date(d.year, 12, 31)]
            f = min(fins, key=lambda x: abs((x - d).days))
            return f"CY{f.year}Q{(f.month - 1) // 3 + 1}I"
        except ValueError:
            pass
    return f"CY{annee}Q4I"


def proche(fin, clot, jours=20):
    """Un instant retenu doit tomber sur la cloture (exercices de 52/53
    semaines compris). Sans cloture connue, aucune contrainte."""
    if not clot or not fin:
        return True
    try:
        ecart = datetime.date.fromisoformat(fin[:10]) - datetime.date.fromisoformat(clot[:10])
    except ValueError:
        return True
    return abs(ecart.days) <= jours


def collecter_annee(annee, par_cik, donnees, clotures, s, lire=None, pause=0.25):
    """Flux d'abord (ils donnent la cloture), bilan ensuite, cale sur elle."""
    lire = lire or frame

    def verser(poste, f, ciks=None, controle=False):
        for cik, (val, fin) in f.items():
            if cik not in par_cik or (ciks is not None and cik not in ciks):
                continue         # filtre immediat : la memoire ne garde que l'univers
            if controle and not proche(fin, clotures.get(cik, {}).get(annee)):
                s.compte("bilan_hors_cloture")
                continue
            d = donnees.setdefault(cik, {}).setdefault(annee, {})
            if poste not in d:
                d[poste] = val
                if fin and not controle:
                    clotures.setdefault(cik, {}).setdefault(annee, fin)

    for poste, tags in DUREE.items():
        unite = "shares" if poste == "shares" else "USD"
        for tag in tags:
            s.compte("appels_sec")
            f = lire(tag, unite, f"CY{annee}", s)
            time.sleep(pause)
            if f:
                verser(poste, f)

    cibles = {}
    for cik in par_cik:
        cibles.setdefault(periode_instant(clotures.get(cik, {}).get(annee), annee), set()).add(cik)
    decembre = f"CY{annee}Q4I"
    s.compte("bilans_hors_decembre", sum(len(v) for k, v in cibles.items() if k != decembre))
    for poste, tags in INSTANT.items():
        for tag in tags:
            for periode in sorted(cibles, key=lambda p: (p != decembre, p)):
                s.compte("appels_sec")
                f = lire(tag, "USD", periode, s)
                time.sleep(pause)
                if f:
                    verser(poste, f, cibles[periode], controle=True)


def num(v):
    if v is None:
        return "NULL"
    try:
        f = float(v)
    except (TypeError, ValueError):
        return "NULL"
    return "NULL" if (f != f or f in (float("inf"), float("-inf"))) else repr(round(f, 4))


def main():
    s = sonde("incr4_comptes_" + "_".join(str(e) for e in EXERCICES))
    print(f"incr4_comptes v3 — Run {RUN_TS} — exercices {EXERCICES[0]}-{EXERCICES[-1]}")

    s.phase("controles")
    verifier_schema("comptes2", ["revenue", "intangTot", "intangExGW",
                                 "currentLiab", "deferredRev", "sbc"])

    s.phase("univers")
    par_cik = {}
    for l in d1("SELECT ticker, cik, vaneck FROM societe "
                "WHERE cik IS NOT NULL")[0]["results"]:
        c, t = int(l["cik"]), l["ticker"]
        p = par_cik.get(c)
        # Un CIK peut porter plusieurs tickers (GOOG/GOOGL) : priorite a celui
        # que suit un indice moat, puis au plus court. Dupliquer les comptes
        # serait du volume sans information.
        if p is None or (l.get("vaneck") and not p[1]) or \
           (bool(l.get("vaneck")) == bool(p[1]) and len(t) < len(p[0])):
            par_cik[c] = (t, l.get("vaneck"))
    print(f"  {len(par_cik)} CIK dans l'univers")

    s.phase("frames")
    donnees, clotures = {}, {}
    for annee in EXERCICES:
        collecter_annee(annee, par_cik, donnees, clotures, s)
        print(f"  {annee} traite")

    s.phase("composition")
    rangs, douteuses = {}, set()
    for cik, annees in donnees.items():
        ticker = par_cik[cik][0]
        if not TICKER_OK.match(ticker):
            s.erreur("ticker_invalide", ticker)
            continue
        for annee, d in annees.items():
            d["revenue"] = revenue_us(d, cik)
            s.compte("flux_hors_echelle", len(ecarter_hors_echelle(d)))
            if d.get("revenue") is None and d.get("ebit") is None:
                continue   # entite sans exploitation : pas un manque de donnee
            debt, cand = dette_us(d)
            if cand:
                s.compte("dette_candidat_" + cand)
            if annee == DERNIER_EXERCICE and dette_incomplete(d, debt, cand):
                douteuses.add(ticker)
            ebit, da = d.get("ebit"), d.get("da")
            ligne = {c: d.get(c) for c in COLONNES}
            ligne["debt"] = debt
            ligne["ebitda"] = (ebit + da) if (ebit is not None and da is not None) else None
            ligne["capex"] = abs(d["capex"]) if d.get("capex") is not None else None
            ligne["flottant"] = None      # saisissable a la main uniquement
            rangs[f"{ticker}|{annee}"] = ligne
            if ticker == CANARI:
                s.compte("canari_exercices")

    print(f"  {len(rangs)} lignes societe-exercice composees")

    s.phase("canari")
    # CANARI A DENSITE VARIABLE. Un plancher fixe par exercice ferait echouer
    # les annees anciennes a tort : moins de societes deposaient en 2014, et
    # beaucoup de celles d'aujourd'hui n'etaient pas cotees. Le plancher suit
    # donc l'anciennete, et le temoin reste la vraie garde.
    def plancher(annee):
        recul = DERNIER_EXERCICE - annee
        return 2500 if recul <= 3 else (2000 if recul <= 7 else 1200)
    mini = sum(plancher(a) for a in EXERCICES)
    if s.compteurs.get("canari_exercices", 0) < 1 or len(rangs) < mini:
        msg = (f"canari rouge : {CANARI} {s.compteurs.get('canari_exercices', 0)} "
               f"exercices, {len(rangs)} lignes (plancher {mini})")
        print("PANNE : " + msg)
        journal("PANNE", "incr4_comptes", 0, "ROUGE", msg, s.resume())
        sys.exit(1)

    # DETTE DEMENTIE PAR LES INTERETS : marquee, jamais corrigee. La valorisation
    # refuse alors de conclure. Seul le job du dernier exercice clos en juge.
    if DERNIER_EXERCICE in EXERCICES:
        migrer("societe", {"dette_douteuse": "INTEGER"})
        avant = {l["ticker"] for l in d1("SELECT ticker FROM societe WHERE dette_douteuse = 1")[0]["results"]}
        # Pas encore de depot pour cet exercice : le doute precedent reste.
        leves = {t for t in avant - douteuses if f"{t}|{DERNIER_EXERCICE}" in rangs}
        for valeur, lot in ((1, sorted(douteuses - avant)), ("NULL", sorted(leves))):
            for i in range(0, len(lot), 90):
                t = lot[i:i + 90]
                d1(f"UPDATE societe SET dette_douteuse = {valeur} WHERE ticker IN ({', '.join('?' * len(t))})", t, lignes=len(t), table="societe")
        s.compte("dette_douteuse", len(douteuses))

    s.phase("differentiel")
    meme_lecteur = d1("SELECT COUNT(*) AS n FROM runs WHERE etape = 'incr4_comptes' AND statut = 'OK' "
                      "AND debut < date('now') AND message LIKE ?", [f"%{LECTEUR}%"])[0]["results"][0]["n"] > 0
    a_ecrire = ecrire_differentiel("comptes2", "ticker || '|' || exercice",
                                   rangs, COLONNES, s,
                                   par=("ticker", lambda k: k.rsplit("|", 1)[0]), archiver=meme_lecteur)
    if not a_ecrire:
        print("  rien a ecrire — comptes deja a jour")
        journal("OK", "incr4_comptes", 0, "VERT", f"aucun changement, {LECTEUR}", s.resume())
        s.afficher()
        return

    s.phase("ecriture")
    budget(len(a_ecrire), "comptes2")
    cols = "ticker, exercice, " + ", ".join(COLONNES) + ", source, clot"
    valeurs, ecrites = [], 0
    for cle, ligne in a_ecrire.items():
        ticker, annee = cle.split("|")
        cik = next((c for c, v in par_cik.items() if v[0] == ticker), None)
        clot = (clotures.get(cik, {}) or {}).get(int(annee))
        cl = "'" + clot[:10] + "'" if clot and len(clot) >= 10 else "NULL"
        cellules = ", ".join(num(ligne[c]) for c in COLONNES)
        valeurs.append(f"('{ticker}', {annee}, {cellules}, 'frames', {cl})")
    for i in range(0, len(valeurs), 200):
        lot = valeurs[i:i + 200]
        d1(f"INSERT OR REPLACE INTO comptes2 ({cols}) VALUES " + ", ".join(lot),
           lignes=len(lot), table="comptes2")
        ecrites += len(lot)
        if ecrites % 2000 == 0 or ecrites == len(valeurs):
            print(f"  ecrit {ecrites}/{len(valeurs)}")

    # RAPPORT DE COUVERTURE — deux lectures integrales de comptes2. En matrice
    # (EXERCICES pose, douze jobs), il etait refait par CHAQUE job : 24 balayages
    # de la table, 2 M de lignes lues le 12/10 sur un plafond D1 gratuit de
    # 5 M/jour. Le job `etat` du workflow le fait une fois, apres la matrice.
    tot = None
    if not os.environ.get("EXERCICES"):
        s.phase("rapport")
        tot = d1("SELECT COUNT(*) AS n FROM comptes2")[0]["results"][0]["n"]
        print(f"\n--- RAPPORT ---\nlignes en base : {tot}")
        couv = d1("SELECT COUNT(*) AS tot, " + ", ".join(
            f"SUM(CASE WHEN {c} IS NOT NULL THEN 1 ELSE 0 END) AS {c}"
            for c in COLONNES if c != "flottant") + " FROM comptes2")[0]["results"][0]
        t = max(1, couv["tot"])
        for c in COLONNES:
            if c != "flottant":
                print(f"  {c:14} {round(100 * (couv[c] or 0) / t, 1):5} %")

    r = s.afficher()
    journal("OK", "incr4_comptes", ecrites, "VERT",
            f"{ecrites} lignes ecrites, {LECTEUR}" + (f", {tot} en base" if tot is not None else ""), r)
    print("OK")


if __name__ == "__main__":
    main()
