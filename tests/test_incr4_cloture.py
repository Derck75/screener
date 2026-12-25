"""Bilan US cale sur la cloture reelle de l'exercice (audit M2), hors reseau."""
import os, sys
os.environ.update(CF_ACCOUNT="a", CF_DB="b", CF_TOKEN="c")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import commun, incr4_comptes as I4

ECHECS = []


def ok(c, m):
    print(("  ✅ " if c else "  ❌ ") + m)
    if not c:
        ECHECS.append(m)


class Sonde:
    def __init__(self):
        self.compteurs = {}

    def compte(self, cle, n=1):
        self.compteurs[cle] = self.compteurs.get(cle, 0) + n

    def erreur(self, *a):
        pass


# Trois deposants fictifs : 1 clot en juin, 2 en decembre, 3 sans flux annuel.
FRAMES = {
    ("Revenues", "CY2023"): {1: (100.0, "2023-06-30"), 2: (50.0, "2023-12-31")},
    ("Assets", "CY2023Q4I"): {1: (999.0, "2023-12-31"), 2: (500.0, "2023-12-31"), 3: (70.0, "2023-12-31")},
    ("Assets", "CY2023Q2I"): {1: (800.0, "2023-06-30"), 2: (480.0, "2023-06-30")},
}
lus = []


def lire(tag, unite, periode, s):
    lus.append((tag, periode))
    return FRAMES.get((tag, periode))


I4.DUREE = {"revenue": ["Revenues"]}
I4.INSTANT = {"assets": ["Assets"]}
par_cik = {1: ("AAA", None), 2: ("BBB", None), 3: ("CCC", None)}
donnees, clotures, s = {}, {}, Sonde()
I4.collecter_annee(2023, par_cik, donnees, clotures, s, lire=lire, pause=0)

ok(donnees[1][2023]["assets"] == 800.0, "cloture en juin : bilan du 30/06, pas du 31/12")
ok(donnees[2][2023]["assets"] == 500.0, "cloture en decembre : bilan du 31/12 inchange")
ok(donnees[3][2023]["assets"] == 70.0, "cloture inconnue : repli sur le 31/12")
ok(("Assets", "CY2023Q2I") in lus, "frame du deuxieme trimestre lue")
ok(s.compteurs.get("bilans_hors_decembre") == 1, "un bilan hors decembre compte")

ok(I4.periode_instant("2023-09-30", 2023) == "CY2023Q3I", "septembre -> T3")
ok(I4.periode_instant("2024-01-28", 2023) == "CY2023Q4I", "exercice clos fin janvier -> T4 de l'annee civile precedente (verifie SEC : NVIDIA)")
ok(I4.periode_instant("2026-01-25", 2025) == "CY2025Q4I", "NVIDIA FY2026 (25/01/2026) -> CY2025Q4I")
ok(I4.periode_instant("2025-04-27", 2025) == "CY2025Q1I", "fin avril -> T1 (31/03 le plus proche)")
ok(I4.periode_instant("2025-11-02", 2025) == "CY2025Q3I", "debut novembre -> T3 (30/09 a 33 j, 31/12 a 59 j)")
ok(I4.periode_instant("2025-06-27", 2025) == "CY2025Q2I" and I4.periode_instant("2025-09-27", 2025) == "CY2025Q3I", "fins de semaine pres de juin et septembre")
ok(I4.periode_instant(None, 2023) == "CY2023Q4I", "sans cloture -> 31/12")
ok(I4.proche("2023-07-01", "2023-06-30") and not I4.proche("2023-12-31", "2023-06-30"),
   "un instant a six mois de la cloture est refuse")

# Deposant qui clot fin janvier : flux CY2023 (fin 2024-01-28), bilan dans CY2023Q4I.
FRAMES[("Revenues", "CY2023")][4] = (60.0, "2024-01-28")
FRAMES[("Assets", "CY2023Q4I")][4] = (65.0, "2024-01-28")
FRAMES[("Assets", "CY2024Q1I")] = {4: (77.0, "2024-04-28")}
par_cik[4] = ("NVDA", None)
donnees, clotures, s = {}, {}, Sonde()
I4.collecter_annee(2023, par_cik, donnees, clotures, s, lire=lire, pause=0)
ok(donnees[4][2023].get("assets") == 65.0, "cloture fin janvier : bilan du 28/01 lu (et non vide)")

# 26/12/2026 — dette par familles et chiffre d'affaires total.
D = lambda **k: I4.dette_us({"_" + n: v for n, v in k.items()})
ok(D(debtCur=5.7, total=68.8)[0] == 68.8, "part courante + total publie : le total (Broadcom)")
ok(D(debtCur=2.1, ltdLoy=64.0, ltdCurLoy=2.1)[0] == 66.1, "emprunts et loyers financiers deposes ensemble (CVS)")
ok(D(ltdNC=40, ltdCur=5, finTot=30, leaseTot=10)[0] == 85, "loyers financiers ajoutes une fois, loyers d'exploitation aussi")
ok(D(ltdLoy=40, ltdCurLoy=5, finTot=30)[0] == 45, "loyers financiers deja compris : jamais deux fois")
ok(D(ltdNC=40, ltdCurLoy=8, finCT=3, finLT=27)[0] == 75, "part courante loyers compris : le loyer courant une seule fois")
ok(D(stb=1.8, senior=17.8, garantie=1.0) == (18.8, "D"), "dette par nature, faute de total (Teva)")
ok(D(ltdNC=10, senior=17.8)[0] == 10, "dette par nature ignoree des qu'un poste long existe")
ok(D(debtCur=3) == (3, "P") and D() == (None, None), "part courante seule en dernier recours ; rien n'est invente")
ok(I4.dette_incomplete({"_interets": 3.35e9}, 13.1e9, "P") and not I4.dette_incomplete({"_interets": 1e8}, 13.1e9, "P")
   and not I4.dette_incomplete({"_interets": 3.35e9}, 13.1e9, "A"), "interets sans rapport avec la dette lue : marquee")
R = lambda cik=1, **k: I4.revenue_us({("ebit" if n == "ebit" else "_" + n): v for n, v in k.items()}, cik)
ok(R(caContrats=15.6, caTotal=53.1) == 53.1, "chiffre d'affaires total (Bunge)")
ok(R(caContrats=100, caTotal=104) == 100 and R(caContrats=100, caTotal=104, charges=90, ebit=14) == 104, "ecart de 4 % : contrats, sauf identite comptable")
ok(R(caContrats=4.14, caTotal=4.75, charges=3.45, ebit=0.69) == 4.14, "identite sur les contrats (Hasbro)")
ok(R(1060391, caContrats=16.0, caTotal=18.4) == 16.0, "Republic Services : montant brut ecarte")
ok(R(caContrats=37.9, caTTC=90) == 37.9, "droits d'accise jamais comptes (Philip Morris)")
ok(R(caTotal=0.19, caTTC=2.58) == 2.58 and R(caAncien=5) == 5, "ligne annexe ecartee ; ancien tag en repli")
x = {"revenue": 28.4e9, "assets": 38.5e9, "netIncome": 1157e9, "ebit": 2e9}
ok(I4.ecarter_hors_echelle(x) == ["netIncome"] and x["netIncome"] is None and x["ebit"] == 2e9, "erreur d'unite du deposant : poste retire (Medline)")

sys.exit(1 if ECHECS else 0)
