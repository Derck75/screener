#!/usr/bin/env python3
"""
INCREMENT 17 — P/FV PUBLIE PAR VANECK -> table `vaneck_pfv`.

POURQUOI. incr2 lit la COMPOSITION des fonds a moat, pas le rapport cours sur
juste valeur (P/FV) de Morningstar, ni la raison d'une sortie. VanEck publie
les deux chaque trimestre, dans un PDF par fonds. C'est la seule source
permise : le site de Morningstar n'est jamais lu.

CE QUI EST GARDE. Une ligne par societe, fonds et date de P/FV, sans jamais
ecraser un trimestre passe : c'est la VARIATION qui informe.
  statut  present | ajouté | en attente (dix prochains) | retiré
  motif   moat | P/FV | momentum | pays | autre (retrait seulement)

A NE PAS CONFONDRE.
  - Un retrait pour P/FV veut dire « trop chere », pas « moat perdu ».
  - SMOT melange Wide et Narrow : le moat est lu ligne a ligne.
  - Chaque PDF ne couvre qu'UNE MOITIE de l'indice (l'autre trois mois plus
    tard) : une absence ne prouve rien.

SURETE. Rien n'est ecrit pour un fonds dont le PDF ne se lit pas exactement :
lignes numerotees sans trou, P/FV plausibles, un motif par retrait. Une mise
en page changee donne un echec visible, jamais des chiffres decales.

COUT. Quatre PDF par semaine, environ 350 ecritures par TRIMESTRE.
"""

import os
import re
import subprocess
import sys
import time
import unicodedata

import requests

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from commun import d1, journal, sonde, budget  # noqa: E402

BASE = "https://www.vaneck.com/us/en/investments/"
FONDS = {  # adresse, taille du sous-portefeuille, moat garanti par la regle de l'indice
    "MOAT": ("morningstar-wide-moat-etf-moat/moat-reconstitution.pdf", 40, "Wide"),
    "MOTI": ("morningstar-international-moat-etf-moti/moti-reconstitution.pdf", 40, "Wide"),
    "SMOT": ("morningstar-smid-moat-etf-smot/smot-reconstitution.pdf", 75, None),
    "MOTG": ("morningstar-global-wide-moat-etf-motg/motg-reconstitution.pdf", 50, "Wide"),
}
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
PAYS = {
    "United States": [""], "Netherlands": [".AS"], "Germany": [".DE"], "France": [".PA"],
    "United Kingdom": [".L"], "Switzerland": [".SW"], "Sweden": [".ST"], "Denmark": [".CO"],
    "Norway": [".OL"], "Finland": [".HE"], "Spain": [".MC"], "Italy": [".MI"], "Belgium": [".BR"],
    "Japan": [".T"], "Australia": [".AX"], "New Zealand": [".NZ"], "Canada": [".TO", ""],
    "Hong Kong": [".HK"], "China": [".HK", ".SZ", ".SS", ""], "Taiwan": [".TW"],
    "Singapore": [".SI"], "South Korea": [".KS"], "Brazil": [".SA"], "India": [".NS"],
    "Ireland": [".IR", ""], "Mexico": [".MX"], "South Africa": [".JO"],
}
MOIS = {m: i + 1 for i, m in enumerate(
    "January February March April May June July August September October November December".split())}

SCHEMA = ("CREATE TABLE IF NOT EXISTS vaneck_pfv (ticker TEXT, fonds TEXT, date_pfv TEXT, p_fv REAL, "
          "moat TEXT, statut TEXT, motif_retrait TEXT, lu_le TEXT, "
          "PRIMARY KEY (date_pfv, ticker, fonds)) WITHOUT ROWID")


class Illisible(Exception):
    """La mise en page n'est pas celle attendue."""


# --------------------------------------------------------------------------
# Lecture du texte (pdftotext -layout : les colonnes gardent leur position)
# --------------------------------------------------------------------------

def date_pfv(texte):
    m = re.search(r"Price/Fair\s+Value\s+as\s+of\s+([A-Z][a-z]+)\s+(\d{1,2}),\s+(\d{4})", texte)
    if not m or m.group(1) not in MOIS:
        raise Illisible("date du P/FV introuvable")
    return f"{m.group(3)}-{MOIS[m.group(1)]:02d}-{int(m.group(2)):02d}"


def sans_avoirs(texte):
    """Retire le tableau des avoirs : des poids de 1 a 3 % y passeraient pour des P/FV."""
    out, dedans = [], False
    for l in texte.replace("\f", "\n").split("\n"):
        if re.match(r"\s*Index Holdings", l):
            dedans = True
        elif re.match(r"\s*(Next 10|Added Index|Removed Index|Reconstituted Index|Risks and)", l):
            dedans = False
        if not dedans:
            out.append(l)
    return out


NUM = r"(?<!\S)(\d{1,3})\s+"
NOM = r"(\S(?:(?!\s{2}).)*?)\s+"            # un nom long n'est separe du symbole que par une espace
TK = r"([A-Z][A-Z/.\-]{0,6})"
US = re.compile(NUM + NOM + TK + r"\s{2,}(?:(Wide|Narrow|None)\s+)?(\d\.\d\d)(?!\d)(?:\s{2,}(\d\.\d\d)(?!\d)|\s{2,}([A-Z][A-Za-z/* ]+?)(?=\s{2,}|\s*$)|\s*$)")
ETR = re.compile(r"^\s*(\d{1,3})\s+(\S.*?)\s{2,}(?:([A-Z0-9][A-Z0-9.\-]*(?: [A-Z])?)\s{2,})?(" + "|".join(PAYS) +
                 r")\s{2,}([A-Z][A-Za-z ]+?)\s{2,}(\d\.\d\d)(?:\s{2,}(\S.*?))?\s*$")
COLONNES = [("moat", "Moat"), ("momentum", "Momentum"), ("P/FV", "Price"), ("pays", "Country"), ("autre", "Other")]
MOTIFS_ENTREE = ("P/FV", "Moat", "Momentum", "Other", "Country")


def motif_puce(entete, pos):
    """La puce appartient a la colonne d'en-tete la plus proche. `entete` : colonnes -> centre."""
    L = sorted((abs(c - pos), k) for k, c in entete.items())
    if not L or L[0][0] > 14 or (len(L) > 1 and L[1][0] - L[0][0] < 3):
        raise Illisible(f"puce en colonne {pos} sans en-tete proche ({entete})")
    return L[0][1]


def lire(fonds, texte):
    """Rend (date, lignes). Leve Illisible au moindre doute."""
    _, attendu, garanti = FONDS[fonds]
    date, L = date_pfv(texte), sans_avoirs(texte)
    presents, entrees, attente, retraits, entete = [], [], [], [], {}
    etranger = fonds in ("MOTI", "MOTG")
    zone, avant_puce = None, False
    for l in L:
        if "Failed Screen (Reason" in l:
            zone, entete, avant_puce = "retraits", {}, True
        if avant_puce and "•" not in l:      # en-tete, sur deux ou trois lignes
            debut = l.find("Failed Screen (Reason")
            # le nom et le pays precedent les colonnes de motif ; SMOT repete « Moat Rating », qui est bien un motif
            for k, mot in COLONNES:
                i = l.rfind(mot)
                if i >= 0 and debut < 0 and k not in entete:
                    if k == "pays" and not any(c < i for c in entete.values()) and l.count("Country") < 2 and "Name" in l:
                        continue             # « Country » du pays de la societe, pas le plafond par pays
                    entete[k] = i + len(mot) / 2
        if "•" in l:
            avant_puce = False
            pos = l.index("•")
            if l.count("•") != 1 or not entete:
                raise Illisible("puce sans en-tete, ou plusieurs puces : " + l.strip()[:80])
            g = l[:pos].rstrip()
            if etranger:
                m = re.search(NUM + r"(\S.*?)\s{2,}(" + "|".join(PAYS) + r")$", g)
            else:
                # la derniere numerotation de la ligne : a sa gauche peut tenir une ligne du portefeuille
                m = re.search(r"(?:^|\s{2,}|^\s+)(\d{1,3})\s{2,}((?:(?!\s{2}).)+?)\s{2,}" + TK + r"(?:\s+(?:Wide|Narrow))?$", g)
            if not m:
                raise Illisible("retrait illisible : " + l.strip()[:80])
            retraits.append(dict(n=int(m.group(1)), nom=m.group(2), pays=m.group(3) if etranger else "United States",
                                 tk=None if etranger else m.group(3), v=None, moat=None, motif=motif_puce(entete, pos)))
            if etranger:
                continue
            l = l[:m.start(1)]               # la moitie gauche porte encore une ligne du portefeuille
        if etranger:
            m = ETR.match(l)
            if not m:
                continue
            n, nom, tk, pays, _s, v, reste = m.groups()
            r = dict(n=int(n), nom=nom.rstrip("*"), pays=pays, tk=tk, v=float(v), moat=garanti)
            if reste and re.fullmatch(r"\d\.\d\d", reste):
                presents.append(r)
            elif reste and reste.startswith(MOTIFS_ENTREE):
                entrees.append(r)
            elif not reste:
                attente.append(r)
            else:
                raise Illisible("ligne inattendue : " + l.strip()[:80])
        else:
            for m in US.finditer(l):
                n, nom, tk, moat, v, poids, reste = m.groups()
                r = dict(n=int(n), nom=nom.rstrip("*"), pays="United States", tk=tk, v=float(v), moat=moat or garanti)
                if poids:
                    presents.append(r)
                elif reste and reste.startswith(MOTIFS_ENTREE):
                    entrees.append(r)
                elif not reste:
                    attente.append(r)
                else:
                    raise Illisible("ligne inattendue : " + m.group(0)[:80])

    def suite(nom, R, mini, maxi):
        ns = sorted(r["n"] for r in R)
        if ns != list(range(1, len(ns) + 1)) or not mini <= len(ns) <= maxi:
            raise Illisible(f"{nom} : {len(ns)} lignes, numeros {ns[:3]}…{ns[-3:]}")
    suite("portefeuille", presents, attendu - 5, attendu + 5)
    suite("entrees", entrees, 0, attendu)
    suite("en attente", attente, 0, 15)
    suite("retraits", retraits, 0, attendu)
    if len(presents) >= attendu and abs(len(entrees) - len(retraits)) > 5:
        raise Illisible(f"{len(entrees)} entrees pour {len(retraits)} retraits")
    for r in presents + entrees + attente:
        if not 0.1 <= r["v"] <= 2.5:
            raise Illisible(f"P/FV {r['v']} invraisemblable ({r['nom']})")
        if fonds == "SMOT" and r["moat"] not in ("Wide", "Narrow"):
            raise Illisible(f"moat absent ({r['nom']})")
    qui = lambda r: r["tk"] if not etranger else cle(r["nom"])  # les noms sont abreges d'un tableau a l'autre
    noms = {qui(r): r for r in presents}
    neufs = {qui(e) for e in entrees}
    if not neufs <= set(noms):
        raise Illisible("entrees absentes du portefeuille : " + ", ".join(sorted(neufs - set(noms))[:4]))
    out = [dict(r, statut="ajouté" if k in neufs else "présent", motif=None) for k, r in noms.items()]
    out += [dict(r, statut="en attente", motif=None) for r in attente if qui(r) not in noms]
    out += [dict(r, statut="retiré") for r in retraits]
    return date, out


# --------------------------------------------------------------------------
# Rapprochement avec notre base
# --------------------------------------------------------------------------

def mots(nom):
    s = unicodedata.normalize("NFD", nom.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.findall(r"[a-z0-9]+", s)


def cle(nom):
    return "".join(mots(nom))


def communs(a, b):
    """Nombre de mots communs depuis le debut du nom."""
    n = 0
    for x, y in zip(mots(a), mots(b)):
        if x != y:
            break
        n += 1
    return n


def candidats(r):
    tk = r["tk"]
    if not tk:
        return []
    if r["pays"] == "United States" or not tk:
        return [tk.replace("/", "-")]
    out = []
    for s in PAYS[r["pays"]]:
        if tk.isdigit():
            t = {".HK": [tk.zfill(4), tk], ".SZ": [tk.zfill(6)], ".SS": [tk.zfill(6)]}.get(s, [tk])
        else:
            t = [tk.replace(" ", "-"), tk.replace(" ", "")]
        out += [x + s for x in t]
    return out


def rapprocher(r, base):
    """Notre symbole, ou None. Un ticker local est verifie par le nom : « 2352 » est SF Holding a
    Shenzhen, pas la societe de Hong Kong qui porte ce numero."""
    for t in candidats(r):
        if t in base and (r["pays"] == "United States" or communs(r["nom"], base[t]) >= 1):
            return t
    if r["pays"] == "United States" and r["tk"]:
        return None
    S = [s for s in PAYS[r["pays"]] if s]
    # le nom seul : le meilleur recouvrement, a condition d'etre UNIQUE
    L = sorted(((communs(r["nom"], n), t) for t, n in base.items()
                if any(t.endswith(s) for s in S) or (r["pays"] == "United States" and "." not in t)), reverse=True)
    if not L or L[0][0] == 0 or (len(L) > 1 and L[1][0] == L[0][0]):
        return None
    if L[0][0] == 1 and len(mots(r["nom"])[0]) < 5:
        return None
    return L[0][1]


# --------------------------------------------------------------------------

def telecharger(url):
    for essai in range(3):
        try:
            r = requests.get(BASE + url, headers={"User-Agent": UA, "Accept": "application/pdf"}, timeout=60)
            if r.status_code == 200 and r.content[:4] == b"%PDF":
                return r.content
            motif = f"HTTP {r.status_code}, {len(r.content)} octets"
        except requests.RequestException as e:
            motif = type(e).__name__
        time.sleep(5 * (essai + 1))
    raise Illisible("telechargement refuse : " + motif)


def en_texte(pdf):
    p = subprocess.run(["pdftotext", "-layout", "-", "-"], input=pdf, capture_output=True, timeout=60)
    if p.returncode:
        raise Illisible("pdftotext : " + p.stderr.decode("utf-8", "replace")[:80])
    return p.stdout.decode("utf-8", "replace")


def ecrire(fonds, date, lignes, base, requete=d1):
    """Rend (ecrites, inconnues). Tout le fonds passe en une instruction, ou rien."""
    import json
    V, inconnues = {}, []
    for r in lignes:
        t = rapprocher(r, base)
        if t:
            V.setdefault(t, [t, fonds, date, r["v"], r["moat"], r["statut"], r["motif"]])
        else:
            inconnues.append(r["nom"])
    if V:
        requete("INSERT INTO vaneck_pfv (ticker, fonds, date_pfv, p_fv, moat, statut, motif_retrait, lu_le) SELECT "
                + ", ".join(f"json_extract(value, '$[{i}]')" for i in range(7))
                + ", ? FROM json_each(?) WHERE true ON CONFLICT DO NOTHING",
                [time.strftime("%Y-%m-%d", time.gmtime()), json.dumps(list(V.values()), ensure_ascii=False)])
    return len(V), inconnues


def main():
    essai = "--essai" in sys.argv            # lit et controle, n'ecrit rien
    s = sonde("incr17_pfv")
    s.phase("lecture")
    d1(SCHEMA)
    connus = {(x["fonds"], x["date_pfv"]) for x in d1("SELECT DISTINCT fonds, date_pfv FROM vaneck_pfv")[0]["results"]}
    lus, echecs = {}, []
    for f, (url, _, _) in FONDS.items():
        try:
            date, L = lire(f, en_texte(telecharger(url)))
        except (Illisible, OSError, subprocess.SubprocessError) as e:
            echecs.append(f"{f} : {e}")
            s.erreur("pdf " + f, e)
            continue
        neuf = (f, date) not in connus
        print(f"  {f} : {len(L)} lignes, P/FV au {date}{'' if neuf else ' (deja garde)'}")
        if neuf:
            lus[f] = (date, L)
    n = 0
    if lus and not essai:
        s.phase("ecriture")
        budget(sum(len(L) for _, L in lus.values()), "vaneck_pfv")
        base = {x["ticker"]: x["nom"] or "" for x in d1("SELECT ticker, nom FROM societe")[0]["results"]}
        for f, (date, L) in lus.items():
            k, inc = ecrire(f, date, L, base)
            n += k
            s.compte("hors base", len(inc))
            print(f"  {f} : {k} ecrites ; hors base ou ambigues : {', '.join(inc) or 'aucune'}")
            if k < 0.6 * len(L):
                echecs.append(f"{f} : {k} societes reconnues sur {len(L)}")
    s.ecrites = n
    if echecs:
        journal("PANNE", "incr17_pfv", n, "ROUGE", " ; ".join(echecs), s.afficher())
        print("ECHEC : " + " ; ".join(echecs))
        sys.exit(1)
    if n:
        journal("OK", "incr17_pfv", n, "VERT", f"{n} P/FV gardes", s.afficher())


if __name__ == "__main__":
    main()
