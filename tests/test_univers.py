"""Univers international hors reseau : ordre des places, tickers londoniens, places mixtes."""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))
import univers_intl as U
def table(lignes):
    return ("<table><tr><th>No.</th><th>Symbol</th><th>Company Name</th><th>Market Cap</th></tr>"
            + "".join(f"<tr><td>{i}</td><td>{s}</td><td>{n}</td><td>{c}</td></tr>" for i,(s,n,c) in enumerate(lignes,1)) + "</table>")
pages = {
 "euronext-amsterdam": table([("ASML","ASML Holding N.V.","250B"), ("SHELL","Shell plc","180B")]),
 "deutsche-boerse-xetra": table([("SAP","SAP SE","250B"), ("NESR","Nestlé S.A.","200B"), ("ASME","ASML Holding N.V.","250B"), ("EBO","Erste Group Bank AG","20B"),
   ("MRK","Merck KGaA","55B"), ("VOW","Volkswagen AG","41B"), ("VOW3","Volkswagen AG","40B"), ("EOAN","E.ON SE","45B"),
   ("CON","Continental Aktiengesellschaft","14B"), ("APC","Apple Inc.","3000B"), ("ALV","Allianz SE","150B"), ("ALV2","Allianz SE","150B")]),
 "budapest-stock-exchange": table([("EON","E.ON SE","18000B"), ("OTP","OTP Bank Nyrt.","9000B")]),
 "taiwan-stock-exchange": table([("3703","Continental Holdings Corporation","18B")]),
 "six-swiss-exchange": table([("NESN","Nestlé S.A.","200B"), ("ROG","Roche Holding AG","200B")]),
 "toronto-stock-exchange": table([("ROG","Roche Holding AG","300B"), ("CSU","Constellation Software Inc.","90B")]),
 "vienna-stock-exchange": table([("EBS","Erste Group Bank AG","20B")]),
 "prague-stock-exchange": table([("ERBAG","Erste Group Bank AG","20B")]),
 "london-stock-exchange": table([("BA.","BAE Systems plc","60B"), ("SHEL","Shell plc","180B")]),
}
U.decouvrir_chemins = lambda *a: {"bud":"budapest-stock-exchange","twn":"taiwan-stock-exchange","ams":"euronext-amsterdam","etr":"deutsche-boerse-xetra","swx":"six-swiss-exchange","vie":"vienna-stock-exchange","pra":"prague-stock-exchange","lon":"london-stock-exchange","tor":"toronto-stock-exchange"}
U.lire = lambda url, timeout=45: pages[url.rstrip("/").split("/")[-1]]
U.time.sleep = lambda x: None
retenues = []
orig = U.main
sys.argv = ["u", "--places", "tor,etr,ams,swx,vie,pra,lon,bud,twn", "--cap-min", "0"]
# capter les lignes retenues via ecrire
U.ecrire = lambda l: retenues.extend(l)
sys.argv.append("--ecrire")
U.charger_sec = lambda: {"zzz": "X", "merck": "MRK", "apple": "AAPL"}
U.charger_etat = lambda: ({"EON.BD", "VOW.DE"}, {"MRK": 340e9, "AAPL": 3500e9})
sys.argv.append("--d1")
U.main()
print()
t = {l["ticker"]: (l["pays"], l["pea"]) for l in retenues}
for k, v in sorted(t.items()): print(" ", k, v)
ECHECS = []
def ok(c, m):
    print(("  ✅ " if c else "  ❌ ") + m)
    if not c:
        ECHECS.append(m)
ok("BA.L" in t and "BA-.L" not in t, "BAE : BA.L, plus de BA-.L")
ok("NESN.SW" in t and "NESR.DE" in t, "Nestlé sur deux places mixtes : les deux écrites, l'ISIN tranchera (incr12)")
ok("ASML.AS" in t and "ASME.DE" not in t, "ASML : place d'origine avant Xetra")
ok(t.get("NESN.SW") == (None, None), "place mixte : siège et PEA laissés vides")
ok("SAP.DE" in t and t["SAP.DE"] == (None, None), "SAP (Xetra, mixte) : à profiler")
ok(sum(1 for k in t if k.startswith(("EBS","ERBAG","EBO"))) == 3, "Erste sur trois places mixtes : les trois écrites, l'ISIN tranchera")
ok("SHELL.AS" in t and "SHEL.L" in t, "Shell : Amsterdam et Londres écrites, l'ISIN GB gardera Londres (incr12)")
ok(sum(1 for k in t if k.startswith("NESR")) == 1 and "NESN.SW" in t, "Nestlé : la ligne Xetra reste une double mixte")
ok("ROG.SW" in t, "Roche : SIX écrite malgré le certificat de Toronto (Toronto lue en dernier)")
ok("CSU.TO" in t and t["CSU.TO"] == ("CA", False), "Constellation : Toronto reste sa place")
ok("EOAN.DE" in t, "E.ON : Budapest sans comptes ne masque plus Xetra")
ok("VOW3.DE" in t, "Volkswagen : l'ordinaire sans comptes laisse entrer la préférentielle")
ok("ALV.DE" in t and "ALV2.DE" not in t, "deux classes servies sur la même place : la première suffit")
ok("MRK.DE" in t, "Merck KGaA n'est pas Merck & Co (tailles sans rapport)")
ok("CON.DE" in t and "3703.TW" in t, "Continental : l'homonyme de Taïwan ne prend pas sa place")
ok("APC.DE" not in t, "Apple sur Xetra : toujours écartée")
sys.exit(1 if ECHECS else 0)
