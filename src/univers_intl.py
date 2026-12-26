#!/usr/bin/env python3
"""
UNIVERS INTERNATIONAL v2 — EXPLORATION, AUCUNE ECRITURE.

CE QUE LA v1 A REVELE, ET QUI CHANGE LA CONCEPTION
--------------------------------------------------
Les listes triees par capitalisation sont dominees par des COTATIONS
SECONDAIRES de societes americaines : NVD = NVIDIA sur Xetra, 1AAPL = Apple
sur Milan, 0R2V = Apple a Londres. Les ingerer creerait Apple quatre fois et
noierait les vraies europeennes sous des doublons.

Le controle par titre ne voit rien : ces pages existent reellement. Il faut un
garde-fou par SOCIETE, pas par symbole — d'ou la detection par nom normalise,
contre l'univers SEC deja en base et entre places europeennes.

Trois autres corrections : les chemins de places sont DECOUVERTS sur la page
d'index au lieu d'etre devines (cinq 404 en v1), la capitalisation est captee
pour permettre un filtre de taille, et la pagination est tentee au-dela des
500 lignes servies par defaut.

LECTURES D1 SEULEMENT si --d1 est passe. Aucune ecriture, jamais : ce script
doit tourner meme quand le quota d'ecriture est epuise.
"""

import argparse
import html as _html
import json
import os
import re
import sys
import unicodedata
import time
import urllib.error
import urllib.request

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
INDEX = "https://stockanalysis.com/list/"

# Conversion approximative vers l'euro. UN SEUIL EN DEVISE LOCALE N'EST PAS UN
# SEUIL : 2 milliards valent 12 millions d'euros en yen et 2 milliards en euro.
# Ces taux servent a CLASSER par taille, jamais a valoriser — un ecart de 10 %
# ne change aucune decision ici, et le cours reel vient de Yahoo plus tard.
EN_EUR = {"EUR": 1.0, "SEK": 0.090, "NOK": 0.085, "DKK": 0.134,
          "CHF": 1.07, "GBP": 1.17, "JPY": 0.0058, "PLN": 0.235,
          "CZK": 0.040, "HUF": 0.0026, "ISK": 0.0068,
          "KRW": 0.00063, "TWD": 0.027, "CAD": 0.63,
          "AUD": 0.60, "HKD": 0.118, "ZAR": 0.051}

USD_EN_EUR = 0.86   # meme usage : comparer des tailles, jamais valoriser

# Bandes de taille, en euros. Elles ne filtrent pas : elles ETIQUETTENT, pour
# que la couverture des donnees se mesure bande par bande. C'est ce qui dira
# si les petites capitalisations sont exploitables ou seulement bruyantes.
BANDES = [(200e9, "mega"), (10e9, "large"), (2e9, "mid"),
          (300e6, "small"), (0, "micro")]

# code de place -> (suffixe Yahoo, pays, presomption PEA, devise, motifs de
# recherche). L'eligibilite PEA tient au SIEGE SOCIAL en UE/EEE : la place
# n'est qu'une presomption, a confirmer societe par societe.
PLACES = {
    # Zone PEA — siege social en UE/EEE. Les huit dernieres viennent de la
    # page d'index : elles manquaient, et chacune peut porter des candidates.
    "epa": (".PA", "FR", True,  "EUR", ["euronext-paris"]),
    "ams": (".AS", "NL", True,  "EUR", ["euronext-amsterdam"]),
    "ebr": (".BR", "BE", True,  "EUR", ["euronext-brussels"]),
    "els": (".LS", "PT", True,  "EUR", ["euronext-lisbon"]),
    "dub": (".IR", "IE", True,  "EUR", ["euronext-dublin"]),
    "etr": (".DE", "DE", True,  "EUR", ["deutsche-boerse-xetra"]),
    "mil": (".MI", "IT", True,  "EUR", ["borsa-italiana"]),
    "bme": (".MC", "ES", True,  "EUR", ["madrid-stock-exchange"]),
    "vie": (".VI", "AT", True,  "EUR", ["vienna-stock-exchange"]),
    "ath": (".AT", "GR", True,  "EUR", ["athens-stock-exchange"]),
    "sto": (".ST", "SE", True,  "SEK", ["nasdaq-stockholm"]),
    "cph": (".CO", "DK", True,  "DKK", ["copenhagen-stock-exchange"]),
    "hel": (".HE", "FI", True,  "EUR", ["nasdaq-helsinki"]),
    "osl": (".OL", "NO", True,  "NOK", ["oslo-bors"]),
    "ice": (".IC", "IS", True,  "ISK", ["nasdaq-iceland"]),
    "war": (".WA", "PL", True,  "PLN", ["warsaw-stock-exchange"]),
    "pra": (".PR", "CZ", True,  "CZK", ["prague-stock-exchange"]),
    "bud": (".BD", "HU", True,  "HUF", ["budapest-stock-exchange"]),
    # Hors PEA — Brexit, Suisse hors EEE, Japon.
    "lon": (".L",  "GB", False, "GBP", ["london-stock-exchange"]),
    "swx": (".SW", "CH", False, "CHF", ["six-swiss-exchange"]),
    "tyo": (".T",  "JP", False, "JPY", ["tokyo-stock-exchange"]),
    # Ajoutees apres la mise en service : Samsung, TSMC, Constellation
    # Software. Hors PEA, meme mecanique que les autres places.
    "kos": (".KS", "KR", False, "KRW", ["korea-stock-exchange"]),
    "twn": (".TW", "TW", False, "TWD", ["taiwan-stock-exchange"]),
    "tor": (".TO", "CA", False, "CAD", ["toronto-stock-exchange"]),
    # 16/12/2026 — AUSTRALIE ET HONG KONG : absentes jusqu'ici (seules 3 lignes
    # VanEck chacune), alors que CSL, Cochlear, REA, Tencent, AIA ou HKEX sont
    # des candidates quality-growth achetables sur un CTO. Mesure depuis GitHub
    # (diag_places.py) : listes servies et paginees (500 lignes, capitalisation
    # lue), comptes CSL et 0700 lus sur cinq exercices. Codes StockAnalysis,
    # pays et devises deja connus de places.py et de l'etage valorisation.
    "asx": (".AX", "AU", False, "AUD", ["australian-securities-exchange"]),
    "hkg": (".HK", "HK", False, "HKD", ["hong-kong-stock-exchange"]),
    # Johannesburg : Naspers, Capitec, Discovery... Elle cote aussi BHP, BAT,
    # Richemont ou AB InBev : ecrites en double, l'ISIN garde leur place
    # d'origine (increment 12).
    "jse": (".JO", "ZA", False, "ZAR", ["johannesburg-stock-exchange"]),
}
# PLACES MIXTES (audit C1) — Xetra, Vienne, Prague et SIX cotent en nombre
# des societes etrangeres. Deux consequences :
#   1. elles sont parcourues EN DERNIER, dans cet ordre : une societe presente
#      sur sa place d'origine y est retenue, jamais sur sa cotation secondaire.
#      L'ancien ordre faisait passer Xetra avant SIX : une suisse ressortait
#      « .DE », pays DE, presumee eligible au PEA ;
#   2. le pays de la place n'y presume RIEN : siege et eligibilite y restent
#      vides jusqu'a la lecture du profil (increment 12, pays + ISIN).
MIXTES = ["swx", "pra", "vie", "etr"]
DERNIERE = "tor"

# ECARTEES VOLONTAIREMENT : frankfurt, dusseldorf, hamburg, munich, stuttgart
# dupliquent Xetra sur les memes societes ; london-stock-exchange-aim et
# spotlight-stock-market sont des marches de croissance sans comptes
# exploitables ; les places non-UE hors Japon sortent du perimetre.


# Formes juridiques retirees avant comparaison : « Apple Inc. » et « Apple
# Inc » doivent se reconnaitre, sinon le dedoublonnage ne sert a rien.
FORMES = re.compile(
    r"\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|llc|lp|"
    r"sa|s\.a|nv|n\.v|ag|se|spa|s\.p\.a|as|a\.s|asa|oyj|ab|aktiengesellschaft|"
    r"and|und|et|amp|publ|sab|de|cv|"
    r"holding|holdings|group|groupe|the|sgps|kgaa|bv|b\.v|adr|class|cl)\b", re.I)


def lire(url, timeout=45):
    req = urllib.request.Request(url, headers={"User-Agent": UA,
                                               "Accept": "text/html,application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as rep:
        return rep.read().decode("utf-8", "replace")


# PAGINATION (01/10/2026) — une liste de place est servie par pages de 500
# lignes, triees par capitalisation decroissante (`?page=2`, `?page=3`...).
# Une place mixte comme Xetra cote 1 300 societes dont les plus grosses sont
# etrangeres : la premiere page s'arretait vers 18 Md EUR et toutes les
# entreprises allemandes de taille moyenne disparaissaient de l'univers. On
# lit donc les pages suivantes tant que la page est pleine ET que sa derniere
# capitalisation reste au-dessus du seuil : sous le seuil, rien ne serait
# retenu de toute facon.
TAILLE_PAGE = 499
PAGES_MAX = 8


def lire_liste(chemin, seuil_local=0):
    """(lignes, forme, pages lues, tronque) — `tronque` vrai seulement si la
    derniere page lue etait pleine ET au-dessus du seuil au plafond de pages."""
    lignes, vus, forme, n = [], set(), None, 0
    for p in range(1, PAGES_MAX + 1):
        url = f"https://stockanalysis.com/list/{chemin}/" + (f"?page={p}" if p > 1 else "")
        page, forme = extraire(lire(url))
        n += 1
        neuves = [l for l in page if l["sym"] not in vus]
        vus.update(l["sym"] for l in page)
        lignes += neuves
        caps = [l["cap"] for l in page if l["cap"]]
        pleine = len(page) >= TAILLE_PAGE and neuves
        if not pleine or (seuil_local and caps and min(caps) < seuil_local):
            return lignes, forme, n, False
        time.sleep(0.6)
    return lignes, forme, n, True


TRANSLIT = str.maketrans({"ø": "o", "æ": "ae", "å": "a", "ß": "ss", "đ": "d",
                          "ł": "l", "þ": "th", "ð": "d", "œ": "oe"})


def normaliser(nom):
    """Rend une cle de comparaison. Accents retires, formes juridiques
    supprimees, tout colle sans espaces.

    LIMITE ASSUMEE : « A.P. Moller » et « AP Moller » ne se reduisent pas a la
    meme cle. L'heuristique attrape les cas qui comptent — les geantes
    americaines cotees en secondaire sur Xetra, Milan et Londres, dont le nom
    est ecrit a l'identique — et rate les abreviations. Les quasi-doublons
    sont SIGNALES plutot que resolus en silence : un faux appariement
    supprimerait une vraie societe de l'univers."""
    # Entites HTML decodees AVANT tout : « &amp; » devenait « amp », et
    # « JPMorgan Chase & Co » ne rejoignait jamais son homonyme SEC.
    # EDGAR suffixe ses raisons sociales par un code d'Etat ou une mention de
    # depot : « COSTCO WHOLESALE CORP /NEW », « WELLS FARGO & CO /MN/ ». Sans
    # ce nettoyage, ces societes echappent a la detection des cotations
    # secondaires et reviennent en Europe par Xetra ou Vienne.
    n = re.sub(r"\s*/[A-Z]{2,4}/?\s*$", " ", (nom or ""))
    n = _html.unescape(n)
    n = unicodedata.normalize("NFKD", n.lower().translate(TRANSLIT))
    n = "".join(c for c in n if not unicodedata.combining(c))
    n = n.replace("'", "").replace("\u2019", "")   # l'oreal -> loreal
    n = re.sub(r"[^\w\s]", " ", n)
    n = FORMES.sub(" ", n)
    mots = [m for m in n.split() if len(m) > 1]
    return "".join(mots)


def cap_en_nombre(txt):
    """« 3.45T », « 123.45B », « 987.6M » -> nombre."""
    if not txt:
        return None
    m = re.match(r"^[^\d\-]*(-?[\d.,]+)\s*([TBMK])?", txt.strip(), re.I)
    if not m:
        return None
    try:
        v = float(m.group(1).replace(",", ""))
    except ValueError:
        return None
    return v * {"T": 1e12, "B": 1e9, "M": 1e6, "K": 1e3}.get(
        (m.group(2) or "").upper(), 1)


def decouvrir_chemins(s_debug=False):
    """Lit la page d'index au lieu de deviner les chemins : la v1 devinait et
    rendait cinq 404, dont l'Espagne et la Suede."""
    try:
        html = lire(INDEX)
    except Exception as e:
        print(f"  index illisible ({type(e).__name__}) — repli sur les chemins connus")
        return {}
    liens = set(re.findall(r'/list/([a-z0-9\-]+)/', html))
    print(f"  {len(liens)} chemins publies sur la page d'index")
    trouves = {}
    for code, (_, _, _, _, motifs) in PLACES.items():
        for m in motifs:
            if m in liens:
                trouves[code] = m
                break
            approx = [l for l in liens if m in l]
            if approx:
                trouves[code] = sorted(approx, key=len)[0]
                break
    manquants = [c for c in PLACES if c not in trouves]
    if manquants:
        print(f"  places non trouvees sur l'index : {manquants}")
    return trouves


def extraire(html):
    """Lit l'EN-TETE du tableau pour situer les colonnes.

    La v2 devinait leur position et se trompait d'un cran : la premiere
    colonne est « No. », un simple numero de ligne, si bien que le symbole
    etait lu comme un nom et le nom jamais lu du tout. Un tableau se lit par
    ses en-tetes, jamais par l'ordre suppose de ses colonnes."""
    entetes = re.findall(r"<th[^>]*>(.*?)</th>", html, re.S)
    libelles = [re.sub(r"<[^>]+>", " ", h).strip().lower() for h in entetes]

    def trouver(*motifs):
        for i, l in enumerate(libelles):
            if any(m in l for m in motifs):
                return i
        return None

    i_sym = trouver("symbol", "ticker")
    i_nom = trouver("company name", "company", "name")
    i_cap = trouver("market cap", "marketcap", "mkt cap")
    if i_sym is None or i_nom is None:
        return [], f"en-tetes non reconnus : {libelles[:8]}"

    lignes = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
        cells = [re.sub(r"<[^>]+>", " ", c).strip()
                 for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
        if len(cells) <= max(i_sym, i_nom):
            continue
        sym = cells[i_sym]
        if not re.fullmatch(r"[A-Za-z0-9.\-]{1,12}", sym or ""):
            continue
        lignes.append({
            "sym": sym.upper(),
            # Entites HTML decodees a la source : « VIEL &amp; Cie » arrivait
            # tel quel en base et dans les messages Discord.
            "nom": _html.unescape(cells[i_nom]),
            "cap": cap_en_nombre(cells[i_cap]) if (i_cap is not None and i_cap < len(cells)) else None,
        })
    return lignes, f"colonnes {i_sym}/{i_nom}/{i_cap}"


def charger_sec():
    """Noms de l'univers SEC. LECTURE SEULE — aucune ecriture, donc utilisable
    quand le quota d'ecriture est epuise.

    RESTREINT AUX DEPOSANTS DONT LES COMPTES US SONT SERVIS (audit C1). Un
    emetteur etranger qui depose un 20-F en IFRS — ASML, SAP, Novo — a un CIK
    mais aucun compte us-gaap : la voie SEC ne le chiffre jamais. Le compter
    comme « deja couvert » ecartait sa cotation d'origine, et la societe
    disparaissait des DEUX univers."""
    a, b, t = (os.environ.get(k) for k in ("CF_ACCOUNT", "CF_DB", "CF_TOKEN"))
    if not all((a, b, t)):
        print("  variables Cloudflare absentes — detection SEC desactivee")
        return {}
    import urllib.request as u
    noms, page = {}, 0
    while True:
        req = u.Request(
            f"https://api.cloudflare.com/client/v4/accounts/{a}/d1/database/{b}/query",
            data=json.dumps({"sql": "SELECT s.ticker, s.nom FROM societe s WHERE s.cik IS NOT NULL "
                                    "AND EXISTS (SELECT 1 FROM comptes2 c WHERE c.ticker = s.ticker "
                                    "AND c.source = 'frames' "
                                    # Un depot ancien ne couvre plus la societe : Fresenius
                                    # Medical Care (2014-2016) masquait FME.DE.
                                    "AND c.exercice >= CAST(strftime('%Y', 'now') AS INTEGER) - 3) "
                                    "ORDER BY s.ticker LIMIT 2000 OFFSET ?",
                             "params": [page * 2000]}).encode(),
            headers={"Authorization": f"Bearer {t}", "Content-Type": "application/json"})
        try:
            j = json.loads(u.urlopen(req, timeout=90).read())
        except urllib.error.HTTPError as e:
            corps = e.read()[:200].decode("utf-8", "replace")
            print(f"  lecture D1 refusee : HTTP {e.code} — {corps}")
            return noms
        except Exception as e:
            print(f"  lecture D1 impossible : {type(e).__name__} — {str(e)[:150]}")
            return noms
        if not j.get("success"):
            print(f"  lecture D1 refusee : {json.dumps(j.get('errors'))[:200]}")
            return noms
        r = j.get("result", [{}])[0].get("results", [])
        if not r:
            break
        for l in r:
            n = normaliser(l.get("nom"))
            if n:
                noms[n] = l["ticker"]
        page += 1
    print(f"  {len(noms)} noms de deposants SEC charges pour la detection")
    return noms


def charger_etat():
    """(tickers SANS PAGE de comptes, {ticker SEC: capitalisation en USD}).

    26/12/2026 — POURQUOI : StockAnalysis ne sert les comptes que sur la
    cotation d'origine et rend 404 sur les autres. Une ligne deja constatee en
    404 n'est donc pas la cotation a retenir ; elle ne doit plus prendre le nom
    de la societe. E.ON, Lufthansa, Deutsche Bank (Budapest), Zalando
    (Varsovie) ou Volkswagen et Henkel (action ordinaire) masquaient ainsi leur
    ligne Xetra, seule a porter des comptes."""
    a, b, t = (os.environ.get(k) for k in ("CF_ACCOUNT", "CF_DB", "CF_TOKEN"))
    if not all((a, b, t)):
        return set(), {}
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{a}/d1/database/{b}/query",
        data=json.dumps({"sql": "SELECT ticker, CASE WHEN cik IS NULL THEN NULL ELSE capitalisation END AS cap "
                                "FROM societe WHERE (cik IS NULL AND comptes_maj IS NULL AND sans_sa_motif = '404') "
                                "OR (cik IS NOT NULL AND capitalisation > 0)"}).encode(),
        headers={"Authorization": f"Bearer {t}", "Content-Type": "application/json"})
    try:
        r = json.loads(urllib.request.urlopen(req, timeout=90).read())["result"][0]["results"]
    except Exception as e:
        print(f"  etat des lignes illisible : {type(e).__name__} — regle ancienne (premiere vue retenue)")
        return set(), {}
    morts = {l["ticker"] for l in r if l["cap"] is None}
    print(f"  {len(morts)} lignes sans page de comptes : elles ne retiennent plus le nom de la societe")
    return morts, {l["ticker"]: l["cap"] for l in r if l["cap"] is not None}


def meme_societe(cap_a, cap_b):
    """Deux lignes de meme NOM sont-elles la meme societe ? La capitalisation
    lue est celle de la societe entiere : a plus d'un facteur 3 d'ecart, ce
    sont des homonymes — Merck KGaA et Merck & Co, Continental (pneus) et
    Continental Holdings (Taiwan). Sans capitalisation, on suppose que oui."""
    if not cap_a or not cap_b:
        return True
    return 1 / 3 <= cap_a / cap_b <= 3


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--places", default="")
    ap.add_argument("--cap-min", type=float, default=300e6,
                    help="seuil EN EUROS, converti depuis la devise de place")
    ap.add_argument("--ecrire", action="store_true",
                    help="ECRIT l'univers retenu dans `societe`. Sans ce drapeau, "
                         "le script explore et n'ecrit rien.")
    ap.add_argument("--lister", action="store_true",
                    help="affiche les chemins publies sur la page d'index et s'arrete")
    ap.add_argument("--d1", action="store_true",
                    help="lit l'univers SEC pour detecter les cotations secondaires")
    a = ap.parse_args()

    cibles = [p.strip() for p in a.places.split(",") if p.strip()] or list(PLACES)
    # Places d'origine d'abord, places mixtes ensuite (voir MIXTES).
    # 16/12/2026 — TORONTO EN DERNIER, apres les places mixtes : elle cote des
    # CDR (certificats canadiens) de Roche, Novartis, Nestle, UBS, Goldman... Lue
    # avant SIX, elle prenait la place de la cotation d'origine (ROG.TO valorise
    # au cours du certificat, ROG.SW absente). Voir la regle des doublons.
    cibles = ([c for c in cibles if c not in MIXTES and c != DERNIERE]
              + [c for c in MIXTES if c in cibles]
              + [c for c in cibles if c == DERNIERE])
    print(f"UNIVERS INTERNATIONAL v4 — {'ECRITURE' if a.ecrire else 'exploration, aucune ecriture'}"
          f" · seuil {a.cap_min / 1e6:.0f} M EUR\n")

    if a.lister:
        try:
            html = lire(INDEX)
        except Exception as e:
            print(f"index illisible : {type(e).__name__}")
            sys.exit(1)
        liens = sorted(set(re.findall(r'/list/([a-z0-9\-]+)/', html)))
        print(f"{len(liens)} chemins publies :\n")
        for l in liens:
            print(f"  {l}")
        print("\nLes chemins d'INDICE national (dax, cac-40, ftse-mib, omx...) sont")
        print("preferables aux chemins de PLACE : ils ne contiennent que des")
        print("societes locales, la ou une place cote aussi les etrangeres.")
        return

    print("[decouverte des chemins]")
    chemins = decouvrir_chemins()

    print("\n[univers SEC]")
    sec = charger_sec() if a.d1 else {}
    morts, caps_sec = charger_etat() if a.d1 else (set(), {})

    print("\n[places]")
    vus, resume, bandes_tot, retenues_globales = {}, [], {}, []
    for code in cibles:
        if code not in PLACES:
            continue
        suffixe, pays, elig, devise, _ = PLACES[code]
        taux = EN_EUR.get(devise, 1.0)
        chemin = chemins.get(code)
        if not chemin:
            print(f"{code:5} {pays}  chemin introuvable")
            resume.append((code, pays, 0, 0, 0, "chemin introuvable"))
            continue
        try:
            lignes, forme, npages, tronque_brut = lire_liste(chemin, a.cap_min / taux if a.cap_min else 0)
        except Exception as e:
            print(f"{code:5} {pays}  {type(e).__name__} sur /{chemin}/")
            resume.append((code, pays, 0, 0, 0, "erreur"))
            continue

        avec_cap = sum(1 for l in lignes if l["cap"])
        secondaires = doublons = retenues = etrangeres = mixtes_doubles = homonymes = 0
        mixte = code in MIXTES
        gardees, homonymes_vus = [], []
        for l in lignes:
            l["cap_eur"] = l["cap"] * taux if l["cap"] else None
            l["bande"] = next((b for s_, b in BANDES if (l["cap_eur"] or 0) >= s_), "micro")
            if a.cap_min and l["cap_eur"] and l["cap_eur"] < a.cap_min:
                continue
            n = normaliser(l["nom"])
            if not n:
                continue
            if code == "bme" and re.match(r"^X[A-Z]", l["sym"]):
                etrangeres += 1        # Latibex : cotations latino-americaines
                continue
            if code == "mil" and re.match(r"^1[A-Z0-9]", l["sym"]):
                etrangeres += 1        # lignes etrangeres de Borsa Italiana
                continue
            if code == "lon" and re.match(r"^[0-9][A-Z0-9]{3}$", l["sym"]):
                etrangeres += 1        # lignes internationales du LSE
                continue
            if n in sec:
                cap_sec = caps_sec.get(sec[n])
                if meme_societe(l["cap_eur"], cap_sec * USD_EN_EUR if cap_sec else None):
                    secondaires += 1      # cotation secondaire d'un deposant SEC
                    continue
                homonymes += 1
                homonymes_vus.append(f"{l['sym']} ({l['nom'][:30]}, {(l['cap_eur'] or 0) / 1e9:.1f} Md) / {sec[n]}")
            # Lignes deja retenues sous ce nom, homonymes mis a part.
            tenants = [c for c, _, cap in vus.get(n, []) if meme_societe(l["cap_eur"], cap)]
            meme_place = any(c == code for c, _, _ in vus.get(n, []))
            if tenants or meme_place:
                # MEME PLACE : une autre classe de titres (preferentielles
                # coreennes) — la premiere, la plus grosse, suffit.
                # PLACE MIXTE apres une place d'ORIGINE : cotation secondaire
                # (Shell sur Xetra) — ecartee, comme avant.
                # PARTOUT AILLEURS, les deux sont ecrites et l'ISIN tranche a
                # l'increment 12 (place du pays emetteur). 16/12/2026 : la
                # premiere vue gagnait en silence, et Shell et Unilever (lues a
                # Amsterdam, comptes en 404), AstraZeneca (Stockholm), Toyota
                # (ligne internationale de Londres) n'avaient AUCUN compte —
                # leur cotation d'origine n'etait jamais ecrite.
                if meme_place or (mixte and any(c not in MIXTES for c in tenants)):
                    doublons += 1
                    continue
                mixtes_doubles += 1
            # POINT FINAL RETIRE : Londres sert « BA. », « RR. », « BP. ». Le
            # point devenait un tiret — « BA-.L » — et le ticker n'existait ni
            # chez Yahoo ni chez StockAnalysis (BAE Systems est LON:BA).
            l["ticker"] = l["sym"].rstrip(".").replace(".", "-") + suffixe
            # Une ligne sans page de comptes reste ecrite, mais ne retient pas
            # le nom : la suivante (VOW3 apres VOW, EOAN apres Budapest) entre.
            if l["ticker"] not in morts:
                vus.setdefault(n, []).append((code, l["sym"], l["cap_eur"]))
            if mixte:
                l["pays"], l["pea"], l["devise"] = None, None, devise
                l["source"] = "place mixte — siege a lire (profil StockAnalysis, increment 12)"
            else:
                l["pays"], l["pea"], l["devise"] = pays, elig, devise
                l["source"] = "presomption de place (StockAnalysis) — a confirmer contre la liste du courtier"
            gardees.append(l)
            retenues_globales.append(l)
            retenues += 1

        tronque = " TRONQUE" if tronque_brut else ""
        if not lignes:
            print(f"{code:5} {pays}  aucune ligne — {forme}")
            resume.append((code, pays, 0, 0, 0, forme))
            continue
        print(f"{code:5} {pays}  {len(lignes):4} lues sur {npages} page(s){tronque} · {avec_cap} avec capi · "
              f"{secondaires} secondaires · {etrangeres} etrangeres · "
              f"{doublons} doublons · {mixtes_doubles} doubles (ISIN a trancher) · "
              f"{homonymes} homonymes d'un deposant SEC · {retenues} retenues"
              f"{'  [PEA]' if elig else ''}")
        if homonymes_vus:
            print("        homonymes : " + " · ".join(homonymes_vus[:60]))
        for l in gardees[:3]:
            cap = f"{l['cap_eur'] / 1e9:.1f} Md€" if l.get("cap_eur") else "n.c."
            print(f"        {l['sym']:9} -> {l['sym'].replace('.', '-') + suffixe:14}"
                  f" {cap:>10} {l['bande']:6} {(l['nom'] or '')[:30]}")
        for b in ("mega", "large", "mid", "small", "micro"):
            n = sum(1 for l in gardees if l["bande"] == b)
            if n:
                bandes_tot[b] = bandes_tot.get(b, 0) + n
        resume.append((code, pays, len(lignes), secondaires, retenues,
                       "tronque" if tronque else "complet"))
        time.sleep(0.6)

    print("\n[quasi-doublons — a trancher a la main]")
    cles = sorted(vus)
    signales = 0
    for i, k in enumerate(cles):
        for k2 in cles[i + 1:]:
            if not k2.startswith(k[:10]) or k == k2:
                continue
            if len(k) >= 10 and (k in k2 or k2 in k):
                print(f"  {vus[k][0][0]}:{vus[k][0][1]:9} « {k[:28]} »   ~   "
                      f"{vus[k2][0][0]}:{vus[k2][0][1]:9} « {k2[:28]} »")
                signales += 1
            break
    if not signales:
        print("  aucun")
    else:
        print(f"  {signales} paires — la normalisation ne les tranche pas, elle les montre")

    print("\n--- SYNTHESE ---")
    tot = pea = sec_tot = mix = 0
    for code, pays, lues, secondaires, retenues, etat in resume:
        print(f"  {code:5} {pays:3} lues {lues:4}  secondaires {secondaires:4}  "
              f"retenues {retenues:4}  {etat}")
        tot += retenues
        sec_tot += secondaires
        if code in MIXTES:
            mix += retenues
        elif PLACES[code][2]:
            pea += retenues
    print("\n  repartition par bande de taille (en euros) :")
    for b in ("mega", "large", "mid", "small", "micro"):
        if bandes_tot.get(b):
            print(f"    {b:6} {bandes_tot[b]:5}")
    print(f"\n  univers retenu apres nettoyage : {tot}")
    print(f"  dont places de la zone PEA     : {pea}")
    print(f"  dont places mixtes a profiler  : {mix}  (siege et PEA lus a l'increment 12)")
    print(f"  cotations secondaires ecartees : {sec_tot}")
    if a.ecrire:
        print("\n[ecriture]")
        # Sans detection des cotations secondaires, Apple et NVIDIA entreraient
        # dans l'univers europeen par Xetra : on refuse d'ecrire a l'aveugle.
        if not sec:
            print("  REFUS : detection des cotations secondaires desactivee.")
            print("  Relancer avec les secrets Cloudflare avant toute ecriture.")
            sys.exit(1)
        ecrire(retenues_globales)
    else:
        print("\n  (exploration seule — relancer avec --ecrire pour alimenter `societe`)")

    if not sec:
        print("\n  ATTENTION : detection des cotations secondaires DESACTIVEE.")
        print("  Relancer avec --d1 et les secrets Cloudflare : sans elle, Apple,")
        print("  NVIDIA et Alphabet entrent dans l'univers europeen par Xetra,")
        print("  Milan et Londres.")


def ecrire(lignes):
    """Ecrit l'univers international dans `societe`.

    NE TOUCHE PAS aux colonnes des autres sources. `nom`, `secteur` et le CIK
    viennent de VanEck ou de la SEC quand ils existent : COALESCE les preserve.
    Une source qui complete ne doit jamais degrader ce qu'une autre a ecrit.

    `eligible_pea` est une PRESOMPTION de place, pas un verdict : seul le siege
    social en UE/EEE donne l'eligibilite, et la liste du courtier fait foi. La
    source est inscrite a cote pour que ce soit relisible.
    """
    a, b, t = (os.environ.get(k) for k in ("CF_ACCOUNT", "CF_DB", "CF_TOKEN"))
    if not all((a, b, t)):
        print("  variables Cloudflare absentes — aucune ecriture")
        return
    import urllib.request as u
    url = f"https://api.cloudflare.com/client/v4/accounts/{a}/d1/database/{b}/query"

    def sql(q, params=None):
        req = u.Request(url, data=json.dumps({"sql": q, "params": params or []}).encode(),
                        headers={"Authorization": f"Bearer {t}",
                                 "Content-Type": "application/json"})
        try:
            j = json.loads(u.urlopen(req, timeout=90).read())
        except Exception as e:
            print(f"  ECHEC D1 : {type(e).__name__} — {str(e)[:120]}")
            sys.exit(1)
        if not j.get("success"):
            err = json.dumps(j.get("errors"))[:200]
            if "daily row write limit" in err or "7500" in err:
                print("  QUOTA D1 EPUISE — reprise a minuit UTC, univers laisse partiel")
                sys.exit(1)
            print(f"  ECHEC D1 : {err}")
            sys.exit(1)
        return j["result"][0].get("results", [])

    # TICKERS A POINT FINAL (audit C1) : « BA-.L » n'existe nulle part. Ils
    # sont retires de toutes les tables ; l'ecriture qui suit les reinscrit
    # sous leur vrai ticker (« BA.L »), et l'increment 8 relira leurs comptes.
    for table in ("comptes2", "metriques", "societe"):
        r = sql(f"DELETE FROM {table} WHERE ticker LIKE '%-.%'")
    # Budget : `societe` porte 3 index (cle, univers, nom depuis le 16/12/2026),
    # donc 4 ecritures par ligne.
    deja = sql("SELECT COALESCE(SUM(lignes_ecrites),0) AS n FROM runs "
               "WHERE debut >= date('now')")[0]["n"] or 0
    cout = len(lignes) * 4
    plafond = int(os.environ.get("PLAFOND_ECRITURES", "70000"))
    print(f"  budget : {deja} deja ecrites, {cout} prevues, plafond {plafond}")
    if deja + cout > plafond:
        print("  BUDGET INSUFFISANT — rien n'a ete ecrit, reprendre apres minuit UTC")
        sys.exit(1)

    ts = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    MAJ = ("nom=COALESCE(societe.nom, excluded.nom), "
           "place=COALESCE(societe.place, excluded.place), "
           "devise=COALESCE(societe.devise, excluded.devise), "
           "pays_siege=COALESCE(societe.pays_siege, excluded.pays_siege), "
           "capitalisation=excluded.capitalisation, "
           "eligible_pea=COALESCE(societe.eligible_pea, excluded.eligible_pea), "
           "source_eligibilite=COALESCE(societe.source_eligibilite, excluded.source_eligibilite), "
           "origine=CASE WHEN origine IS NULL THEN 'intl' "
           "WHEN instr(origine,'intl')>0 THEN origine ELSE origine||',intl' END, "
           "maj=excluded.maj")
    n = 0
    for i in range(0, len(lignes), 8):   # 9 variables x 8 lignes = 72
        lot = lignes[i:i + 8]
        vals, params = [], []
        for l in lot:
            vals.append("(?, ?, ?, ?, ?, ?, ?, ?, 'intl', ?)")
            # Capitalisation en DEVISE DE COTATION, comme l'ecrit l'etage prix :
            # une valeur en euros ecrasait chaque mois la valeur locale, et
            # l'etage valorisation la relisait comme des yens ou des wons.
            params += [l["ticker"], l["nom"][:120], l["pays"], l["ticker"].split(".")[-1],
                       l["devise"], l.get("cap"),
                       None if l["pea"] is None else (1 if l["pea"] else 0),
                       l["source"], ts]
        sql("INSERT INTO societe (ticker, nom, pays_siege, place, devise, "
            "capitalisation, eligible_pea, source_eligibilite, origine, maj) VALUES "
            + ", ".join(vals) + " ON CONFLICT(ticker) DO UPDATE SET " + MAJ, params)
        n += len(lot)
        if n % 400 == 0 or n == len(lignes):
            print(f"  ecrit {n}/{len(lignes)}")

    sql("INSERT INTO runs (debut, fin, etape, statut, lignes_ecrites, canari, message, detail)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [ts, time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "incr7_univers_intl",
         "OK", n, "VERT", f"{n} societes internationales",
         json.dumps({"ecrites": n})])
    print(f"  {n} societes ecrites dans `societe`")


if __name__ == "__main__":
    main()
