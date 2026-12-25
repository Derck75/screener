#!/usr/bin/env python3
"""
INCREMENT 8 — Comptes des societes NON americaines -> `comptes2`.

Pas de `frames` hors des Etats-Unis : il faut trois pages par societe (compte
de resultat, bilan, flux). Structure confirmee par `esef(action:"sonder")` :
tableau HTML, aucun JSON embarque, rendu SvelteKit servi cote serveur.

ROTATION OBLIGATOIRE. 1 900 societes x 3 pages = 5 700 requetes : un run
unique serait coupe et saturerait la source. Le parametre `tranche` traite un
sous-ensemble, et les tranches se completent sans s'ecraser.

MEME FORMAT QUE LES DEPOSANTS SEC. Les postes portent les noms qu'attend
`derives()` : le noyau ne doit pas savoir d'ou vient la donnee. C'est ce qui
fait qu'ajouter un pays est un travail de collecte, jamais de calcul.

D'ABORD --sonder SUR UNE SOCIETE, ensuite l'ingestion. Coder une extraction
sur une structure supposee est ce qui a coute six versions au chantier ESEF.
"""

import argparse
import html as _html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from commun import (d1, journal, sonde, budget, ecrire_differentiel,  # noqa: E402
                    migrer, RUN_TS)
from places import SA_CODE, suffixe, symbole_sa  # noqa: E402

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

# suffixe Yahoo -> code de place StockAnalysis : table UNIQUE dans places.py.
# La copie locale se trompait sur sept places (Milan, Lisbonne, Dublin,
# Varsovie, Seoul, Taipei, Toronto) : 404 sur chaque page, puis societe
# marquee « sans page » pour toujours.
PLACE = SA_CODE

# Le compte de resultat rendait zero poste sur MC.PA comme sur ASML.AS, alors
# que bilan et flux fonctionnaient. Plusieurs chemins sont donc essayes et le
# premier qui rend des lignes est retenu — on mesure au lieu de supposer.
# Le compte de resultat se lit sur /income-statement/, PAS sur la racine :
# l'essai des trois chemins a montre 8 postes contre 4. Les quatre de plus
# — tax, pretax, ebitda, shares — portent le taux d'impot de l'EPV et le
# controle d'unite du nombre d'actions.
# CANARI (28/10/2026). Sans lui, une refonte du site de StockAnalysis passait
# pour « sans_revenue » sur chaque societe : passage OK, zero ligne, et toutes
# les cibles ecartees trente jours — les comptes restaient en base, mais plus
# aucun nouvel exercice n'entrait, sans un mot. LVMH publie son CA depuis
# toujours : s'il ne se lit plus, c'est l'extraction ou la source, jamais LVMH.
CANARI = "MC.PA"
CANARI_EXERCICES_MIN = 3
# Garde de masse : au moins 20 cibles, aucune lue, 80 % « servies sans CA »
# — meme diagnostic que le canari, sur l'echantillon du passage.
MASSE_MIN, MASSE_PART = 20, 0.8

PAGES = {"income-statement/": "resultat", "balance-sheet/": "bilan",
         "cash-flow-statement/": "flux"}

PORTEE = {
    "resultat": {"revenue", "grossProfit", "ebit", "netIncome", "tax",
                 "pretax", "ebitda", "shares"},
    "bilan": {"assets", "ppe", "intangTot", "intangExGW", "goodwill",
              "receivables", "inventory", "payables", "currentLiab", "debt",
              "cash", "equity", "deferredRev", "deferredRevNC"},
    "flux": {"cfo", "capex", "da", "sbc", "amortAcq"},
}
CHEMINS_RESULTAT = ["", "income-statement/", "income/"]

# Libelle servi -> poste du noyau. Le libelle est normalise (minuscules, sans
# ponctuation) avant comparaison : StockAnalysis varie sur les majuscules.
POSTES = {
    "revenue": "revenue", "total revenue": "revenue",
    "gross profit": "grossProfit",
    "operating income": "ebit", "operating income loss": "ebit",
    "net income": "netIncome",
    "income tax": "tax", "income tax expense": "tax",
    "pretax income": "pretax", "ebitda": "ebitda",
    "depreciation amortization": "da", "depreciation and amortization": "da",
    "share based compensation": "sbc", "stock based compensation": "sbc",
    "shares outstanding diluted": "shares", "diluted shares outstanding": "shares",
    "operating cash flow": "cfo", "cash from operating activities": "cfo",
    "capital expenditures": "capex",
    "total assets": "assets",
    "property plant equipment": "ppe", "property plant and equipment": "ppe",
    "goodwill": "goodwill",
    "goodwill and intangibles": "intangTot",
    "other intangible assets": "intangExGW",
    "receivables": "receivables", "accounts receivable": "receivables",
    "inventory": "inventory",
    "accounts payable": "payables",
    "total current liabilities": "currentLiab",
    "total debt": "debt",
    "cash equivalents": "cash", "cash and equivalents": "cash",
    "shareholders equity": "equity", "total equity": "equity",
    "deferred revenue": "deferredRev", "unearned revenue": "deferredRev",
    # « Cash & Equivalents » et « Property, Plant & Equipment » : l'esperluette
    # decodee laisse un « & » que la normalisation transforme en espace, d'ou
    # ces formes avec et sans.
    "cash equivalents": "cash", "cash short term investments": "cash",
    "cash and equivalents": "cash", "cash amp equivalents": "cash",
    "property plant equipment": "ppe", "property plant amp equipment": "ppe",
    "property plant and equipment": "ppe",
    "total current liabilities": "currentLiab",
    "shareholders equity": "equity", "total equity": "equity",
    "ebit": "ebit", "operating profit": "ebit",
    "income before tax": "pretax", "pretax income": "pretax",
    "income tax expense": "tax",
    "shares outstanding basic": "shares",
}

# Du plus long au plus court : « total current liabilities » doit gagner sur
# un prefixe plus court qui le contiendrait.
_POSTES_TRIES = sorted(POSTES, key=len, reverse=True)

# PRIORITE DES LIBELLES (audit, mineur) — plusieurs lignes d'une meme page
# peuvent viser le meme poste : « Operating Income » et « EBIT », « Cash &
# Equivalents » et « Cash & Short-Term Investments », « Shareholders' Equity »
# et « Total Equity ». La derniere ligne lue l'emportait, donc l'EBIT (non
# operationnel compris), la tresorerie elargie aux placements et les capitaux
# propres minoritaires compris — trois definitions differentes de celles des
# deposants SEC. Le rang est desormais l'ordre de `POSTES` : le premier
# libelle cite pour un poste gagne, quel que soit l'ordre des lignes.
RANG = {cle: i for i, cle in enumerate(POSTES)}

COLONNES = ["revenue", "netIncome", "ebit", "grossProfit", "cfo", "capex", "da",
            "ebitda", "sbc", "tax", "pretax", "amortAcq", "assets", "ppe",
            "intangTot", "intangExGW", "goodwill", "receivables", "inventory",
            "payables", "currentLiab", "debt", "cash", "equity", "shares",
            "deferredRev", "deferredRevNC", "flottant"]


PAUSE = float(os.environ.get("PAUSE_SA", "1.0"))
PAUSE_MAX = 4.0   # plafond de la pause adaptative entre deux pages (voir lire_code)


def lire(url, s=None):
    """Rend le HTML, ou None. Voir `lire_code` pour le statut."""
    return lire_code(url, s)[0]


def lire_code(url, s=None):
    """Rend (html, statut) — statut 200, 404, un autre code HTTP, ou
    « reseau ». C'est le STATUT qui decide du marquage « sans page » : seul un
    404 dit que la source ne publie rien ; un 429, un 5xx ou une coupure ne
    disent rien de la societe."""
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    # REPRISE SUR 429. Trois pages par societe a 0,35 s frappaient la source a
    # plus de deux requetes par seconde : 270 refus sur une tranche de 150, et
    # seules 35 societes lues. Une attente croissante rattrape ces refus au
    # lieu de perdre la societe.
    # 08/12/2026 — CADENCE QUI S'ADAPTE. Les refus 429 n'arrivent que sur les gros lots (plus d'une centaine de
    # pages : 29/11, 30/11, 03/12, 04/12, 08/12), jamais sur la tranche courante d'une soixantaine — un plafond de
    # débit, pas un changement de protection (aucun 403 en quarante passages). Au premier refus, la pause entre
    # deux pages s'allonge pour le reste du passage (x 1,5, jusqu'à 4 s), et un Retry-After servi est respecté.
    global PAUSE
    for essai in range(3):
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read().decode("utf-8", "replace"), 200
        except urllib.error.HTTPError as e:
            if e.code == 429:
                if s:
                    s.compte("429_rattrape")
                if PAUSE < PAUSE_MAX:
                    PAUSE = min(PAUSE * 1.5, PAUSE_MAX)
                    print(f"  429 : pause entre pages portée à {PAUSE:.1f} s pour la suite du passage")
                    if s:
                        s.compte("pause_allongee")
                attente = 8 * (essai + 1)
                try:
                    ra = int(e.headers.get("Retry-After", "0") or 0)
                    if 0 < ra <= 120:
                        attente = max(attente, ra)
                except (TypeError, ValueError):
                    pass
                time.sleep(attente)
                continue
            if s and e.code != 404:
                s.erreur(f"http_{e.code}", url[-50:])
            return None, e.code
        except Exception as e:
            if s:
                s.erreur("reseau_sa", f"{type(e).__name__} {url[-40:]}")
            return None, "reseau"
    if s:
        s.erreur("http_429_abandon", url[-50:])
    return None, 429


def norm(t):
    """Normalise un libelle de ligne.

    ENTITES DECODEES D'ABORD : « Cash & Equivalents » arrivait en
    « cash amp equivalents » et ne correspondait a rien. C'est pourquoi `cash`
    et `ppe` manquaient alors que le reste du bilan etait lu."""
    t = _html.unescape(re.sub(r"<[^>]+>", " ", t))
    t = re.sub(r"[^\w\s]", " ", t.lower())
    return re.sub(r"\s+", " ", t).strip()


def reconnaitre(libelle):
    """Rend le poste du noyau, ou None.

    RECONNAISSANCE PAR PREFIXE, pas par egalite. StockAnalysis colle la
    variation au nom : « revenue revenue growth », « operating income
    operating income growth ». Une egalite stricte ne trouvait rien sur toute
    la page du compte de resultat — zero poste sur LVMH comme sur ASML.

    Le prefixe doit finir la chaine ou etre suivi d'un espace : « receivables »
    ne doit pas capturer « other receivables », qui est un autre poste.
    Les libelles sont essayes du plus long au plus court, pour que
    « total current liabilities » gagne sur « total current ».
    """
    return reconnaitre_cle(libelle)[0]


def reconnaitre_cle(libelle):
    """(poste, libelle de reference) ou (None, None)."""
    if libelle in POSTES:
        return POSTES[libelle], libelle
    for cle in _POSTES_TRIES:
        if libelle.startswith(cle) and (len(libelle) == len(cle)
                                        or libelle[len(cle)] == " "):
            return POSTES[cle], cle
    return None, None


def nombre(t):
    t = re.sub(r"<[^>]+>", "", t).strip().replace(",", "").replace("\u2212", "-")
    if not t or t in ("-", "—", "n/a", "upgrade"):
        return None
    neg = t.startswith("(") and t.endswith(")")
    t = t.strip("()")
    m = re.match(r"^-?[\d.]+$", t)
    if not m:
        return None
    v = float(t)
    return -v if neg else v


_ECHELLE = re.compile(r"Financials in (thousands|millions|billions)?\s*([A-Z]{3})\b")
FACTEUR = {"thousands": 1e3, "millions": 1e6, "billions": 1e9, None: 1.0}


def echelle(html):
    """Rend (facteur, devise des comptes) lus sur la page — « Financials in
    millions USD ». La DEVISE DES COMPTES n'est pas celle de la cotation :
    Equinor publie en dollars et cote en couronnes, Shell publie en dollars
    et cote en euros a Amsterdam. Rapporter un flux en dollars a une
    capitalisation en couronnes faussait tout ratio de prix d'un facteur dix.
    Absente de la page : (1e6, None), le comportement historique."""
    m = _ECHELLE.search(re.sub(r"<[^>]+>", " ", html or ""))
    if not m:
        return 1e6, None
    return FACTEUR.get(m.group(1), 1e6), m.group(2)


def extraire(html, page=None):
    """Rend {poste: {annee: valeur}}. Les montants sont a l'ECHELLE annoncee
    par la page (millions le plus souvent), nombre d'actions compris : remis
    en unites ici, sans quoi le noyau comparerait des grandeurs de deux
    ordres differents."""
    if not html:
        return {}
    facteur = echelle(html)[0]
    entetes = re.findall(r"<th[^>]*>(.*?)</th>", html, re.S)
    annees = []
    for h in entetes:
        m = re.search(r"(20\d\d)", re.sub(r"<[^>]+>", " ", h))
        annees.append(int(m.group(1)) if m else None)
    if not any(annees):
        return {}

    out, rangs = {}, {}
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
        cells = re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, re.S)
        if len(cells) < 2:
            continue
        poste, cle = reconnaitre_cle(norm(cells[0]))
        if not poste:
            continue
        # Un poste lu hors de sa page est un faux positif de la reconnaissance
        # par prefixe : « Total Liabilities and Equity » captait
        # « total liabilities » et rendait le total de l'actif.
        if page and poste not in PORTEE.get(page, set()):
            continue
        for i, c in enumerate(cells):
            if i >= len(annees) or annees[i] is None:
                continue
            v = nombre(c)
            if v is None:
                continue
            # StockAnalysis sert TOUS ses montants en millions, nombre
            # d'actions compris : un facteur unique, pas de cas particulier.
            # Le controle d'unite de l'etage prix — cours x actions compare a
            # la capitalisation publiee — reste le filet si une place devait
            # servir une autre echelle.
            # Le capex est servi NEGATIF (sortie de tresorerie). Le noyau
            # attend une valeur positive, comme pour les deposants SEC.
            if poste == "capex":
                v = abs(v)
            r = RANG.get(cle, len(RANG))
            if r > rangs.get((poste, annees[i]), len(RANG) + 1):
                continue          # un libelle prioritaire a deja servi ce poste
            rangs[(poste, annees[i])] = r
            out.setdefault(poste, {})[annees[i]] = v * facteur
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sonder", default="", help="un ticker : affiche ce qui est extrait, n'ecrit rien")
    ap.add_argument("--tranche", type=int, default=0,
                    help="numero de tranche ; 0 = mode file, avance tout seul")
    ap.add_argument("--taille", type=int, default=150, help="societes par tranche")
    ap.add_argument("--places", default="", help="suffixes Yahoo, ex .PA,.AS")
    a = ap.parse_args()

    s = sonde(f"incr8_comptes_intl_t{a.tranche}")
    print(f"incr8_comptes_intl v8 — Run {RUN_TS}")

    if a.sonder:
        code, sym = PLACE.get(suffixe(a.sonder)), symbole_sa(a.sonder)
        if not code:
            print(f"place inconnue pour {a.sonder}")
            sys.exit(1)
        total = {}
        print("  essai des chemins du compte de resultat :")
        for c in CHEMINS_RESULTAT:
            u = f"https://stockanalysis.com/quote/{code}/{sym}/financials/{c}"
            h = lire(u, s)
            d = extraire(h, "resultat") if h else {}
            print(f"    /{c or '(racine)'} : {len(h) if h else 0} car., {len(d)} postes")
            time.sleep(PAUSE)

        for chemin, nom in PAGES.items():
            url = f"https://stockanalysis.com/quote/{code}/{sym}/financials/{chemin}"
            html = lire(url, s)
            d = extraire(html, nom)
            print(f"\n  --- {nom} ---")
            print(f"  URL    : {url}")
            print(f"  servi  : {len(html) if html else 0} caracteres · echelle {echelle(html)}")
            print(f"  postes : {len(d)} — {', '.join(sorted(d)) or '(aucun)'}")
            if html:
                # Libelles de premiere colonne, reconnus ou non. C'est la seule
                # facon de savoir si la page est vide, si elle a change de forme,
                # ou si ce sont nos libelles qui ne correspondent plus.
                lus, inconnus = 0, []
                for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
                    c = re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, re.S)
                    if len(c) < 2:
                        continue
                    lib = norm(c[0])
                    if not lib:
                        continue
                    lus += 1
                    if reconnaitre(lib) is None and len(inconnus) < 18:
                        inconnus.append(lib)
                print(f"  lignes de tableau lues : {lus}")
                if inconnus:
                    print(f"  libelles NON reconnus  : {' | '.join(inconnus)}")
                if not lus:
                    ent = re.findall(r"<th[^>]*>(.*?)</th>", html, re.S)[:6]
                    print(f"  en-tetes trouves       : {[norm(x) for x in ent]}")
                    print(f"  extrait                : "
                          f"{re.sub(r'<[^>]+>', ' ', html[:300])[:180]}")
            for k, v in d.items():
                total.setdefault(k, {}).update(v)
            time.sleep(PAUSE)
        print(f"\n{len(total)} postes distincts")
        for k in sorted(total):
            ans = sorted(total[k])
            print(f"  {k:14} {len(ans)} ex. {ans[0] if ans else ''}-{ans[-1] if ans else ''}"
                  f"  dernier = {total[k][ans[-1]]:,.0f}" if ans else "")
        print("\nAucune ecriture. Verifier ces chiffres contre le rapport annuel")
        print("AVANT d'ingerer 1 900 societes sur la meme extraction.")
        return

    s.phase("cibles")
    # ROTATION DES COMPTES. Jusqu'ici la file triait par nombre d'exercices
    # puis par capitalisation : une fois toutes les societes servies, chaque
    # passage reprenait indefiniment les 80 plus grosses et les 1 600 autres
    # restaient figees — a la saison des rapports annuels, les candidates PEA
    # auraient garde leurs comptes de l'annee precedente. Chaque lecture est
    # desormais datee, et une societe redevient une cible trente jours plus
    # tard : de quoi capter un nouvel exercice dans le mois de sa publication.
    migrer("societe", {"devise_comptes": "TEXT"})
    if "comptes_maj" in migrer("societe", {"comptes_maj": "TEXT"}):
        # Premiere mise en service : les comptes deja presents sont dates de
        # facon ETALEE sur trente jours, pour que leurs relectures ne tombent
        # pas toutes le meme jour.
        d1("UPDATE societe SET comptes_maj = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', "
           "'-' || (abs(random()) % 30) || ' days') WHERE origine LIKE '%intl%' "
           "AND EXISTS (SELECT 1 FROM comptes2 c WHERE c.ticker = societe.ticker)")
        print("  comptes existants dates, relectures etalees sur 30 jours")
    # Noms portant une entite HTML non decodee (« VIEL &amp; Cie ») :
    # correction idempotente, qui ne touche plus rien une fois faite.
    d1("UPDATE societe SET nom = REPLACE(nom, '&amp;', '&') WHERE nom LIKE '%&amp;%'")

    # « SANS PAGE » DATE ET MOTIVE (audit C1). L'ancien marqueur `sans_sa`,
    # ecrit dans `origine`, etait DEFINITIF et posé sur tout echec : sept places
    # mal codees (Milan, Lisbonne, Dublin, Varsovie, Seoul, Taipei, Toronto)
    # l'ont pose sur des centaines de societes parfaitement servies. Il est
    # remplace par une date et un motif, et s'efface a la premiere lecture
    # reussie :
    #   « 404 »          les trois pages absentes — retente apres 30 jours ;
    #   « sans_revenue » pages servies mais aucun CA reconnu — 30 jours ;
    #   « incident »     429, 5xx, coupure — retente apres 2 jours.
    if "sans_sa_le" in migrer("societe", {"sans_sa_le": "TEXT", "sans_sa_motif": "TEXT"}):
        r = d1("UPDATE societe SET origine = REPLACE(REPLACE(origine, ',sans_sa', ''), 'sans_sa', '') "
               "WHERE instr(COALESCE(origine, ''), 'sans_sa') > 0")
        n0 = r[0].get("meta", {}).get("changes", 0)
        print(f"  {n0} marques « sans_sa » definitives effacees : ces societes sont retentees")
        s.compte("sans_sa_reinitialisees", n0)
    # LIGNES VANECK INTERNATIONALES (audit C1) : inscrites par l'increment 2
    # avec l'origine « vaneck » seule, elles n'etaient jamais ciblees ici — donc
    # jamais de comptes, alors que ce sont les seules deja passees par un filtre
    # de moat. Une ligne est internationale si son ticker porte un suffixe.
    # Les cotations secondaires reperees par ISIN (increment 12) sont exclues.
    W = ("s.cik IS NULL "
         "AND (s.origine LIKE '%intl%' OR (s.origine LIKE '%vaneck%' AND instr(s.ticker, '.') > 0)) "
         "AND instr(COALESCE(s.origine, ''), 'secondaire') = 0 "
         "AND (s.sans_sa_le IS NULL OR s.sans_sa_le < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', "
         "CASE WHEN s.sans_sa_motif = 'incident' THEN '-2 days' ELSE '-30 days' END))")
    if a.places:
        suf = [p.strip() for p in a.places.split(",") if p.strip()]
        W += " AND (" + " OR ".join("s.ticker LIKE ?" for _ in suf) + ")"
        params = ["%" + p for p in suf]
    else:
        params = []
    # Cible = jamais lue, OU lue il y a plus de trente jours. Les jamais lues
    # d'abord, puis les plus anciennes, puis les plus grosses.
    W += (" AND (NOT EXISTS (SELECT 1 FROM comptes2 c WHERE c.ticker = s.ticker) "
          "OR s.comptes_maj IS NULL "
          "OR s.comptes_maj < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-30 days'))")
    cibles = [l["ticker"] for l in d1(
        f"SELECT s.ticker, "
        f"(SELECT COUNT(*) FROM comptes2 c WHERE c.ticker = s.ticker) AS n "
        f"FROM societe s WHERE {W} "
        f"ORDER BY (n > 0) ASC, s.comptes_maj ASC, s.capitalisation DESC",
        params)[0]["results"]]
    # Places sans code StockAnalysis (Shanghai, Shenzhen, Sao Paulo pour
    # VanEck) : ecartees AVANT la tranche, sinon elles occuperaient la tete de
    # la file a chaque passage sans jamais rien rendre.
    hors = [t for t in cibles if suffixe(t) not in PLACE]
    if hors:
        s.compte("place_non_prise_en_charge", len(hors))
        print(f"  {len(hors)} societes sur une place sans code StockAnalysis — ignorees")
    cibles = [t for t in cibles if suffixe(t) in PLACE]
    total_file = len(cibles)
    if a.tranche:
        # Tranche explicite : comportement d'origine, utile pour rejouer.
        d = (a.tranche - 1) * a.taille
        cibles = cibles[d:d + a.taille]
    else:
        # Mode file : on prend simplement les premieres, c'est-a-dire celles
        # qui n'ont aucun compte.
        cibles = cibles[:a.taille]
    print(f"  file : {total_file} societes dues (jamais lues, ou lues il y a plus de 30 jours)")
    print(f"  {len(cibles)} societes a traiter")
    if not cibles:
        journal("OK", s.etape, 0, "VERT", "aucune cible", s.resume())
        return

    # ---- canari : l'extraction fonctionne-t-elle encore ? ---------------------
    # PANNE journalisee (la sante du serveur la lit et previent), sortie 0 :
    # un echec de job toutes les deux heures, c'est douze e-mails de GitHub
    # par jour pour une seule cause deja signalee.
    s.phase("canari")
    code_c, sym_c = PLACE.get(suffixe(CANARI)), symbole_sa(CANARI)
    html_c, st_c = lire_code(f"https://stockanalysis.com/quote/{code_c}/{sym_c}/financials/income-statement/", s)
    n_c = len((extraire(html_c, "resultat") if html_c else {}).get("revenue", {}))
    if n_c < CANARI_EXERCICES_MIN:
        msg = (f"canari rouge : {CANARI} statut {st_c}, {n_c} exercice(s) de CA lu(s) — "
               f"structure de StockAnalysis changee ou source refusee ; aucune societe marquee")
        print("PANNE : " + msg)
        journal("PANNE", s.etape, 0, "ROUGE", msg, s.resume())
        s.afficher()
        return
    time.sleep(PAUSE)

    s.phase("collecte")
    rangs, sans_page, lues, devises = {}, [], [], {}
    for i, t in enumerate(cibles, 1):
        code, sym = PLACE.get(suffixe(t)), symbole_sa(t)
        total, statuts, dev_c = {}, [], None
        for chemin in PAGES:
            html, st = lire_code(f"https://stockanalysis.com/quote/{code}/{sym}/financials/{chemin}", s)
            statuts.append(st)
            dev_c = dev_c or echelle(html)[1]
            d = extraire(html, PAGES[chemin])
            for k, v in d.items():
                total.setdefault(k, {}).update(v)
            time.sleep(PAUSE)
        if not total.get("revenue"):
            if all(x == 404 for x in statuts):
                motif = "404"
            elif all(x in (200, 404) for x in statuts):
                motif = "sans_revenue"
            else:
                motif = "incident"
            s.compte("sans_page_" + motif)
            sans_page.append((t, motif))
            continue
        s.compte("societes_lues")
        lues.append(t)
        if dev_c:
            devises[t] = dev_c
        for annee in sorted({x for v in total.values() for x in v}):
            ligne = {c: total.get(c, {}).get(annee) for c in COLONNES}
            if ligne["revenue"] is None and ligne["ebit"] is None:
                continue
            rangs[f"{t}|{annee}"] = ligne
        if i % 25 == 0:
            print(f"  {i}/{len(cibles)} — {len(rangs)} lignes")

    print(f"  {len(rangs)} lignes composees")
    n_sr = sum(1 for _, m in sans_page if m == "sans_revenue")
    if len(cibles) >= MASSE_MIN and not lues and n_sr >= MASSE_PART * len(cibles):
        msg = (f"{n_sr}/{len(cibles)} pages servies sans aucun CA reconnu — extraction a revoir "
               f"(canari {CANARI} pourtant lu) ; aucune societe marquee")
        print("PANNE : " + msg)
        journal("PANNE", s.etape, 0, "ROUGE", msg, s.resume())
        s.afficher()
        return
    # PANNE seulement si RIEN n'a ete appris. Un passage tombe entierement sur
    # des cotations secondaires sans page n'est pas une panne : s'arreter ici
    # empechait de les marquer, et le passage suivant retombait sur les memes,
    # indefiniment.
    if not rangs and not sans_page:
        journal("PANNE", s.etape, 0, "ROUGE", "aucune ligne extraite", s.resume())
        s.afficher()
        sys.exit(1)

    s.phase("differentiel")
    a_ecrire = (ecrire_differentiel("comptes2", "ticker || '|' || exercice",
                                    rangs, COLONNES, s,
                                    par=("ticker", lambda k: k.rsplit("|", 1)[0]), archiver=True)
                if rangs else {})
    if a_ecrire:
        s.phase("ecriture")
        budget(len(a_ecrire), "comptes2")
        cols = "ticker, exercice, " + ", ".join(COLONNES) + ", source"
        vals = []
        for cle, l in a_ecrire.items():
            tk, an = cle.rsplit("|", 1)
            cells = ", ".join("NULL" if l[c] is None else repr(round(float(l[c]), 4))
                              for c in COLONNES)
            vals.append(f"('{tk}', {an}, {cells}, 'stockanalysis')")
        n = 0
        for i in range(0, len(vals), 200):
            lot = vals[i:i + 200]
            d1(f"INSERT OR REPLACE INTO comptes2 ({cols}) VALUES " + ", ".join(lot),
               lignes=len(lot), table="comptes2")
            n += len(lot)
            print(f"  ecrit {n}/{len(vals)}")
    else:
        n = 0
        print("  rien a ecrire")

    # Datation des lectures reussies — y compris quand le differentiel n'a rien
    # trouve a ecrire : c'est la LECTURE qui remet le compteur a zero.
    for i in range(0, len(lues), 20):
        lot = lues[i:i + 20]
        d1("UPDATE societe SET comptes_maj = ?, sans_sa_le = NULL, sans_sa_motif = NULL "
           "WHERE ticker IN ("
           + ", ".join("?" * len(lot)) + ")", [RUN_TS] + lot,
           lignes=len(lot), table="societe")

    # Devise des comptes, par lots de meme devise.
    par_dev = {}
    for t, dv in devises.items():
        par_dev.setdefault(dv, []).append(t)
    for dv, liste in par_dev.items():
        for i in range(0, len(liste), 20):
            lot = liste[i:i + 20]
            d1("UPDATE societe SET devise_comptes = ? WHERE ticker IN ("
               + ", ".join("?" * len(lot)) + ")", [dv] + lot, lignes=len(lot), table="societe")

    # Marquage DATE et MOTIVE : la requete de cibles les ecarte 30 jours
    # (2 jours sur incident), puis les retente.
    if sans_page:
        s.phase("marquage")
        par_motif = {}
        for t, m in sans_page:
            par_motif.setdefault(m, []).append(t)
        print("  sans page : " + ", ".join(f"{m} {len(v)}" for m, v in par_motif.items()))
        for m, liste in par_motif.items():
            for i in range(0, len(liste), 20):
                lot = liste[i:i + 20]
                d1("UPDATE societe SET sans_sa_le = ?, sans_sa_motif = ? WHERE ticker IN ("
                   + ", ".join("?" * len(lot)) + ")", [RUN_TS, m] + lot,
                   lignes=len(lot), table="societe")
        s.compte("marquees_sans_page", len(sans_page))

    reste = d1(f"SELECT COUNT(*) AS n FROM societe s WHERE {W} "
               f"AND NOT EXISTS (SELECT 1 FROM comptes2 c WHERE c.ticker = s.ticker)",
               params)[0]["results"][0]["n"]
    print(f"\n  reste sans comptes : {reste}"
          + ("  — relancer" if reste else "  — file vide"))
    s.compte("reste_file", reste)

    r = s.afficher()
    journal("OK", s.etape, n, "VERT",
            f"{n} lignes, {s.compteurs.get('societes_lues', 0)} societes, "
            f"{reste} restantes", r)
    print("OK")


if __name__ == "__main__":
    main()
