"""Discord hors reseau : rattrapage des amorcages, canaris, journal distinct."""
import os, sys, sqlite3
os.environ.update(CF_ACCOUNT="a", CF_DB="b", CF_TOKEN="c")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import commun, incr10_discord as D
db = sqlite3.connect(":memory:"); db.row_factory = sqlite3.Row
db.executescript(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "sql", "001_schema.sql")).read())
for c in ["origine TEXT", "statut_serveur TEXT"]:
    try: db.execute(f"ALTER TABLE societe ADD COLUMN {c}")
    except Exception: pass
for c in ["profil_type TEXT", "drapeaux TEXT", "croissance_implicite REAL", "croissance_demontree REAL", "taux_obstacle REAL",
          "capi_eur REAL", "roic_organique REAL", "part_tresorerie REAL", "concordance REAL", "eva_sur_cours REAL", "score_moat_max INTEGER",
          "ca_cagr5 REAL", "fcf_cagr5 REAL", "moat_propre TEXT", "bande_n TEXT", "fv_sur_cours REAL", "fv_g REAL", "fv_fiabilite TEXT", "fv_note TEXT", "fv_dcf_sur_cours REAL", "fv_croissance_sur_cours REAL", "fv_methode TEXT", "forte_croissance INTEGER", "fv_base TEXT"]:
    try: db.execute(f"ALTER TABLE metriques ADD COLUMN {c}")
    except Exception: pass
try: db.execute("ALTER TABLE runs ADD COLUMN detail TEXT")
except Exception: pass
def d1(sql, params=None, lignes=0, table=None):
    cur = db.execute(sql, params or [])
    return [{"results": [dict(r) for r in cur.fetchall()], "meta": {"changes": cur.rowcount}}]
commun.d1 = D.d1 = d1
journaux = []
D.journal = lambda *a, **k: journaux.append(a)
vrai_migrer = commun.migrer
D.migrer = lambda *a, **k: []
# candidates
for i, (t, pea) in enumerate([("AAA", 1), ("BBB", 0), ("CCC", 1), ("DDD", 0)]):
    db.execute("INSERT INTO societe (ticker, nom, eligible_pea, pays_siege) VALUES (?,?,?,?)", (t, "Soc " + t, pea, "FR"))
    db.execute("""INSERT INTO metriques (ticker, exclusion, profil_type, roic_median, spread_median, ca_cagr, fcf_cagr, n_ex_roic_sup_seuil,
      n_ex_total, croissance_implicite, croissance_demontree, epv_sur_cours, capi_eur, score_moat, score_moat_max, cours, taux_obstacle)
      VALUES (?,NULL,'industriel',25,16,10,10,8,8,?,12,0.7,1e9,5,6,100,10)""", (t, 5 if t != "DDD" else 30))
for t in ("AAA", "BBB", "DDD", "ZZZ"):
    db.execute("INSERT INTO notifications (ticker, canal) VALUES (?, 'amorcage')", (t,))
# runs : incr11 en echec 3 fois apres un OK
for st in ["OK", "PANNE", "PANNE", "PANNE"]:
    db.execute("INSERT INTO runs (debut, etape, statut, canari) VALUES (datetime('now'), 'incr11_secteur_intl', ?, 'X')", (st,))
db.execute("INSERT INTO runs (debut, etape, statut, canari) VALUES (strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'incr5_metriques', 'OK', 'VERT')")
D.WEBHOOK = ""
vrai_envoyer = D.envoyer
envois = []
D.envoyer = (lambda f: (lambda t, c, k, e="", v=None: (envois.append((t, c)), True)[1]))(D.envoyer)
sys.argv = ["x", "--rattrapage"]
D.main()
ECHECS = []
def ok(c, m):
    print(("  ✅ " if c else "  ❌ ") + m)
    if not c:
        ECHECS.append(m)
t, c = envois[-1]
ok("rattrapage" in t and "AAA" in c and "BBB" in c and "DDD" not in c, "rattrapage : seules les encore-candidates partent (DDD, N trop haut, exclue)")
ok("4 candidates enregistrées" in c and "2 le sont encore" in c, "le message dit combien ne passent plus")
can = dict(db.execute("SELECT ticker, canal FROM notifications").fetchall())
ok(can.get("AAA") == "rattrapage" and "DDD" not in can and "ZZZ" not in can, f"envoyees marquees, perimees retirees {can}")
ok(journaux[-1][1] == "incr10_discord_rattrapage", "etape de journal distincte")
s = D.sante()
ok("incr11_secteur_intl 🔴 3 échec(s)" in s, "sante : incr11 signale en echec 3 fois de suite")
sys.argv = ["x", "--exception-seule"]; D.main()
ok(journaux[-1][1] == "incr10_discord_exception", "exception journalisee a part (garde hebdo intacte)")
compter = lambda: db.execute("SELECT COUNT(*) FROM metriques m JOIN societe s ON s.ticker = m.ticker WHERE " + D.CANDIDATE).fetchone()[0]
avant = compter()
db.execute("UPDATE metriques SET bande_n = 'reserve' WHERE ticker = 'AAA'")
ok(compter() == avant - 1, f"bande en reserve (§11) : plus candidate ({avant} -> {compter()})")
# depot pour l'iPhone : rien vers Discord tant que la base accepte ; repli sinon
import json
postes = []
D.migrer = vrai_migrer
D._poster = lambda charge: (postes.append(charge), True)[1]
D.WEBHOOK = "https://exemple.invalid/w"
ok(vrai_envoyer("Titre", "corps", 1, "3 nouvelles", D.vue([{"ticker": "AAA", "nom": "Alpha", "eligible_pea": 1, "fv_sur_cours": 1.25}], [], "Nouvelles", 9)) and not postes, "message depose, rien vers Discord")
l = dict(db.execute("SELECT * FROM alertes_screener").fetchone())
ok(json.loads(l["corps"]) == ["corps"] and l["ecran"] == "3 nouvelles" and l["envoye"] is None
   and json.loads(l["vue"])["s"][0]["d"] == 20 and json.loads(l["vue"])["gl"] == "société, sur 9 candidates", "carte lisible par l'application")
f = D.fiche({"ticker": "IMB.L", "nom": "Imperial Brands PLC", "secteur": "Tabac", "cours": 3835, "fv_sur_cours": 1.38507, "croissance_implicite": 3.95, "croissance_demontree": 11.4, "roic_median": 19.1,
             "n_ex_roic_sup_seuil": 6, "n_ex_total": 6, "score_moat": 5, "score_moat_max": 5, "fv_note": "croissance plafonnée à 15 %, historique court", "drapeaux": "cyclique,flux_atypique"})
ok(f["t"] == "IMB.L" and f["c"] == "3\u202f835\u00a0p" and f["jv"] == "5\u202f312\u00a0p" and f["d"] == 28 and f["p"] == 0.722 and f["k"][0][2] == "+4 %", "fiche : cours, juste valeur, decote, croissance")
ok([D.fiche({"ticker": "X", "nom": x})["n"] for x in ("Sweco AB (publ)", "WIPRO LTD", "Synektik Spólka Akcyjna", "BRP Inc.", "Adyen N.V.", "Visa")] == ["Sweco", "WIPRO", "Synektik", "BRP", "Adyen", "Visa"], "noms sans forme juridique")
ok(f["w"] == ["Historique 6 ans", "Croissance plafonnée à 15 %", "Cyclique", "FCF atypique"], "fiche : points d'attention en clair, sans doublon")
n = D.fiche({"ticker": "X", "nom": None, "cours": None, "fv_sur_cours": None})
ok("jv" not in n and n["n"] == "X" and n["k"][2][2] == "n.c.", "fiche sans chiffres : n.c., jamais d'erreur")
v = D.vue([{"ticker": f"T{i}", "nom": "Une société au nom très long " + str(i), "cours": 12.5, "fv_sur_cours": 0.4, "fv_note": "croissance plafonnée à 15 %, base contestable, historique court", "drapeaux": "cyclique,flux_atypique"} for i in range(25)], [({"ticker": "ZZ", "nom": "Zed"}, .3)], "Nouvelles", 90, True)
ok(len(v["s"]) == 20 and v["s"][0]["d"] == -150 and v["r"][0] == ["Autres sociétés", "5"] and v["r"][2][4] == "ZZ" and v["r"][3][2] == "w", "vingt fiches au plus, surcote negative, relance touchable, retard signale")
ok(len(json.dumps(v, ensure_ascii=False)) < 15000, "la carte pleine tient sous la limite de la porte (16 000)")
def panne(*a, **k):
    raise SystemExit("base en panne")
D.d1 = panne
ok(vrai_envoyer("Titre", "corps", 1) and len(postes) == 1, "base en panne : Discord prend le relais")
sys.exit(1 if ECHECS else 0)
