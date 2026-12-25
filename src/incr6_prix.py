#!/usr/bin/env python3
"""
INCREMENT 6 v15 — Cours et capitalisations -> `metriques.cours`,
`societe.capitalisation`.

CE QUI A CHANGE (audit C2, M1, M5). Cet etage calculait lui-meme l'EPV, la
« croissance exigee » (un Gordon perpetuel, pas le seuil N du cadre) et la
croissance demontree — trois definitions paralleles a celles du serveur. Il ne
fait plus que COTER : toutes les societes non exclues, sans plancher de ROIC.
Les ratios de prix sont calcules ensuite par l'etage valorisation
(incr7_valorisation.mjs), avec le noyau du worker : un seul moteur DCF, une
seule EPV.

Idempotent : relancable sans dommage.
"""

import json
import os
import re
import statistics as st
import sys
import time
import urllib.request
import urllib.error

import requests

CF_ACCOUNT = os.environ["CF_ACCOUNT"]
CF_DB = os.environ["CF_DB"]
CF_TOKEN = os.environ["CF_TOKEN"]

D1_URL = f"https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT}/d1/database/{CF_DB}/query"
CHART = ("https://query1.finance.yahoo.com/v8/finance/chart/{sym}"
         "?range=6y&interval=1mo")

# Yahoo refuse les adresses des serveurs GitHub : 429 immediat, en 0,0 s, sur
# toutes les requetes. Ce n'est pas une question de cadence et attendre n'y
# change rien. Les listes StockAnalysis repondent — et portent DEJA le cours
# et la capitalisation. Quelques requetes remplacent 710 appels individuels.
LISTES_US = ["nyse-stocks", "nasdaq-stocks", "nyseamerican-stocks"]

# Places internationales : (chemin de liste, suffixe Yahoo). Sans elles, les
# 1 894 societes ecrites par l'univers international n'ont aucun cours, donc
# aucune EPV, donc restent invisibles au tri par cherte — la moitie du
# dispositif serait inerte.
# Le suffixe convertit le symbole LOCAL servi par la liste (« MC ») vers le
# ticker de la base (« MC.PA »), exactement comme a l'ingestion de l'univers.
LISTES_INTL = [
    ("euronext-paris", ".PA"), ("euronext-amsterdam", ".AS"),
    ("euronext-brussels", ".BR"), ("euronext-lisbon", ".LS"),
    ("euronext-dublin", ".IR"), ("deutsche-boerse-xetra", ".DE"),
    ("borsa-italiana", ".MI"), ("madrid-stock-exchange", ".MC"),
    ("vienna-stock-exchange", ".VI"), ("athens-stock-exchange", ".AT"),
    ("nasdaq-stockholm", ".ST"), ("copenhagen-stock-exchange", ".CO"),
    ("nasdaq-helsinki", ".HE"), ("oslo-bors", ".OL"),
    ("nasdaq-iceland", ".IC"), ("warsaw-stock-exchange", ".WA"),
    ("prague-stock-exchange", ".PR"), ("budapest-stock-exchange", ".BD"),
    ("london-stock-exchange", ".L"), ("six-swiss-exchange", ".SW"),
    ("tokyo-stock-exchange", ".T"),
    ("korea-stock-exchange", ".KS"), ("taiwan-stock-exchange", ".TW"),
    ("toronto-stock-exchange", ".TO"),
    # 16/12/2026 : Australie et Hong Kong entrent dans l'univers (univers_intl).
    ("australian-securities-exchange", ".AX"), ("hong-kong-stock-exchange", ".HK"),
    ("johannesburg-stock-exchange", ".JO"),
]
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

# Seuil d'entree dans l'etage prix. Volontairement LARGE : le screener trie,
# il ne conclut pas, et une Narrow bien decotee doit pouvoir sortir.
ROIC_MIN = float(os.environ.get("ROIC_MIN_COURS", "10"))
TAUX_OBSTACLE_EPV = 0.10   # pose par le cadre, jamais derive d'un beta
TAUX_IMPOT_DEFAUT = 0.21
EPV_MIN_EXERCICES = 5

CANARI_TICKER = "AAPL"
CANARI_COURS_MIN = 50
RUN_TS = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


class Sonde:
    """Sonde locale. `incr6_prix` est le seul script anterieur a `commun.py`
    et n'en herite pas : sans cette classe, tous les appels a s.phase et
    s.erreur echouaient par NameError."""

    def __init__(self, etape):
        self.etape, self.t0 = etape, time.time()
        self.phases, self.compteurs, self.erreurs = {}, {}, {}
        self.nom, self.pt = None, 0

    def phase(self, nom):
        if self.nom:
            self.phases[self.nom] = round(time.time() - self.pt, 1)
        self.nom, self.pt = nom, time.time()
        print(f"[{nom}]")

    def compte(self, cle, n=1):
        self.compteurs[cle] = self.compteurs.get(cle, 0) + n

    def erreur(self, cat, ex=None):
        e = self.erreurs.setdefault(cat, {"n": 0, "exemple": None})
        e["n"] += 1
        if e["exemple"] is None and ex:
            e["exemple"] = str(ex)[:120]

    def resume(self):
        if self.nom:
            self.phases[self.nom] = round(time.time() - self.pt, 1)
            self.nom = None
        return {"duree_s": round(time.time() - self.t0, 1), "phases": self.phases,
                "compteurs": self.compteurs, "erreurs": self.erreurs}

    def afficher(self):
        r = self.resume()
        print(f"\n--- SONDE {self.etape} — {r['duree_s']} s ---")
        if r["phases"]:
            print("  " + ", ".join(f"{k} {v}s" for k, v in r["phases"].items()))
        if r["compteurs"]:
            print("  " + ", ".join(f"{k}={v}" for k, v in sorted(r["compteurs"].items())))
        for c, e in sorted(r["erreurs"].items(), key=lambda x: -x[1]["n"]):
            print(f"  ERREUR {c} x{e['n']}" + (f" — {e['exemple']}" if e["exemple"] else ""))
        if not r["erreurs"]:
            print("  aucune erreur categorisee")
        return r


def d1(sql, params=None):
    r = requests.post(
        D1_URL,
        headers={"Authorization": f"Bearer {CF_TOKEN}",
                 "Content-Type": "application/json"},
        json={"sql": sql, "params": params or []},
        timeout=120,
    )
    try:
        j = r.json()
    except Exception:
        print(f"ECHEC D1 : reponse illisible ({r.status_code}) {r.text[:300]}")
        sys.exit(1)
    if not j.get("success"):
        print(f"ECHEC D1 : {json.dumps(j.get('errors'))[:400]}")
        sys.exit(1)
    return j["result"]


def migrer(table, colonnes):
    """Cree les colonnes manquantes : deux incidents sont venus d'un ALTER
    TABLE oublie. PRAGMA table_info est deja eprouve par l'increment 4."""
    presentes = {l["name"] for l in
                 d1(f"PRAGMA table_info({table})")[0]["results"]}
    for nom, typ in colonnes.items():
        if nom not in presentes:
            d1(f"ALTER TABLE {table} ADD COLUMN {nom} {typ}")
            print(f"  migration {table} : {nom} ajoutee")


def journal(statut, etape, n, canari, message, detail=None):
    d1("INSERT INTO runs (debut, fin, etape, statut, lignes_ecrites, canari, message, detail)"
       " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
       [RUN_TS, time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        etape, statut, n, canari, message,
        json.dumps(detail) if detail else None])


def chart(sym):
    """Rend (cours, [(timestamp, close)], devise) ou None."""
    req = urllib.request.Request(CHART.format(sym=sym),
                                 headers={"User-Agent": UA, "Accept": "application/json"})
    for essai in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as rep:
                j = json.loads(rep.read().decode("utf-8", "replace"))
            break
        except urllib.error.HTTPError as e:
            if e.code == 429:            # quota Yahoo : attendre, pas abandonner
                time.sleep(5 * (essai + 1))
                continue
            return None
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            time.sleep(1)
            continue
    else:
        return None

    try:
        r = j["chart"]["result"][0]
        meta = r.get("meta") or {}
        ts = r.get("timestamp") or []
        cl = ((r.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    except (KeyError, IndexError, TypeError):
        return None

    serie = [(t, c) for t, c in zip(ts, cl) if c is not None]
    cours = meta.get("regularMarketPrice")
    if cours is None and serie:
        cours = serie[-1][1]
    if not cours:
        return None
    return float(cours), serie, meta.get("currency")


def lire_liste(url, s):
    # 26/10/2026 — TROIS ESSAIS. Un seul refus passager de StockAnalysis faisait
    # perdre une liste entiere (nasdaq au premier passage, nyse au second ce
    # jour-la) ; la purge des cours perimes effacait ensuite 1 645 cours
    # americains valides. Pause croissante : 3 s puis 8 s.
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    derniere = None
    for essai in range(3):
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                return r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            derniere = e
            if e.code == 404:          # page au-dela de la fin : rien a retenter
                break
            if essai < 2:
                time.sleep(3 if essai == 0 else 8)
        except Exception as e:
            derniere = e
            if essai < 2:
                time.sleep(3 if essai == 0 else 8)
    s.erreur("liste_sa", f"{type(derniere).__name__} {url[-30:]}")
    return None


PAGINATIONS = ["?p={n}", "?page={n}", "?r=500&p={n}"]
PAGES_MAX = 12


# Les listes americaines lient en /stocks/AAPL/, les internationales en
# /quote/epa/MC/. Chercher un seul format faisait conclure a « page unique
# (4 symboles) » sur toutes les places europeennes — quatre liens residuels
# de menu — et plafonnait Paris, Xetra, Milan, Vienne, Londres et Tokyo a
# 500 valeurs chacune.
_LIENS = re.compile(r"/(?:stocks|quote/[a-z]+)/([A-Za-z0-9.\-]+)/")


def symboles(html):
    return set(m.upper() for m in _LIENS.findall(html or ""))


def pages_liste(chemin, s):
    """Rend la liste des pages HTML d'une cotation, pagination COMPRISE.

    🔴 DEFAUT CORRIGE ICI. La lecture ne prenait que la premiere page, et
    StockAnalysis en sert 500 lignes. Deux cotations ont rendu exactement 500
    — un nombre rond qui n'arrive jamais par hasard sur un marche de 2 800
    valeurs. Resultat : 1 242 cours pour 710 societes a servir, 409 absentes,
    et un canari rouge qui avait parfaitement raison.

    LE PARAMETRE DE PAGINATION N'EST PAS SUPPOSE, IL EST DECOUVERT. Trois
    formes d'URL sont essayees sur la page 2 ; on garde celle qui ramene des
    symboles NOUVEAUX, et on l'annonce dans le log. Coder en dur une forme non
    observee reviendrait a remplacer une panne bruyante par une panne muette :
    la page 2 repondrait 200 en reservant la page 1, et le total paraitrait
    plausible tout en restant tronque. D'ou le test sur la NOUVEAUTE des
    symboles, et non sur le code HTTP.
    """
    base = f"https://stockanalysis.com/list/{chemin}/"
    p1 = lire_liste(base, s)
    if not p1:
        return []
    pages, vus = [p1], symboles(p1)
    forme = None

    for cand in PAGINATIONS:
        essai = lire_liste(base + cand.format(n=2), s)
        if not essai:
            continue
        neufs = symboles(essai) - vus
        if len(neufs) >= 20:
            forme, pages, vus = cand, pages + [essai], vus | neufs
            print(f"  {chemin} : pagination « {cand} » — {len(neufs)} symboles neufs en page 2")
            break

    if forme is None:
        print(f"  {chemin} : page unique ({len(vus)} symboles) — aucune pagination detectee")
        s.compte("liste_page_unique")
        return pages

    n = 3
    while n <= PAGES_MAX:
        h = lire_liste(base + forme.format(n=n), s)
        if not h:
            break
        neufs = symboles(h) - vus
        if not neufs:
            break
        pages.append(h); vus |= neufs; n += 1
        time.sleep(0.6)
    print(f"  {chemin} : {len(pages)} page(s), {len(vus)} symboles distincts")
    return pages


# ---- COURS AMERICAINS : API DE L'ECRAN NASDAQ (27/10/2026) -----------------
# Le 26/10, StockAnalysis a cesse de servir ses listes americaines en entier
# (pagination incoherente, 404 au-dela de quelques pages) : 1 664 societes sur
# 6 027 sans cours. Mesure depuis GitHub (diag_sources.py) : l'API de l'ecran
# de Nasdaq Inc. rend en UNE requete de 2 Mo et 3 s les 6 938 actions cotees
# au NYSE, au Nasdaq et au NYSE American, chacune avec son dernier cours et sa
# capitalisation. C'est l'operateur de marche lui-meme : la source la plus
# complete et la plus stable disponible sans abonnement. Elle devient la
# source PRIMAIRE des places americaines ; StockAnalysis la complete (et reste
# primaire hors des Etats-Unis). Les deux sont RECOUPEES sur les societes
# communes : un ecart median au-dela de 5 % signale une erreur d'unite ou de
# symbole avant qu'elle n'entre dans une valorisation.
NASDAQ_API = "https://api.nasdaq.com/api/screener/stocks?tableonly=true&download=true"
NASDAQ_ENTETES = {"Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9",
                  "Origin": "https://www.nasdaq.com", "Referer": "https://www.nasdaq.com/"}


def nombre(txt):
    try:
        v = float(str(txt).replace("$", "").replace(",", "").strip())
        return v if v > 0 else None
    except (TypeError, ValueError):
        return None


def lire_nasdaq(rows):
    """{ticker: (cours, capitalisation)} depuis les lignes de l'API.
    Classes d'actions : « BRK/B » devient « BRK-B », comme dans la base.
    Preferentielles et droits (« ^ ») ignores : ils ne sont pas des cibles."""
    out = {}
    for r in rows or []:
        sym = str(r.get("symbol") or "").strip().upper()
        if not sym or "^" in sym or " " in sym:
            continue
        px = nombre(r.get("lastsale"))
        if px is None:
            continue
        out[sym.replace("/", "-").replace(".", "-")] = (px, nombre(r.get("marketCap")))
    return out


def cours_nasdaq(s):
    req = urllib.request.Request(NASDAQ_API, headers=dict(NASDAQ_ENTETES, **{"User-Agent": UA}))
    for essai in range(3):
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                j = json.loads(r.read().decode("utf-8", "replace"))
            out = lire_nasdaq(((j.get("data") or {}).get("rows")) or [])
            print(f"  nasdaq (API ecran) : {len(out)} cours americains")
            return out
        except Exception as e:
            s.erreur("nasdaq_api", f"{type(e).__name__} {str(e)[:80]}")
            if essai < 2:
                time.sleep(5 * (essai + 1))
    return {}


def recouper(a, b, seuil=0.05):
    """Ecart relatif entre deux sources sur les symboles communs :
    (n communs, ecart median, part au-dela du seuil)."""
    ec = sorted(abs(a[k][0] - b[k][0]) / b[k][0] for k in set(a) & set(b) if b[k][0])
    if not ec:
        return 0, None, None
    return len(ec), ec[len(ec) // 2], sum(1 for e in ec if e > seuil) / len(ec)


PURGE_JOURS = 10
SOURCES = {}

# Listes non lues au dernier passage : (chemin, suffixe). Une place dont UNE
# liste manque n'est pas « lue » — voir la purge des cours perimes.
LISTES_KO = []
# Pages et cours lus par liste au dernier passage : ecrits dans la base, pour
# qu'une couverture qui s'effondre se lise sans le journal GitHub.
LISTES_N = {}


def places_faibles(cibles, cotees, mini=20, seuil=0.7):
    """[(suffixe, couverture)] des places d'au moins `mini` cibles cotees sous `seuil`."""
    suff = lambda t: ("." + t.rsplit(".", 1)[1]) if "." in t else ""
    par = {}
    for t in cibles:
        n = par.setdefault(suff(t), [0, 0])
        n[0] += 1
        n[1] += t in cotees
    return sorted((p, ok / n) for p, (n, ok) in par.items() if n >= mini and ok / n < seuil)


# 02/12/2026 — LES LISTES AMERICAINES DE STOCKANALYSIS NE SONT PLUS LUES QUAND
# LA PRE-COTATION DU SERVEUR A DEJA COTE LES ETATS-UNIS. Depuis le 10/11 elles
# rendent entre 0 et 100 % de leurs cours selon les jours (« nyse-stocks :
# 4 pages, 0 cours » le 01/12), alors que l'API Nasdaq, appelee depuis
# Cloudflare a 15 h 27 UTC, cote 2 726 americaines sur 2 760 chaque jour.
# Douze pages et leurs reprises pour un doublon degrade : c'est autant de
# requetes en moins chez StockAnalysis, qui reste la SEULE source directe des
# 3 250 cours internationaux — on menage la source dont on depend vraiment.
# Sous 90 % de couverture du jour (pre-cotation tombee), les listes US
# reviennent automatiquement.
SEUIL_PRECOTE_US = 0.90


def lire_listes_us(cibles_us, frais_us, seuil=SEUIL_PRECOTE_US):
    """True s'il faut lire les listes US de StockAnalysis : la pre-cotation du
    jour couvre moins de `seuil` des cibles americaines."""
    if not cibles_us:
        return False
    return len(set(frais_us) & set(cibles_us)) / len(cibles_us) < seuil


def cours_depuis_listes(s, avec_us=True):
    """Rend {ticker: (cours, capitalisation)} pour tout le panel americain.

    CE QUE CETTE VOIE NE DONNE PAS : l'historique mensuel, donc le multiple
    median propre au titre. `per_median` et `ecart_multiple` restent nuls.
    Ce n'est pas une perte seche : ce critere etait CIRCULAIRE — il compare le
    multiple courant a la mediane du titre, c'est-a-dire la quantite meme
    qu'emploie la brique de multiple de l'ancrage propre. Trier dessus
    revenait a selectionner les societes dont l'ancrage sortirait haut par
    construction, quelle que soit leur valeur reelle.
    """
    out = {}
    LISTES_KO.clear()
    for chemin, suffixe in ([(c, "") for c in LISTES_US] if avec_us else []) + LISTES_INTL:
        pages = pages_liste(chemin, s)
        if not pages:
            LISTES_KO.append((chemin, suffixe))
            continue
        html = "".join(pages)
        ent = [re.sub(r"<[^>]+>", " ", h).strip().lower()
               for h in re.findall(r"<th[^>]*>(.*?)</th>", html, re.S)]
        i_sym = next((i for i, l in enumerate(ent) if "symbol" in l), None)
        i_cap = next((i for i, l in enumerate(ent) if "market cap" in l), None)
        i_px = next((i for i, l in enumerate(ent)
                     if l.strip() in ("price", "stock price")), None)
        if i_sym is None or i_px is None:
            s.erreur("entetes_liste", f"{chemin} : {ent[:6]}")
            LISTES_KO.append((chemin, suffixe))
            continue
        n = 0
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
            c = [re.sub(r"<[^>]+>", " ", x).strip()
                 for x in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
            if len(c) <= max(i_sym, i_px):
                continue
            try:
                px = float(c[i_px].replace(",", "").replace("$", "").strip())
            except ValueError:
                continue
            cap = None
            if i_cap is not None and i_cap < len(c):
                m = re.match(r"^[^\d]*([\d.,]+)\s*([TBMK])?", c[i_cap])
                if m:
                    cap = float(m.group(1).replace(",", "")) * {
                        "T": 1e12, "B": 1e9, "M": 1e6, "K": 1e3}.get(
                        (m.group(2) or "").upper(), 1)
            # Le ticker de la base porte le suffixe de sa place ; le point
            # d'une classe d'actions devient un tiret, comme partout ailleurs.
            # Point final retire (Londres : « BA. ») — voir univers_intl.
            out[c[i_sym].upper().rstrip(".").replace(".", "-") + suffixe] = (px, cap)
            n += 1
        LISTES_N[chemin] = {"pages": len(pages), "cours": n}
        print(f"  {chemin}{' ' + suffixe if suffixe else ''} : {n} cours")
        s.compte("cours_lus", n)
        time.sleep(0.8)
    return out


def close_proche(serie, iso):
    """Cloture mensuelle la plus proche d'une date ISO."""
    if not serie or not iso:
        return None
    try:
        cible = time.mktime(time.strptime(iso[:10], "%Y-%m-%d"))
    except ValueError:
        return None
    best, ecart = None, None
    for t, c in serie:
        e = abs(t - cible)
        if ecart is None or e < ecart:
            best, ecart = c, e
    # Au-dela de 75 jours, le cours ne decrit plus la cloture visee.
    return best if (ecart is not None and ecart < 75 * 86400) else None


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--tranche", type=int, default=0, help="0 = toutes")
    ap.add_argument("--nb-tranches", type=int, default=1)
    ap.add_argument("--test-reseau", action="store_true",
                    help="trois requetes Yahoo, codes HTTP bruts, aucune ecriture")
    a = ap.parse_args()
    s = Sonde("incr6_prix")
    if a.test_reseau:
        print("TEST RESEAU — aucune ecriture\n")
        for sym in ("AAPL", "MSFT", "MC.PA"):
            u = CHART.format(sym=sym)
            req = urllib.request.Request(u, headers={"User-Agent": UA,
                                                     "Accept": "application/json"})
            t0 = time.time()
            try:
                with urllib.request.urlopen(req, timeout=20) as r:
                    corps = r.read(400).decode("utf-8", "replace")
                print(f"  {sym:7} HTTP {r.status} en {time.time()-t0:.1f}s")
                print(f"          debut du corps : {corps[:120]}")
            except urllib.error.HTTPError as e:
                detail = e.read()[:200].decode("utf-8", "replace")
                print(f"  {sym:7} HTTP {e.code} en {time.time()-t0:.1f}s — {detail}")
            except Exception as e:
                print(f"  {sym:7} {type(e).__name__} en {time.time()-t0:.1f}s — {str(e)[:120]}")
            time.sleep(1)
        print("\n429 = debit limite, une pause plus longue suffit.")
        print("401 ou 403 = acces refuse aux adresses GitHub : il faudra passer")
        print("par le worker Cloudflare ou par StockAnalysis.")
        return

    try:
        import hashlib
        _b = open(__file__, "rb").read()
        print(f"empreinte {hashlib.sha256(_b).hexdigest()[:8]} · "
              f"{_b.count(chr(10).encode()) + 1} lignes")
    except OSError:
        print("empreinte indisponible")
    print(f"incr6_prix v16 (cours seuls) — Run {RUN_TS}"
          + (f" — tranche {a.tranche}/{a.nb_tranches}" if a.tranche else ""))

    migrer("metriques", {"maj_cours": "TEXT"})

    # ---- cibles -------------------------------------------------------------
    # TOUTES LES NON-EXCLUES (audit M5). Seules les societes a ROIC >= 10 %
    # recevaient un cours : le preset `decote`, annonce « sans filtre de
    # qualite », ne voyait donc que 1 253 societes sur 3 560. Le tri par
    # qualite appartient au crible, pas a la collecte des cours.
    cibles = [l["ticker"] for l in d1(
        "SELECT ticker FROM metriques WHERE exclusion IS NULL ORDER BY roic_median DESC"
    )[0]["results"]]
    print(f"\n{len(cibles)} societes non exclues")
    if a.tranche:
        # Repartition par modulo : chaque tranche recoit un echantillon
        # comparable, la ou un decoupage par bloc donnerait a la premiere
        # toutes les grosses capitalisations et fausserait les comparaisons.
        cibles = [t for i, t in enumerate(cibles) if i % a.nb_tranches == a.tranche - 1]
        print(f"  tranche {a.tranche} : {len(cibles)} societes")
    if not cibles:
        journal("PANNE", f"incr6_prix_t{a.tranche}", 0, "ROUGE", "aucune cible")
        sys.exit(1)

    # ---- nombre d'actions du dernier exercice : repli de capitalisation ----
    # Lecture CIBLEE par l'index (ticker, exercice) : la pagination par OFFSET
    # relisait toute la table pour n'en garder qu'une tranche (11/10/2026).
    vise = sorted(set(cibles))
    actions_der = {}
    for i in range(0, len(vise), 90):
        lot = vise[i:i + 90]
        # Source « sec » (increment 15) exclue : elle compte des actions ORDINAIRES,
        # le cours est celui du certificat (un pour cinq chez TSMC).
        r = d1("SELECT ticker, exercice, shares FROM comptes2 WHERE COALESCE(source, '') <> 'sec' AND ticker IN ("
               + ", ".join("?" * len(lot)) + ") ORDER BY ticker, exercice", lot
               )[0]["results"]
        for l in r:
            if l.get("shares"):
                actions_der[l["ticker"]] = l["shares"]     # ordre croissant : le dernier gagne

    # ---- cotations, depuis les listes ---------------------------------------
    s.phase("cotations")
    jour0 = time.strftime("%Y-%m-%dT00:00:00Z", time.gmtime())
    cibles_us = [t for t in cibles if "." not in t]
    frais_us = []
    for i in range(0, len(cibles_us), 90):
        lot = cibles_us[i:i + 90]
        frais_us += [l["ticker"] for l in d1(
            "SELECT ticker FROM metriques WHERE ticker IN (" + ", ".join("?" * len(lot))
            + ") AND maj_cours >= ?", lot + [jour0])[0]["results"]]
    avec_us = lire_listes_us(cibles_us, frais_us)
    couv_pre = len(frais_us) / max(1, len(cibles_us))
    SOURCES["precote_us"] = round(couv_pre, 3)
    if not avec_us:
        print(f"  listes US non lues : pre-cotation du serveur {couv_pre:.0%} des americaines")
        s.compte("listes_us_epargnees")
    table = cours_depuis_listes(s, avec_us)
    sa_us = {k: v for k, v in table.items() if "." not in k}
    # 02/12/2026 — L'API Nasdaq refuse GitHub (403) a chaque passage depuis le
    # 11/11 ; le serveur l'appelle depuis Cloudflare (pre-cotation). L'appel
    # d'ici n'est plus tente que sur demande (NASDAQ_GITHUB=1).
    nq = cours_nasdaq(s) if os.environ.get("NASDAQ_GITHUB") == "1" else {}
    couv_nq = sum(1 for t in cibles_us if t.upper() in nq) / max(1, len(cibles_us))
    n_com, ecart_med, part_ecart = recouper(nq, sa_us)
    # 27/10/2026 — LA REFERENCE EST LA VEILLE, PAS STOCKANALYSIS. StockAnalysis
    # se degrade (NYSE : 0 cours le 27/10) ; s'il servait des prix faux, il
    # ferait ecarter la bonne source. Les cours deja en base (passage
    # precedent) sont la reference de bon sens : une erreur d'unite ou de
    # symbole s'y voit en dizaines de %, un jour de marche en quelques %.
    veille = {}
    for i in range(0, len(cibles_us), 90):
        lot = cibles_us[i:i + 90]
        for l in d1("SELECT ticker, cours FROM metriques WHERE cours IS NOT NULL AND ticker IN ("
                    + ", ".join("?" * len(lot)) + ")", lot)[0]["results"]:
            veille[l["ticker"]] = (l["cours"], None)
    n_v, ecart_v, part_v = recouper(nq, veille)
    SOURCES.update({"communs_veille": n_v, "ecart_median_veille": None if ecart_v is None else round(ecart_v, 4),
                    "part_ecart_veille_10pc": None if part_v is None else round(part_v, 3)})
    ref = ecart_v if n_v >= 100 else ecart_med
    SOURCES.update({"nasdaq": len(nq), "stockanalysis_us": len(sa_us),
                    "couverture_us_nasdaq": round(couv_nq, 3), "communs": n_com,
                    "ecart_median": None if ecart_med is None else round(ecart_med, 4),
                    "part_ecart_5pc": None if part_ecart is None else round(part_ecart, 3)})
    # Seuil a 5 % (27/10/2026) : les deux sources ne relevent pas leurs cours
    # a la meme heure (1 % d'ecart median le 26/10, davantage un jour agite) ;
    # une erreur d'unite ou de symbole, elle, se compte en dizaines de %.
    if couv_nq >= 0.5 and (ref is None or ref <= 0.05):
        # Nasdaq primaire aux Etats-Unis ; la capitalisation de StockAnalysis
        # ne comble que l'absence de celle de Nasdaq.
        for k, (px, cap) in nq.items():
            cap_sa = table.get(k, (None, None))[1]
            table[k] = (px, cap or cap_sa)
        print(f"  Nasdaq primaire : couverture americaine {couv_nq:.0%}, ecart median "
              f"{0 if ecart_v is None else ecart_v:.2%} avec la veille ({n_v}), "
              f"{0 if ecart_med is None else ecart_med:.2%} avec StockAnalysis ({n_com})")
    elif not nq:
        SOURCES["nasdaq"] = "serveur"   # cote par la pre-cotation Cloudflare
    else:
        s.erreur("nasdaq_ecarte", f"couverture {couv_nq:.0%}, ecart median {ref} (veille {ecart_v}, StockAnalysis {ecart_med})")
        SOURCES["nasdaq_ecarte"] = True
        print(f"  Nasdaq ECARTE (couverture {couv_nq:.0%}, ecart median {ecart_med}) : "
              f"StockAnalysis seul aux Etats-Unis")
    print(f"  {len(table)} cours disponibles")
    intl = sum(1 for k in table if "." in k)
    print(f"    dont {intl} hors des Etats-Unis")

    # ---- REPLI PAR TICKER, POUR CE QUE LES LISTES N'ONT PAS SERVI -----------
    # Il ne se declenche que sur le manquant. COUPE-CIRCUIT : Yahoo refuse les
    # adresses GitHub (429 immediat) ; sans lui, chaque manquant coutait trente
    # secondes de reprises, et l'etendue des cibles a toutes les non-exclues
    # aurait porte le passage a plusieurs heures.
    frais_set = set(frais_us)
    manquants = [t for t in cibles if t not in table and t not in frais_set]
    if manquants:
        print(f"  repli par ticker sur {len(manquants)} manquant(s)")
        rattrapes = echecs_suite = 0
        for i, t in enumerate(manquants):
            c = chart(t)
            if c:
                table[t] = (c[0], None)   # capitalisation non servie par cette voie
                rattrapes += 1
                echecs_suite = 0
            else:
                echecs_suite += 1
                if echecs_suite >= 10 and not rattrapes:
                    print("  repli interrompu : dix echecs d'affilee, source refusee")
                    s.compte("repli_interrompu")
                    break
            time.sleep(1.0 if i % 25 == 24 else 0.15)
        print(f"  {rattrapes} rattrape(s)")
        s.compte("rattrapes_yahoo", rattrapes)

    maj, echecs, perimes = [], 0, []
    cours_canari = (table.get(CANARI_TICKER) or (None,))[0]
    for t in cibles:
        px = table.get(t.upper())
        if not px or not px[0]:
            echecs += 1
            s.erreur("sans_cours", t)
            perimes.append(t)
            continue
        cours, capi_liste = px
        actions = actions_der.get(t)
        # CONTROLE D'UNITE SUR LE NOMBRE D'ACTIONS — il ne sert plus qu'au
        # repli de capitalisation : tous les ratios de prix se calculent
        # desormais sur la capitalisation, a l'etage valorisation.
        if actions and capi_liste and cours:
            rapport = (cours * actions) / capi_liste
            if rapport > 5 or rapport < 0.2:
                s.compte("actions_invalidees")
                actions = None
        capi = capi_liste or (cours * actions if actions else None)
        maj.append((t, cours, capi))

    print(f"  {len(maj)} cotations exploitables, {echecs} echecs")

    # 22/11/2026 — Les cours du jour DEJA ECRITS par le serveur (pre-cotation
    # US de 15 h 27 depuis Cloudflare) se comptent AVANT le canari : le
    # dimanche 22/11, les listes US n'ont pas repondu a GitHub, AAPL manquait
    # a CE passage alors que son cours du jour etait en base — PANNE a tort,
    # et la valorisation du jour sautee derriere elle.
    # 17/11/2026 — PRE-COTATION DU SERVEUR. Depuis le 11/11 l'API Nasdaq refuse
    # les machines de GitHub ; le serveur (Cloudflare) cote les americaines a
    # 15 h 27 UTC, avant cette chaine. Un cours ecrit aujourd'hui par lui est
    # un cours du jour : il compte dans la couverture, il n'est pas une panne.
    frais = []
    for i in range(0, len(perimes), 90):
        lot = perimes[i:i + 90]
        r = d1("SELECT ticker FROM metriques WHERE ticker IN (" + ", ".join("?" * len(lot)) + ") AND maj_cours >= ?", lot + [jour0])
        frais += [l["ticker"] for l in r[0]["results"]]
    if frais:
        print(f"  {len(frais)} cours du jour deja servis par le serveur (pre-cotation)")
        s.compte("cours_serveur_du_jour", len(frais))

    # ---- canari -------------------------------------------------------------
    if a.tranche and CANARI_TICKER not in cibles:
        cours_canari = CANARI_COURS_MIN + 1   # le temoin n'est pas dans cette tranche
    if (cours_canari is None or cours_canari < CANARI_COURS_MIN) and CANARI_TICKER in frais:
        cours_canari = CANARI_COURS_MIN + 1   # cours du jour servi par le serveur
    # 02/12/2026 — passage parti AVANT la pre-cotation du jour (schedule GitHub
    # en retard : 06 h 55 le 01/12) : le cours du temoin ecrit par la
    # pre-cotation de la veille, de moins de 26 h, prouve que la chaine vit.
    if (cours_canari is None or cours_canari < CANARI_COURS_MIN) and CANARI_TICKER in cibles:
        veille_t = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 26 * 3600))
        r = d1("SELECT cours FROM metriques WHERE ticker = ? AND maj_cours >= ?", [CANARI_TICKER, veille_t])[0]["results"]
        if r and (r[0].get("cours") or 0) >= CANARI_COURS_MIN:
            cours_canari = r[0]["cours"]
            s.compte("canari_veille")
    if cours_canari is None or cours_canari < CANARI_COURS_MIN or \
       len(maj) + len(frais) < 0.35 * len(cibles):
        msg = (f"canari rouge : {CANARI_TICKER} = {cours_canari}, "
               f"{len(maj)}/{len(cibles)} cotations")
        print("PANNE : " + msg)
        r = s.afficher()
        # 26/10/2026 — la CAUSE va dans la base, pas seulement dans le journal
        # GitHub (illisible depuis le serveur) : listes refusees et exemple
        # d'erreur par categorie. Sans elle, « canari rouge » ne dit pas
        # quelle liste StockAnalysis a manque, ni pourquoi.
        if LISTES_KO:
            msg += " · listes illisibles : " + ", ".join(c for c, _ in LISTES_KO)
        journal("PANNE", f"incr6_prix_t{a.tranche}", 0, "ROUGE", msg,
                {"listes_ko": [c for c, _ in LISTES_KO], "erreurs": r.get("erreurs", {}),
                 "compteurs": r.get("compteurs", {})})
        sys.exit(1)

    # ---- ecriture, par lots (UPSERT : seules ces colonnes sont touchees) -----
    s.phase("ecriture")
    for i in range(0, len(maj), 30):
        lot = maj[i:i + 30]
        d1("INSERT INTO metriques (ticker, cours, maj_cours) VALUES "
           + ", ".join("(?, ?, ?)" for _ in lot)
           + " ON CONFLICT(ticker) DO UPDATE SET cours = excluded.cours, "
             "maj_cours = excluded.maj_cours",
           [x for t, c, _ in lot for x in (t, c, RUN_TS)])
        lot_c = [(t, k) for t, _, k in lot if k]
        if lot_c:
            d1("INSERT INTO societe (ticker, capitalisation) VALUES "
               + ", ".join("(?, ?)" for _ in lot_c)
               + " ON CONFLICT(ticker) DO UPDATE SET capitalisation = excluded.capitalisation",
               [x for t, k in lot_c for x in (t, k)])
    ecrites = len(maj)
    print(f"  ecrit {ecrites}")

    # ---- cours perimes -------------------------------------------------------
    # Une societe radiee gardait son dernier cours, et avec lui une decote qui
    # n'existe plus. Garde : seulement si la liste de SA place a ete lue.
    # 27/10/2026 — UN COURS N'EST EFFACE QU'APRES 10 JOURS SANS AUCUNE SOURCE.
    # Un passage partiel (liste refusee, source tronquee) ne detruit plus rien :
    # le dernier cours connu reste, date par `maj_cours`, et la sante du
    # screener signale la couverture. Une societe radiee disparait de toutes
    # les sources ; au dixieme jour sans cours, elle perd le sien.
    limite = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - PURGE_JOURS * 86400))
    purges = []
    for i in range(0, len(perimes), 90):
        lot = perimes[i:i + 90]
        r = d1("SELECT ticker FROM metriques WHERE cours IS NOT NULL AND ticker IN ("
               + ", ".join("?" * len(lot)) + ") AND (maj_cours IS NULL OR maj_cours < ?)", lot + [limite])
        purges += [l["ticker"] for l in r[0]["results"]]
    epargnes = len(perimes) - len(purges)
    if epargnes:
        print(f"  {epargnes} cours conserves (absents de ce passage depuis moins de {PURGE_JOURS} jours)")
        s.compte("cours_epargnes", epargnes)
    if purges:
        print(f"  {len(purges)} cours perime(s) efface(s) : {' '.join(purges[:8])}")
        s.compte("cours_perimes", len(purges))

    s.afficher()
    ko_txt = f" · listes illisibles : {', '.join(c for c, _ in LISTES_KO)}" if LISTES_KO else ""
    if frais:
        ko_txt += f" · {len(frais)} cours du jour servis par le serveur"
    # 27/10/2026 — COUVERTURE PAR PLACE. Le total cache une place qui tombe :
    # Paris entier sans cours ne retire que 2,6 % du panel. Toute place d'au
    # moins 20 cibles cotee a moins de 70 % ce passage est nommee dans le
    # message, que la sante du serveur lit.
    faibles = places_faibles(cibles, {t for t, _, _ in maj} | set(frais))
    if faibles:
        ko_txt += " · places sous 70 % : " + ", ".join(f"{p or 'US'} {c:.0%}" for p, c in faibles)
    journal("OK", f"incr6_prix_t{a.tranche}", ecrites, "VERT",
            f"{ecrites} cotations, {echecs} sans cours{ko_txt}",
            {"cibles": len(cibles), "ecrites": ecrites, "echecs": echecs,
             "listes_ko": [c for c, _ in LISTES_KO], "epargnes": epargnes,
             "listes_us": {c: LISTES_N.get(c) for c in LISTES_US}, "sources": SOURCES,
             "erreurs": s.resume().get("erreurs", {})})
    print("OK")


if __name__ == "__main__":
    main()
