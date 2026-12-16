"""Diagnostic des PLACES ABSENTES du screener — lecture seule, aucune ecriture.

16/12/2026 : l'univers couvre 30 places (Europe, Etats-Unis, Japon, Coree,
Taiwan, Canada) mais ni Hong Kong, ni l'Australie, ni l'Inde, ni la Chine, ni
Singapour... Avant d'en ajouter une, on MESURE depuis GitHub, comme le
collecteur : chemin de liste publie sur l'index, nombre de lignes et de
capitalisations, page de comptes d'une societe connue. Chaque constat sort en
annotation (::notice::), lisible par l'API sans le journal complet.
"""
import re, sys, time
sys.path.insert(0, "src")
from univers_intl import lire, extraire, cap_en_nombre  # noqa: E402,F401

# code StockAnalysis -> (motif de liste, societe connue pour la page de comptes)
CANDIDATES = {
    "asx": ("australian-securities-exchange", "CSL"),
    "hkg": ("hong-kong-stock-exchange", "0700"),
    "sgx": ("singapore-exchange", "D05"),
    "nzx": ("new-zealand", "FPH"),
    "nse": ("national-stock-exchange-of-india", "TCS"),
    "bom": ("bombay-stock-exchange", "500325"),
    "sha": ("shanghai-stock-exchange", "600519"),
    "she": ("shenzhen-stock-exchange", "000333"),
    "jse": ("johannesburg-stock-exchange", "NPN"),
    "bvmf": ("b3", "WEGE3"),
    "bmv": ("mexican-stock-exchange", "WALMEX"),
    "tase": ("tel-aviv-stock-exchange", "NICE"),
    "tadawul": ("saudi", "2222"),
    "set": ("stock-exchange-of-thailand", "CPALL"),
    "idx": ("indonesia-stock-exchange", "BBCA"),
    "klse": ("bursa-malaysia", "1155"),
}


def note(txt):
    print("::notice::" + txt.replace("\n", " ")[:900])


def main():
    try:
        liens = sorted(set(re.findall(r'/list/([a-z0-9\-]+)/', lire("https://stockanalysis.com/list/"))))
    except Exception as e:
        note(f"index illisible : {type(e).__name__}")
        liens = []
    note(f"index : {len(liens)} chemins — " + " ".join(l for l in liens if any(
        k in l for k in ("exchange", "bourse", "stock", "b3", "saudi", "bursa", "nzx", "tase", "sgx")))[:850])
    for code, (motif, sym) in CANDIDATES.items():
        chemin = next((l for l in liens if l == motif), None) or next(
            (l for l in sorted(liens, key=len) if motif in l), None)
        etat = f"{code}: chemin {chemin or 'ABSENT'}"
        if chemin:
            try:
                lignes, forme = extraire(lire(f"https://stockanalysis.com/list/{chemin}/"))
                caps = sorted((l["cap"] for l in lignes if l["cap"]), reverse=True)
                etat += (f" · p1 {len(lignes)} lignes, {len(caps)} capi"
                         f" (max {caps[0]:.3g}, min {caps[-1]:.3g})" if caps else f" · p1 {len(lignes)} lignes · {forme}")
                etat += " · ex " + ",".join(l["sym"] for l in lignes[:4])
            except Exception as e:
                etat += f" · liste {type(e).__name__} {str(e)[:60]}"
        for suffixe in ("financials/", "company/"):
            url = f"https://stockanalysis.com/quote/{code}/{sym}/{suffixe}"
            try:
                html = lire(url)
                annees = sorted(set(re.findall(r">(?:FY )?(20[12][0-9])<", html)))
                etat += f" · {suffixe[:-1]} {sym} OK {len(html)//1024} Ko, ex {annees[:1]}..{annees[-1:]}"
            except Exception as e:
                etat += f" · {suffixe[:-1]} {sym} {getattr(e, 'code', type(e).__name__)}"
            time.sleep(0.8)
        note(etat)
        time.sleep(0.8)


if __name__ == "__main__":
    main()
