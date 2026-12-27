"""P/FV VanEck : lecture d'un PDF recompose (societes inventees), refus au moindre doute, rapprochement, base en memoire."""
import os, sqlite3, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
for _k in ("CF_ACCOUNT", "CF_DB", "CF_TOKEN"): os.environ.setdefault(_k, "x")
import incr17_pfv as P

ko = 0
def ok(c, m):
    global ko
    print(("✅ " if c else "❌ ") + m); ko += not c
def lettres(i): return chr(65 + i // 26) + chr(65 + i % 26) + "X"
def refuse(f, t, m):
    try: P.lire(f, t); ok(False, m)
    except P.Illisible as e: ok(True, f"{m} : {str(e)[:60]}")

PIED = "Risks and Important Disclosures\nHoldings as of December 18, 2026. Price/Fair Value as of December 4, 2026. Weights as of\n"
def gauche(i): return f" {i + 1:<7} {'Societe ' + lettres(i) + ' Inc':<28} {lettres(i):<9} 0.{50 + i % 40}       2.50"
def moat(puce_moat=133, trou=False, n=40):
    """Deux tableaux cote a cote, en-tete des retraits sur trois lignes, comme le vrai."""
    L = ["Reconstituted Index Sub-Portfolio                                    Added Index Constituents"]
    for i in range(n):
        if trou and i == 7: continue
        g = f"{gauche(i):<69}"
        if i < 3: g += f"{i + 1:<10} {'Societe ' + lettres(i) + (' Incorporated*' if i else ' Inc'):<42} {lettres(i):<16} 0.{50 + i % 40}                 P/FV"
        if i == 5: g += "Removed Index Constituents                                      Failed Screen (Reason for Removal)"
        if i == 6: g = f"{g:<131}Moat           Price/Fair"
        if i == 7: g = f"{g} {'Name':<46} {'Ticker':<44} Other"
        if i == 8: g = f"{g:<130}Rating           Value"
        if i in (10, 11): g = f"{g}{i - 9:<10} {'Sortie ' + 'AB'[i - 10] + ' Holdings':<35} {'S' + 'AB'[i - 10]:<10}"; g = f"{g:<{puce_moat if i == 11 else 150}}•"
        L.append(g)
    L += ["Next 10 Potential Index Constituents", " Name                                    Ticker       Fair Value", " 1       Attente Un Inc                  AUN          0.81", " 2       Attente Deux Group              ADG          0.81",
          "Index Holdings", "1        Societe AAX Inc              AAX      2.89     31     Autre Inc         AUT      1.38", PIED]
    return "\n".join(L)
date, L = P.lire("MOAT", moat()); G = {r["tk"]: r for r in L}
ok(date == "2026-12-04" and len(L) == 44, f"date et {len(L)} lignes")
ok(G["AAX"]["statut"] == "ajouté" and G["ABX"]["statut"] == "ajouté" and G["AEX"]["statut"] == "présent" and G["AEX"]["v"] == .54 and G["AEX"]["moat"] == "Wide", "portefeuille et entrees, meme si le nom est abrege")
ok(G["SA"]["statut"] == "retiré" and G["SA"]["motif"] == "P/FV" and G["SB"]["motif"] == "moat" and G["SB"]["v"] is None, "retraits : trop chere contre moat")
ok(G["AUN"]["statut"] == "en attente" and "AUT" not in G, "prochains gardes, avoirs ignores")
refuse("MOAT", moat(trou=True), "ligne manquante")
refuse("MOAT", moat(puce_moat=141), "puce entre deux colonnes")
refuse("MOAT", moat(n=20), "portefeuille a moitie lu")
refuse("MOAT", moat().replace("Price/Fair Value as of December 4, 2026", ""), "date absente")
refuse("MOAT", moat().replace("0.54 ", "5.40 "), "P/FV invraisemblable")
refuse("MOAT", "page de maintenance", "autre document")

SM = "\n".join([f"{i + 1:<6} {'Societe ' + lettres(i) + ' Inc.':<24} {lettres(i):<8} {'Wide' if i % 3 else 'Narrow':<9} 0.{50 + i % 40}      1.33      " + (f"{i + 39:<9} {'Longue Societe ' + lettres(i + 38) + ' Holdings'} {lettres(i + 38):<13} Narrow         0.{50 + i % 40}    1.33" if i < 37 else "") for i in range(38)]
               + ["Added Index Constituents", f"    1       Societe {lettres(1)} Inc.      {lettres(1)}      Wide      0.51           Other*", "Removed Index Constituents                       Failed Screen (Reason for Removal)", " Name                  Ticker       Moat Rating        Price/        Momentum",
                  "                                                   Fair Value", " 1     Perdue Corp.    PRD             •", PIED])
_, S = P.lire("SMOT", SM); H = {r["tk"]: r for r in S}
ok(len(S) == 76 and H[lettres(0)]["moat"] == "Narrow" and H[lettres(1)]["moat"] == "Wide" and H[lettres(1)]["statut"] == "ajouté" and H["PRD"]["motif"] == "moat", "SMOT : moat lu ligne a ligne, nom long colle au symbole")

MI = "\n".join([f"{i + 1:<4} {'Kabushiki ' + lettres(i):<46} {6000 + i:<20} Japan                  Consumer Cyclical            0.{50 + i % 40}               2.50" for i in range(39)] + ["40   Sf Express Ltd Shs A                           2352                 China                  Industrials                  0.80               2.50"]
               + ["Removed Index Constituents", "                                                          Failed Screen (Reason for Removal)", "                                                                                           Price / Fair       Country", " Name                      Country          Moat Rating            Momentum                                                 Other",
                  "                                                                                              Value           Capping", " 1      Vieille Banque PLC      United Kingdom          •", " 2      Trop Chere SA       France" + " " * 65 + "•", " 3      Grand Pays AG       Germany" + " " * 80 + "•", PIED])
_, I = P.lire("MOTI", MI); J = {r["nom"]: r for r in I}
ok(J["Vieille Banque PLC"]["motif"] == "moat" and J["Trop Chere SA"]["motif"] == "P/FV" and J["Grand Pays AG"]["motif"] == "pays" and J["Sf Express Ltd Shs A"]["pays"] == "China", f"MOTI : motifs {[r['motif'] for r in I if r['motif']]}")

BASE = {"2352.HK": "Autre Chose Ltd", "002352.SZ": "Sf Express Co Ltd", "EKTAB.ST": "Elekta Ab", "BA.L": "Bae Systems Plc", "0700.HK": "Tencent Holdings Ltd", "SGX.SI": "Singapore Exchange Ltd", "STE.SI": "Singapore Technologies Engineering", "BF-B": "Brown-Forman", "DSY.PA": "Dassault Systemes Se", "AM.PA": "Dassault Aviation", "MC.PA": "LVMH Moët Hennessy"}
r = lambda nom, tk, pays: P.rapprocher(dict(nom=nom, tk=tk, pays=pays), BASE)
ok(r("Sf Express Shs A", "2352", "China") == "002352.SZ" and r("Tencent Holdings Ltd", "700", "China") == "0700.HK", "numero chinois : la place se verifie par le nom")
ok(r("Elekta AB", "EKTA B", "Sweden") == "EKTAB.ST" and r("BAE Systems", "BA", "United Kingdom") == "BA.L" and r("Brown-Forman", "BF/B", "United States") == "BF-B", "symboles a deux morceaux")
ok(r("Dassault Systemes SE Shs", None, "France") == "DSY.PA" and r("Dassault", None, "France") is None and r("Singapore Exchange Ltd", None, "Singapore") == "SGX.SI" and r("Lvmh Moet Hennessy", None, "France") == "MC.PA", "nom seul : le meilleur, sinon rien")
ok(r("Inconnue Inc", "ZZZZ", "United States") is None, "hors base : rien")

db = sqlite3.connect(":memory:"); db.row_factory = sqlite3.Row
def q(sql, params=None, lignes=0, table=None): return [{"results": [dict(x) for x in db.execute(sql, params or [])]}]
q(P.SCHEMA); base = {r["tk"]: r["nom"] for r in L if r["tk"] != "AFX"}
n, inc = P.ecrire("MOAT", date, L, base, q); P.ecrire("MOAT", "2027-03-05", L, base, q); P.ecrire("MOAT", date, [dict(L[0], v=9)], base, q)
R = q("SELECT COUNT(*) n, MAX(p_fv) m, COUNT(DISTINCT date_pfv) d FROM vaneck_pfv")[0]["results"][0]
ok(n == 43 and len(inc) == 1 and R == {"n": 86, "m": .89, "d": 2}, f"un trimestre par date, jamais reecrit : {n} {inc} {R}")
sys.exit(1 if ko else 0)
