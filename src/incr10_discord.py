#!/usr/bin/env python3
"""
INCREMENT 10 — Notification Discord.

CE QUE CE SCRIPT PROTEGE. Le screener compte 291 candidates. Les envoyer
serait un deluge ; ne rien envoyer reviendrait a ne jamais consulter l'outil.
Quatre regles tiennent l'equilibre :

  1. AMORCAGE SILENCIEUX. Le premier passage n'envoie RIEN : il enregistre
     l'etat courant comme deja vu. Sans cela le premier message contiendrait
     291 lignes et le canal serait coupe le jour meme.
  2. LE DIFF, JAMAIS LA LISTE. Un screener quality-growth converge : les memes
     noms reviennent chaque semaine. Seules les ENTREES comptent.
  3. PLAFOND DUR de 5 noms par envoi. Au-dela, rien n'est actionnable : le
     cadre plafonne a 14 lignes et exige une decote.
  4. L'EXCEPTION EST RARE PAR CONSTRUCTION. Une alerte immediate qui se
     declenche souvent cesse d'etre une alerte.

CE QU'IL N'ENVOIE JAMAIS : de variation de cours, de societe deja signalee,
de drapeau d'hygiene seul. Et le statut reste WATCHLIST — le screener designe
ou regarder, il ne conclut pas.
"""

import re
import argparse
import json
import os
import sys
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from commun import d1, journal, sonde, migrer, RUN_TS  # noqa: E402
import datetime as _dt

WEBHOOK = os.environ.get("DISCORD_WEBHOOK", "")
PLAFOND_NOMS = int(os.environ.get("PLAFOND_NOMS", "5"))
LISTE_MAX = int(os.environ.get("LISTE_MAX", "60"))

# Candidate au sens de la notification hebdomadaire. Le critere de
# croissance est le SEUIL N du cadre (bande verte, ratio <= 0,80) : moteur du
# serveur (trois etages depuis w307 : cinq ans, fondu de cinq ans, terminal a
# RONIC = WACC ; noyau w319 depuis le 08/12/2026), au taux-obstacle de l'enveloppe
# (etage valorisation, audit C2) — jamais le point 2 de la note PRIX, que le
# cadre calcule au WACC et interdit de fusionner avec N. Volontairement plus
# exigeant que le preset `strict` du screener : on ne signale pas ce qu'on
# consulte, on signale ce qui merite qu'on s'arrete.
QUALITE = """
    m.exclusion IS NULL
    AND m.profil_type IN ('industriel', 'capitalistique', 'asset_light')
    AND (m.roic_median >= 15 OR (m.roic_organique >= 20 AND m.roic_median >= 12))
    AND COALESCE(m.capi_eur, 0) >= 300e6
    AND m.spread_median > 0 AND m.ca_cagr > 0 AND m.fcf_cagr > 0
    AND m.n_ex_roic_sup_seuil >= m.n_ex_total - 1
    AND (s.suivi_serveur IS NULL OR s.suivi_serveur = 0)
    AND m.croissance_implicite IS NOT NULL AND m.croissance_demontree IS NOT NULL
    AND COALESCE(m.bande_n, '') <> 'reserve'
"""
# RESERVE (§11 du cadre) : une croissance demontree portee par un FCF qui
# diverge du CA et de l'EBIT, ou partie d'une annee en creux, ne fonde aucun
# signal favorable. Mesure au premier passage : 45 % des bandes vertes.
# ACQUEREURS : le ROIC organique au-dessus de 20 % repeche Broadcom, TransDigm
# ou Schneider, mais le comptable doit rester au-dessus de 12 % — le cadre
# n'admet jamais l'organique SEUL : le prix paye reste depense. A 9 %, le
# plancher laissait passer Teleperformance a 9 % tout rond (audit M4).
# PLANCHER DE TAILLE COMMUN, en euros (audit M5) : l'univers americain n'en
# avait aucun — SPAC, trusts et micro-capitalisations entraient dans le crible.

# DEUX VOIES, parce que deux profils de cherte n'ont rien en commun.
# VOIE VALEUR : les profits actuels couvrent l'essentiel du prix.
VOIE_VALEUR = """
    (m.epv_sur_cours >= 0.60 AND m.croissance_demontree >= 4
     AND m.croissance_implicite <= 0.8 * m.croissance_demontree)
"""
# VOIE CROISSANCE : le seuil d'EPV a 60 % ecartait STRUCTURELLEMENT les
# compounders — 97 societes de qualite, dont Arista, Advantest ou Paycom, dont
# le prix exige moins de 60 % de la croissance deja realisee. Le cadre mesure
# la cherte d'un compounder par ce que suppose son prix, pas par sa valeur a
# croissance nulle. En contrepartie, la marge exigee est plus forte (60 % au
# lieu de 80 %), la croissance realisee d'au moins 8 % — le plus bas du 5 ans
# et de la fenetre longue —, et ni cyclique ni tresorerie envahissante.
VOIE_CROISSANCE = """
    (m.croissance_demontree >= 8
     AND m.croissance_implicite <= 0.6 * m.croissance_demontree
     AND COALESCE(m.part_tresorerie, 0) < 0.4
     AND (m.drapeaux IS NULL OR m.drapeaux NOT LIKE '%cyclique%'))
"""
CANDIDATE = QUALITE + " AND (" + VOIE_VALEUR + " OR " + VOIE_CROISSANCE + ")"

# PERSISTANCE DU ROIC — l'approximation la plus fidele du filtre dur du cadre
# (« ROIC > WACC sans decrochage »), bien plus discriminante que le score de
# moat proxy, que trois societes de qualite sur quatre saturent. Un seul
# exercice sous le seuil est tolere : le cadre admet d'ecarter une annee de
# recession generalisee, a condition de la nommer.
# CROISSANCE REALISEE D'AU MOINS 4 %. Sans plancher, le critere degenerait
# pres de zero : Thermador passait avec 0,8 % realise, Lifevantage avec 0,3 %.
# Des societes stagnantes, bon marche par rapport a leur propre stagnation —
# pas un profil quality growth. Ajouter une condition ne peut que RETIRER des
# candidates : aucune rafale a craindre.

# L'EXCEPTION a DEUX VOIES. La voie historique exige huit exercices et VanEck :
# toutes les europeennes n'ont que cinq exercices, elle etait donc
# structurellement AMERICAINE — alors que le PEA est l'enveloppe fiscale
# prioritaire. La voie PEA remplace VanEck par le score de moat maximal et
# huit exercices par une croissance realisee d'au moins 6 %, reste dans le
# domaine de validite, et refuse une tresorerie qui gonflerait les mesures.
# Sur l'etat du 22/09, aucune societe PEA ne la franchit : elle reste rare.
EXCEPTION = """
    AND m.drapeaux IS NULL AND m.roic_median >= 20
    AND (
      (m.epv_sur_cours >= 0.90 AND m.n_ex_total >= 8
       AND s.vaneck IS NOT NULL AND s.vaneck_sorti_le IS NULL)
      OR
      (s.eligible_pea = 1
       AND COALESCE(m.concordance, m.epv_sur_cours) BETWEEN 0.90 AND 1.0
       AND m.moat_propre = 'Wide'
       AND m.croissance_demontree >= 6
       AND COALESCE(m.part_tresorerie, 0) < 0.4)
    )
"""

# Relance : une societe deja signalee revient si son cours a baisse d'au
# moins 25 % depuis le dernier signalement.
BAISSE_RELANCE = 0.25

# Fraicheur attendue de chaque etape, en jours. Au-dela, le message
# hebdomadaire le dit : un screener qui tourne sur des donnees perimees ne doit
# pas ressembler a un screener sain.
FRAICHEUR = [("metriques", "incr5_metriques%", 2), ("cours", "incr6_prix%", 2),
             ("valorisation", "incr7_valorisation%", 2),
             ("profils hors US", "incr12_profil_intl%", 3),
             ("comptes US", "incr4_comptes%", 9), ("comptes hors US", "incr8_comptes_intl%", 2)]



def decouper(corps, taille=3800):
    """Coupe un corps en morceaux d'au plus `taille` caracteres, aux sauts de
    paragraphe puis de ligne : la liste exhaustive tronquee a 3 900 caracteres
    perdait sa fin sans le dire (audit M7)."""
    morceaux, cur = [], ""

    def ajouter(part, sep):
        nonlocal cur
        if cur and len(cur) + len(sep) + len(part) > taille:
            morceaux.append(cur)
            cur = ""
        cur = (cur + sep + part) if cur else part[:taille]

    for bloc in corps.split("\n\n"):
        if len(bloc) <= taille:
            ajouter(bloc, "\n\n")
        else:
            for i, lig in enumerate(bloc.split("\n")):
                ajouter(lig, "\n\n" if i == 0 else "\n")
    if cur:
        morceaux.append(cur)
    return morceaux


# Etapes dont le DERNIER passage est lu (canari). Motifs LIKE sur runs.etape.
ETAPES_SUIVIES = ["incr2_vaneck", "incr3_univers_us", "incr4_comptes%", "incr5_metriques",
                  "incr6_prix%", "incr7_valorisation", "incr8_comptes_intl%", "incr9_siege",
                  "incr11_secteur_intl", "incr12_profil_intl"]


DRAPEAU = {"cyclique": "Cyclique", "flux_atypique": "FCF atypique", "split": "Division d'actions", "marge_aberrante": "Marge à vérifier"}
SOCIETE = re.compile(r"[\s,]+(ltd|limited|plc|inc|corp|corporation|\(publ\)|sp[oó]lka akcyjna|s\.?a\.?|n\.?v\.?|ab)\.?(?=\s*(\(publ\))?$).*$", re.I)
MONNAIE = {"": "$", ".L": "p", ".T": "¥"}


def nom(c):
    return SOCIETE.sub("", str(c.get("nom") or c["ticker"])).strip()[:40]


def attention(c):
    """Les points d'attention d'une societe, en deux ou trois mots chacun."""
    n = c.get("n_ex_total") or 0
    l = [f"Historique {n} ans"] if n < 8 else []
    for x in str(c.get("fv_note") or "").split(", "):
        if x and x != "historique court":
            l.append(x[0].upper() + x[1:])
    l += [DRAPEAU.get(x, x.replace("_", " ").capitalize()) for x in str(c.get("drapeaux") or "").split(",") if x]
    if (c.get("part_tresorerie") or 0) >= 0.4:
        l.append(f"Trésorerie {round(100 * c['part_tresorerie'])} % du prix")
    return l


def fiche(c):
    """27/12/2026 — une societe telle que l'application la dessine : t = symbole,
    n = nom sans forme juridique, q = enveloppe et activite, c = cours, jv = juste valeur, d = decote en %
    (negative : surcote), p = cours / juste valeur, k = [icone, nom, valeur, dessous],
    m = moat [note, sur], w = points d'attention. Tout est calcule ici."""
    t = c["ticker"]
    place = "." + t.split(".")[-1] if "." in t else ""
    dev = MONNAIE.get(place) or DEVISE_PLACE.get(place, "€")
    prix = lambda x: (f"{x:,.0f}" if x >= 1000 else f"{x:,.2f}").replace(",", "\u202f").replace(".", ",") + "\u00a0" + dev
    pct = lambda x: "n.c." if x is None else ("−" if round(x) < 0 else "+" if round(x) > 0 else "") + f"{abs(round(x))} %"
    k, cours = c.get("fv_sur_cours"), c.get("cours")
    q = ["PEA" if c.get("eligible_pea") == 1 else "CTO", activite(c.get("secteur"))]
    q += ["Forte croissance"] if c.get("forte_croissance") == 1 else []
    q += ["VanEck"] if c.get("vaneck") else []
    f = {"t": t, "n": nom(c), "q": [x for x in q if x],
         "k": [["cr", "Payée", pct(c.get("croissance_implicite")), "croissance"],
               ["cr", "Réalisée", pct(c.get("croissance_demontree")), "croissance"],
               ["ro", "ROIC", "n.c." if c.get("roic_median") is None else f"{round(c['roic_median'])} %",
                f"> 9 %, {c.get('n_ex_roic_sup_seuil', '?')} ans sur {c.get('n_ex_total', '?')}"]],
         "m": [c.get("score_moat") or 0, c.get("score_moat_max") or 0], "w": attention(c)}
    if cours:
        f["c"] = prix(cours)
    if k and cours:
        f["jv"] = prix(cours * k)
    if k:
        f.update(d=round(100 * (1 - 1 / k)), p=round(min(1, 1 / k), 3))
    return f


def vue(cands, relances, quoi, total, retard=False):
    """La carte dessinee par l'application du portefeuille : s = une fiche par
    societe (vingt au plus), r = lignes [nom, valeur, ton, part de barre, symbole]."""
    lignes = []
    if len(cands) > 20:
        lignes.append(["Autres sociétés", str(len(cands) - 20)])
    if relances:
        lignes.append(["Moins chères qu'au signalement"])
        lignes += [[nom(c), f"−{round(100 * b)} %", "up", None, c["ticker"]] for c, b in relances]
    if retard:
        lignes += [["Données", "En retard ou en échec", "w"]]
    gl = "société" if len(cands) < 2 else "sociétés"
    return {"t": quoi, "g": str(len(cands)), "gl": gl if total is None else f"{gl}, sur {total} candidates",
            "s": [fiche(c) for c in cands[:20]], "r": lignes,
            "a": "À analyser avant d'acheter" if cands or relances else "Rien à faire"}


def deposer(titre, morceaux, couleur, ecran, carte=None):
    """Range le message dans la base : le serveur du portefeuille l'envoie dans
    l'heure (entre 8 h et 22 h) vers l'iPhone, ou vers Discord si aucun
    appareil n'est inscrit (tache `rappels`). `ecran` = la ligne courte de
    l'ecran verrouille. Rend False si la base refuse : Discord prend le relais."""
    try:
        d1("CREATE TABLE IF NOT EXISTS alertes_screener (id INTEGER PRIMARY KEY "
           "AUTOINCREMENT, cree TEXT, titre TEXT, corps TEXT, couleur INTEGER, "
           "ecran TEXT, envoye TEXT)")
        migrer("alertes_screener", {"vue": "TEXT"})
        d1("INSERT INTO alertes_screener (cree, titre, corps, couleur, ecran, vue) "
           "VALUES (?, ?, ?, ?, ?, ?)",
           [RUN_TS, titre, json.dumps(morceaux, ensure_ascii=False), couleur, ecran,
            json.dumps(carte, ensure_ascii=False) if carte else None])
        return True
    except (Exception, SystemExit) as e:  # d1() sort du programme sur une erreur
        print(f"  depot impossible ({e}) — repli sur Discord")
        return False


def envoyer(titre, corps, couleur, ecran="", carte=None):
    """Depose le message pour l'iPhone ; a defaut, l'envoie a Discord : au plus
    5 400 caracteres par message (Discord refuse au-dela de 6 000, titres
    compris), 3 800 par encadre."""
    morceaux = decouper(corps)
    if deposer(titre, morceaux, couleur, ecran, carte):
        print(f"  message depose pour l'envoi : {titre}")
        return True
    if not WEBHOOK:
        print("  DISCORD_WEBHOOK absent — message affiche, pas envoye")
        print(f"\n=== {titre} ===\n" + "\n---\n".join(morceaux) + "\n")
        return False
    messages, cur, taille = [], [], 0
    for i, m in enumerate(morceaux):
        if cur and (taille + len(m) > 5400 or len(cur) >= 10):
            messages.append(cur)
            cur, taille = [], 0
        cur.append({"title": titre if i == 0 else f"{titre} (suite)",
                    "description": m, "color": couleur})
        taille += len(m) + 60
    if cur:
        messages.append(cur)
    # Succes = le PREMIER message est parti : il porte l'en-tete et les fiches.
    # Exiger tous les messages faisait tout renvoyer la semaine suivante, y
    # compris ce qui etait deja arrive ; un echec de suite est journalise.
    premier = None
    for i, embeds in enumerate(messages):
        r = _poster({"embeds": embeds})
        if i == 0:
            premier = r
        elif not r:
            print(f"  ECHEC du message {i + 1}/{len(messages)} — contenu non renvoye")
    return bool(premier)


def _poster(charge):
    # USER-AGENT OBLIGATOIRE. L'API Discord est derriere Cloudflare, qui
    # refuse la signature par defaut de Python : HTTP 403, « error code 1010 ».
    # Le message ne vient pas de Discord mais de sa protection.
    req = urllib.request.Request(
        WEBHOOK, data=json.dumps(charge).encode(),
        headers={"Content-Type": "application/json",
                 "User-Agent": "screener-rayane (github-actions, python)"})
    try:
        urllib.request.urlopen(req, timeout=20)
        return True
    except urllib.error.HTTPError as e:
        print(f"  ECHEC Discord : HTTP {e.code} — {e.read()[:150]}")
    except Exception as e:
        print(f"  ECHEC Discord : {type(e).__name__}")
    return False


ACTIVITE = {
    "services-prepackaged software": "Logiciel",
    "services-computer programming, data processing, etc.": "Services numériques",
    "pharmaceutical preparations": "Pharmacie",
    "biological products, (no diagnostic substances)": "Biotechnologie",
    "state commercial banks": "Banque",
    "national commercial banks": "Banque",
    "fire, marine & casualty insurance": "Assurance dommages",
    "life insurance": "Assurance vie",
    "steel works, blast furnaces & rolling mills (coke ovens)": "Sidérurgie",
    "crude petroleum & natural gas": "Pétrole et gaz",
    "semiconductors & related devices": "Semiconducteurs",
    "retail-eating places": "Restauration",
    "retail-variety stores": "Distribution",
    "electric services": "Électricité",
    "real estate investment trusts": "Foncière",
    "motor vehicle parts & accessories": "Équipement automobile",
    "aircraft & parts": "Aéronautique",
    "surgical & medical instruments & apparatus": "Matériel médical",
    "air transportation, scheduled": "Transport aérien",
    "wholesale-drugs, proprietaries & druggists' sundries": "Distribution pharmaceutique",
    "services-management consulting services": "Conseil",
    "services-advertising agencies": "Publicité",
    "blank checks": "Coquille",
    "retail-apparel & accessory stores": "Habillement",
    "bituminous coal & lignite surface mining": "Charbon",
    "services-computer integrated systems design": "Services numériques",
    "industrial organic chemicals": "Chimie",
    "gold mining": "Mines d'or",
    "hotels & motels": "Hôtellerie",
    "cable & other pay television services": "Média",
    "electronic components & accessories": "Composants électroniques",
    "special industry machinery, nec": "Machines industrielles",
    "wholesale-electronic parts & equipment, nec": "Distribution électronique",
    "services-business services, nec": "Services aux entreprises",
    "services-computer programming services": "Services numériques",
    "security brokers, dealers & flotation companies": "Courtage",
    "investment advice": "Gestion d'actifs",
}


def activite(brut):
    if not brut:
        return None
    b = brut.strip().lower()
    if b in ACTIVITE:
        return ACTIVITE[b]
    # Forme non traduite : on la raccourcit plutot que de l'ecarter. Mieux
    # vaut « Steel Works » que rien.
    court = brut.split(",")[0].split("(")[0].strip()
    if len(court) > 38:
        # Couper sur un espace : « Surface Mini » en plein mot est illisible.
        court = court[:38].rsplit(" ", 1)[0] + "…"
    return court or None


def pc(x):
    """Pourcentage arrondi, ou « n.c. » : la voie croissance n'exige pas
    d'EPV, et le noyau la refuse quand le dernier exercice n'a pas de nombre
    d'actions — un None faisait echouer tout l'envoi."""
    return "n.c." if x is None else f"{round(100 * x)} %"


DEVISE_PLACE = {"": "$", ".L": "GBp", ".SW": "CHF", ".ST": "SEK", ".CO": "DKK", ".OL": "NOK", ".IC": "ISK",
                ".WA": "PLN", ".PR": "CZK", ".BD": "HUF", ".T": "¥", ".KS": "KRW", ".TW": "TWD", ".TO": "CAD",
                ".AX": "AUD", ".HK": "HKD", ".JO": "ZAR"}


def juste_valeur(c):
    """22/11/2026 — Juste valeur rapide (incr7) : DCF a 80 % de la croissance
    demontree, au taux-obstacle de l'enveloppe. 🟢 complete, 🟠 partielle
    (premisse manquante, nommee). Elle trie ; l'analyse decide."""
    k, cours = c.get("fv_sur_cours"), c.get("cours")
    if not k or not cours:
        return "Juste valeur rapide : n.c. (FCF négatif ou absent)\n"
    t = c["ticker"]
    dev = DEVISE_PLACE.get("." + t.split(".")[-1] if "." in t else "", "€")
    d = 1 - 1 / k
    pastille = "🟢" if c.get("fv_fiabilite") == "complete" else "🟠"
    sens = f"décote **{round(100 * d)} %**" if d >= 0 else f"surcote {round(-100 * d)} %"
    montant = f"{cours * k:,.2f}".replace(",", " ").replace(".", ",")
    meth = c.get("fv_methode") or "dcf"
    fmt = lambda x: f"{cours * x:,.0f}".replace(",", " ")
    if meth == "dcf+croissance" and c.get("fv_dcf_sur_cours") and c.get("fv_croissance_sur_cours"):
        detail = f" · moyenne DCF {fmt(c['fv_dcf_sur_cours'])} / trajectoire du CA {fmt(c['fv_croissance_sur_cours'])}"
    elif meth == "croissance":
        detail = " · sur la trajectoire du CA"
    else:
        detail = f" · croissance retenue {c.get('fv_g') or 0:.0f} %/an"
    fusee = "🚀 " if c.get("forte_croissance") == 1 else ""
    txt = f"{pastille} {fusee}Juste valeur ≈ **{montant} {dev}** · {sens}{detail}\n"
    if c.get("fv_fiabilite") != "complete" and c.get("fv_note"):
        txt += f"   partielle : {c['fv_note']}\n"
    if c.get("fv_base"):
        txt += f"   base : {c['fv_base']}\n"
    return txt


def ligne(c):
    pays = c.get("pays_siege") or "?"
    pea = "PEA" if c.get("eligible_pea") == 1 else "CTO"
    ve = " · VanEck" if c.get("vaneck") else ""
    dr = " 🚩" + str(c["drapeaux"]).split(",")[0] if c.get("drapeaux") else ""
    if (c.get("part_tresorerie") or 0) >= 0.4:
        dr += f" 💰 trésorerie {round(100 * c['part_tresorerie'])} % du prix"
    act = activite(c.get("secteur"))
    voie = ("💎 voie croissance" if (c.get("epv_sur_cours") or 0) < 0.6
            else "💰 voie valeur")
    # Le NOM d'abord, en gras : c'est ce qu'on lit. Le ticker suit, discret —
    # il sert a interroger l'outil, pas a reconnaitre la societe.
    t = (f"**{str(c.get('nom') or '')[:40]}**  `{c['ticker']}`\n"
         + (f"{act} · {voie}\n" if act else f"{voie}\n")
         + juste_valeur(c)
         + f"Sans croissance : {pc(c.get('epv_sur_cours'))} du cours"
         + (f" · le prix exige {c['croissance_implicite']:+.1f} %/an, la société a fait {c['croissance_demontree']:+.1f} %"
            if c.get("croissance_implicite") is not None
            and c.get("croissance_demontree") is not None else "") + "\n"
         + f"ROIC {round(c['roic_median'])} %, au-dessus de 9 % sur "
         + f"{c.get('n_ex_roic_sup_seuil', '?')}/{c['n_ex_total']} ex."
         + (" ⚠️ cycle incomplet" if (c.get("n_ex_total") or 0) < 8 else "") + " · "
         + f"moat {c['score_moat']}/{c['score_moat_max']} · {pea} · {pays}{ve}{dr}")
    return t


def compacte(c):
    """Une ligne par societe, pour la liste au-dela des cinq premieres."""
    k = c.get("fv_sur_cours")
    fv = (("🟢" if c.get("fv_fiabilite") == "complete" else "🟠") + f" décote {round(100 * (1 - 1 / k))} %") if k else "FV n.c."
    return (f"**{str(c.get('nom') or '')[:30]}** `{c['ticker']}` {fv}"
            + (" · PEA" if c.get("eligible_pea") == 1 else ""))


def sante():
    """Bilan de fraicheur des etapes, pour le message hebdomadaire.

    Le message part meme vide, pour qu'un canal muet ne ressemble pas a une
    panne. Mais un message qui arrive ne prouve pas que les donnees sont
    fraiches : l'etage prix peut echouer six jours de suite pendant que
    Discord continue d'annoncer « rien a signaler ». Ce bilan le dit."""
    maintenant = _dt.datetime.now(_dt.timezone.utc)
    alertes = []
    for nom, motif, jours in FRAICHEUR:
        r = d1("SELECT MAX(debut) AS d FROM runs WHERE statut = 'OK' AND etape LIKE ?",
               [motif])[0]["results"]
        d = r[0]["d"] if r else None
        if not d:
            alertes.append(f"{nom} : jamais")
            continue
        try:
            quand = _dt.datetime.strptime(d[:19], "%Y-%m-%dT%H:%M:%S").replace(
                tzinfo=_dt.timezone.utc)
        except ValueError:
            continue
        age = (maintenant - quand).total_seconds() / 86400
        if age > jours:
            alertes.append(f"{nom} : {age:.0f} j")
    # CANARIS (audit M6) : la fraicheur d'une etape ne dit rien de ses
    # echecs. incr11 a fini ROUGE vingt-cinq fois de suite sans qu'un seul
    # message le signale, parce qu'il avait reussi une fois dans la fenetre.
    # On lit donc le DERNIER passage de chaque etape, et la serie d'echecs
    # qui le precede.
    rouges = []
    for etape in ETAPES_SUIVIES:
        r = d1("SELECT statut, canari FROM runs WHERE etape LIKE ? AND statut != 'EN COURS' "
               "ORDER BY id DESC LIMIT 30", [etape])[0]["results"]
        n = 0
        for l in r:
            if l["statut"] == "OK":
                break
            n += 1
        if n:
            rouges.append(f"{etape.rstrip('%')} 🔴 {n} échec(s) d'affilée")
    lignes = []
    if alertes:
        lignes.append("⚠️ **Données en retard** — " + " · ".join(alertes)
                      + ". *Les candidates ci-dessus peuvent reposer sur des chiffres périmés.*")
    if rouges:
        lignes.append("🔴 **Étapes en échec** — " + " · ".join(rouges)
                      + ". *Voir la table `runs` ou l'onglet Actions du dépôt.*")
    return "\n".join(lignes) or "✅ *Toutes les étapes ont tourné dans les délais, aucun canari rouge.*"


def enregistrer(c, canal, motif):
    d1("INSERT INTO notifications (ticker, premiere, derniere, epv, canal, motif, "
       "cours_signale) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(ticker) DO UPDATE SET "
       "derniere = excluded.derniere, epv = excluded.epv, canal = excluded.canal, "
       "motif = excluded.motif, cours_signale = excluded.cours_signale",
       [c["ticker"], RUN_TS, RUN_TS, c["epv_sur_cours"], canal, motif, c.get("cours")],
       lignes=1, table="notifications")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--amorcage", action="store_true",
                    help="enregistre l'etat courant SANS rien envoyer")
    ap.add_argument("--exception-seule", action="store_true",
                    help="ne verifie que l'alerte immediate")
    ap.add_argument("--rattrapage", action="store_true",
                    help="envoie les candidates enregistrees en silence par les "
                         "amorcages et encore candidates aujourd'hui")
    a = ap.parse_args()

    s = sonde("incr10_discord")
    print(f"incr10_discord v10 — Run {RUN_TS}")

    # Auto-migration : plus aucun ALTER TABLE a passer a la main.
    d1("CREATE TABLE IF NOT EXISTS notifications (ticker TEXT PRIMARY KEY, "
       "premiere TEXT, derniere TEXT, epv REAL, canal TEXT, motif TEXT)")
    migrer("notifications", {"cours_signale": "REAL"})
    migrer("societe", {"suivi_serveur": "INTEGER", "statut_serveur": "TEXT"})
    # Colonnes lues par les filtres mais creees par d'autres etapes : lancer
    # l'amorcage AVANT l'etage metriques faisait echouer le script sur
    # « no such column ». Chaque lecteur cree desormais ce qu'il lit.
    migrer("metriques", {"roic_organique": "REAL", "ca_cagr5": "REAL",
                         "fcf_cagr5": "REAL", "part_tresorerie": "REAL",
                         "croissance_implicite": "REAL", "croissance_demontree": "REAL",
                         "concordance": "REAL", "eva_sur_cours": "REAL",
                         "capi_eur": "REAL", "taux_obstacle": "REAL", "moat_propre": "TEXT",
                         "fv_sur_cours": "REAL", "fv_g": "REAL", "fv_fiabilite": "TEXT", "fv_note": "TEXT", "fv_base": "TEXT",
                         "fv_dcf_sur_cours": "REAL", "fv_croissance_sur_cours": "REAL", "fv_methode": "TEXT", "forte_croissance": "INTEGER"})

    s.phase("lecture")
    base = ("FROM metriques m JOIN societe s ON s.ticker = m.ticker "
            "WHERE " + CANDIDATE)
    champs = ("m.ticker, s.nom, s.pays_siege, s.eligible_pea, s.vaneck, s.secteur, "
              "m.epv_sur_cours, m.roic_median, m.n_ex_total, m.score_moat, "
              "m.score_moat_max, m.drapeaux, m.eva_sur_cours, m.part_tresorerie, "
              "m.croissance_implicite, m.croissance_demontree, m.cours, m.concordance, m.taux_obstacle, "
              "m.n_ex_roic_sup_seuil, m.roic_organique, m.fv_sur_cours, m.fv_g, m.fv_fiabilite, m.fv_note, m.fv_base, "
              "m.fv_dcf_sur_cours, m.fv_croissance_sur_cours, m.fv_methode, m.forte_croissance")
    ordre = ("ORDER BY (COALESCE(m.concordance, m.epv_sur_cours) > 1.0) ASC, "
             "COALESCE(m.concordance, m.epv_sur_cours) DESC")
    candidates = d1(f"SELECT {champs} {base} {ordre}")[0]["results"]
    notif = {l["ticker"]: l for l in
             d1("SELECT ticker, epv, cours_signale FROM notifications")[0]["results"]}
    print(f"  {len(candidates)} candidates, {len(notif)} deja signalees")
    s.compte("candidates", len(candidates))

    nouvelles = [c for c in candidates if c["ticker"] not in notif]
    print(f"  {len(nouvelles)} nouvelles")
    s.compte("nouvelles", len(nouvelles))

    # ---- amorcage ----------------------------------------------------------
    if a.amorcage:
        s.phase("amorcage")
        for c in nouvelles:
            enregistrer(c, "amorcage", "etat initial")
        print(f"  AMORCAGE : {len(nouvelles)} candidates enregistrees, aucun message envoye")
        journal("OK", "incr10_discord", len(nouvelles), "VERT",
                f"amorcage : {len(nouvelles)} enregistrees", s.resume())
        s.afficher()
        return

    # ---- rattrapage (audit M7) ---------------------------------------------
    # Deux amorcages silencieux (19 et 23/09) ont enregistre 118 candidates
    # sans les envoyer ; elles ne revenaient que sur une baisse de 25 %. On
    # envoie celles qui SONT ENCORE candidates avec la methode du jour — les
    # autres ne le sont plus, et le message le dit.
    if a.rattrapage:
        s.phase("rattrapage")
        amorcees = {l["ticker"] for l in d1(
            "SELECT ticker FROM notifications WHERE canal = 'amorcage'")[0]["results"]}
        encore = [c for c in candidates if c["ticker"] in amorcees]
        detail, reste_r = encore[:PLAFOND_NOMS], encore[PLAFOND_NOMS:]
        blocs = [f"*{len(amorcees)} candidates enregistrées sans envoi lors des amorçages "
                 f"des 19 et 23/09 ; {len(encore)} le sont encore avec la méthode du jour "
                 f"(seuil N du moteur du serveur, moat propre). Les {len(amorcees) - len(encore)} autres "
                 f"ne passent plus les critères.*"]
        if detail:
            blocs.append("\n\n".join(ligne(c) for c in detail))
        if reste_r:
            blocs.append("**Les autres**\n" + "\n".join(compacte(c) for c in reste_r))
        blocs.append("🔴 **Watchlist, pas des idées.** Toute suite passe par `ajouter` puis l'analyse.")
        if envoyer("📋 Screener — rattrapage des amorçages", "\n\n".join(blocs), 0x3498db,
                   f"{len(encore)} candidates",
                   vue(encore, [], "Rattrapage", len(candidates))):
            for c in encore:
                enregistrer(c, "rattrapage", "amorcage envoye en rattrapage")
            # Les amorcees qui ne passent plus sont RETIREES : si elles
            # redeviennent candidates, elles doivent partir comme nouvelles,
            # pas attendre une baisse de 25 % par rapport a un signalement
            # qui n'a jamais eu lieu.
            d1("DELETE FROM notifications WHERE canal = 'amorcage'")
        journal("OK", "incr10_discord_rattrapage", len(encore), "VERT",
                f"rattrapage : {len(encore)} envoyees sur {len(amorcees)} amorcees", s.resume())
        s.afficher()
        return

    # ---- exception ---------------------------------------------------------
    s.phase("exception")
    exc = d1(f"SELECT {champs} {base} {EXCEPTION} {ordre}")[0]["results"]
    exc_neuves = [c for c in exc if c["ticker"] not in notif][:3]
    envoyees = []
    if exc_neuves:
        corps = "\n\n".join(ligne(c) for c in exc_neuves)
        corps += ("\n\n*Tout est coché : pouvoir bénéficiaire d'au moins 90 % du cours, "
                  "ROIC d'au moins 20 %, aucun drapeau — et soit un moat certifié "
                  "VanEck sur huit exercices, soit, pour une société éligible PEA, le "
                  "score de moat maximal avec une croissance réalisée d'au moins 6 %. "
                  "Calibrée pour se déclencher une à deux fois par an.*"
                  "\n\n🔴 **Watchlist, pas une idée.** L'analyse complète reste à faire.")
        if envoyer("🟢 Opportunité exceptionnelle", corps, 0x2ecc71,
                   ", ".join(str(c.get("nom") or c["ticker"])[:30] for c in exc_neuves),
                   vue(exc_neuves, [], "Opportunité exceptionnelle", None)):
            for c in exc_neuves:
                enregistrer(c, "exception", "tout coche")
            envoyees += exc_neuves
            s.compte("exception_envoyee", len(exc_neuves))
    else:
        print("  aucune exception — c'est le cas normal")

    if a.exception_seule:
        # Etape distincte : la garde du passage hebdomadaire ne doit pas se
        # croire servie par une verification d'exception.
        journal("OK", "incr10_discord_exception", len(envoyees), "VERT",
                f"exception : {len(envoyees)}", s.resume())
        s.afficher()
        return

    # ---- relances ----------------------------------------------------------
    # Une societe signalee une fois ne l'etait plus jamais, meme apres une
    # baisse de 30 %. Pour un investisseur qui achete la decote, c'est pourtant
    # ce moment-la qui compte.
    s.phase("relances")
    relances = []
    for c in candidates:
        n = notif.get(c["ticker"])
        if not n or c["ticker"] in {x["ticker"] for x in envoyees}:
            continue
        if n.get("cours_signale") and c.get("cours"):
            baisse = 1 - c["cours"] / n["cours_signale"]
        elif n.get("epv") and c.get("epv_sur_cours"):
            # Signalements anterieurs a cette version : pas de cours memorise.
            # A pouvoir beneficiaire constant, un cours en baisse de 25 % fait
            # monter l'EPV rapportee au cours d'un tiers.
            baisse = 1 - n["epv"] / c["epv_sur_cours"]
        else:
            continue
        if baisse >= BAISSE_RELANCE:
            relances.append((c, baisse))
    relances.sort(key=lambda x: -x[1])
    relances = relances[:3]
    s.compte("relances", len(relances))

    # ---- hebdomadaire ------------------------------------------------------
    s.phase("hebdomadaire")
    reste = [c for c in nouvelles if c["ticker"] not in {x["ticker"] for x in envoyees}]
    # Liste compacte relevee a 60 lignes : l'envoi se decoupe desormais en
    # plusieurs encadres au lieu de tronquer (audit M7).
    lot, autres = reste[:PLAFOND_NOMS], reste[PLAFOND_NOMS:PLAFOND_NOMS + LISTE_MAX]

    pea = sum(1 for c in candidates if c.get("eligible_pea") == 1)
    entete = (f"*{len(candidates)} candidates au total, dont {pea} éligibles PEA. "
              f"{len(reste)} nouvelles cette semaine.*")
    blocs = [entete]
    if lot:
        blocs.append("\n\n".join(ligne(c) for c in lot))
    if autres:
        # La liste exhaustive que tu demandais, sans noyer le message : une
        # ligne par societe au-dela des cinq detaillees.
        blocs.append("**Autres nouvelles**\n" + "\n".join(compacte(c) for c in autres))
        if len(reste) > PLAFOND_NOMS + LISTE_MAX:
            blocs.append(f"*… et {len(reste) - PLAFOND_NOMS - LISTE_MAX} de plus, "
                         f"présentées la semaine prochaine.*")
    if relances:
        blocs.append("🔻 **Déjà signalées, désormais moins chères**\n" + "\n".join(
            f"**{str(c.get('nom') or '')[:30]}** `{c['ticker']}` — cours en baisse de "
            f"{round(100 * b)} % depuis le signalement, EPV {pc(c.get('epv_sur_cours'))}"
            for c, b in relances))
    if lot or relances:
        blocs.append("*« Profits actuels » rapporte le pouvoir bénéficiaire — ce que "
                     "vaudrait la société si elle cessait de croître — à ce que le marché "
                     "la paie. La ligne suivante confronte le seuil N — croissance nécessaire "
                     "cinq ans, puis ralentie en cinq ans, pour rapporter 10 % par an en PEA, 11,5 % en CTO — "
                     "à celle réellement démontrée, au moins 4 % par an pour figurer ici. "
                     "⚠️ cycle incomplet : cinq exercices seulement, la médiane peut capitaliser "
                     "un sommet.*\n\n🔴 **Watchlist, pas des idées.** Moat calculé, aucune fair value.")
        titre, couleur = "📋 Screener — nouvelles candidates", 0x3498db
    else:
        # L'embed part MEME VIDE : un canal muet ne doit pas ressembler a un
        # dispositif en panne.
        blocs.append("*Aucune nouvelle candidate. Dans un marché haut, c'est le cas "
                     "de base — pas un défaut du dispositif.*")
        titre, couleur = "📋 Screener — rien à signaler", 0x95a5a6
    etat = sante()
    blocs.append(etat)

    ecran = ", ".join(x for x in (
        f"{len(reste)} nouvelle{'s' if len(reste) > 1 else ''}" if reste else "",
        f"{len(relances)} moins chère{'s' if len(relances) > 1 else ''}" if relances else "") if x)
    if envoyer(titre, "\n\n".join(blocs), couleur, ecran or "0 nouvelle",
               vue(reste, relances, "Nouvelles candidates", len(candidates), not etat.startswith("✅"))):
        s.phase("ecriture")
        for c in lot + autres:
            enregistrer(c, "hebdo", "nouvelle candidate")
        for c, b in relances:
            enregistrer(c, "hebdo", f"relance apres baisse de {round(100 * b)} %")
        envoyees += lot + autres

    print(f"\n--- RAPPORT ---\n  {len(candidates)} candidates, {len(reste)} nouvelles, "
          f"{len(envoyees)} signalees, {len(relances)} relances")
    r = s.afficher()
    journal("OK", "incr10_discord", len(envoyees), "VERT",
            f"{len(envoyees)} signalees, {len(relances)} relances", r)
    print("OK")


if __name__ == "__main__":
    main()
