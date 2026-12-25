"""Photo mensuelle et archive des retraitements, sur une base en memoire."""
import json, os, sqlite3, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
for _k in ("CF_ACCOUNT", "CF_DB", "CF_TOKEN"): os.environ.setdefault(_k, "x")
import commun, incr16_photo as P

ko = 0
def ok(c, m):
    global ko
    print(("✅ " if c else "❌ ") + m); ko += not c

db = sqlite3.connect(":memory:"); db.row_factory = sqlite3.Row
def q(sql, params=None, lignes=0, table=None):
    return [{"results": [dict(x) for x in db.execute(sql, params or [])]}]
db.execute("CREATE TABLE metriques (ticker TEXT PRIMARY KEY, maj_cours TEXT, " + ", ".join(f"{c} {'TEXT' if c in P.TEXTE else 'REAL'}" for c in P.COLS) + ")")
db.executemany("INSERT INTO metriques (ticker, cours, maj_cours, roic_median) VALUES (?, 10, date('now'), 12)", [(f"T{i}",) for i in range(2000)])
ok(P.photographier("2026-12", q) == 0, "base a moitie remplie : pas de photo")
db.executemany("INSERT INTO metriques (ticker, cours, maj_cours, roic_median) VALUES (?, 10, date('now'), 12)", [(f"U{i}",) for i in range(2000)])
db.execute("INSERT INTO metriques (ticker, cours, maj_cours) VALUES ('VIEUX', 3, '2026-01-01')")
ok(P.photographier("2026-12", q) == 4000, "photo du mois : cours recents seulement")
ok(P.photographier("2026-12", q) == 0, "une seule photo par mois")
db.execute("DELETE FROM metriques WHERE ticker = 'T1'"); P.photographier("2027-01", q)
ok(q("SELECT MAX(mois) AS m FROM photo_mois WHERE ticker = 'T1'")[0]["results"][0]["m"] == "2026-12", "societe disparue : gardee, dernier mois connu")

commun.d1 = q
db.execute("CREATE TABLE comptes2 (ticker TEXT, exercice INTEGER, revenue REAL, equity REAL)")
db.executemany("INSERT INTO comptes2 VALUES ('A', ?, ?, ?)", [(2023, 100, None), (2024, 110, 50), (2025, 120, 60)])
r = {"A|2023": {"revenue": 100.2, "equity": 40}, "A|2024": {"revenue": 104, "equity": 50}, "A|2025": {"revenue": 120, "equity": 60}}
ec = commun.ecrire_differentiel("comptes2", "ticker || '|' || exercice", r, ["revenue", "equity"], par=("ticker", lambda k: k.split("|")[0]), archiver=True)
a = q("SELECT * FROM comptes_avant")[0]["results"]
ok(set(ec) == {"A|2023", "A|2024"} and len(a) == 1 and a[0]["cle"] == "A|2024" and json.loads(a[0]["avant"]) == {"revenue": [110, 104]},
   "retraitement de plus de 0,5 % archive ; arrondi et poste nouveau ignores")
sys.exit(1 if ko else 0)
