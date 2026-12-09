"""Diagnostic lecture seule : Yahoo fundamentals-timeseries avec cookie + crumb (comme le serveur)."""
import time, requests
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
s = requests.Session(); s.headers.update({"User-Agent": UA})
for u in ("https://fc.yahoo.com", "https://finance.yahoo.com/quote/MSFT"):
    try: r = s.get(u, timeout=20, allow_redirects=True); print("amorce", u, r.status_code, len(s.cookies))
    except Exception as e: print("amorce", u, "échec", e)
c = s.get("https://query1.finance.yahoo.com/v1/test/getcrumb", timeout=20); crumb = c.text.strip(); print("crumb", c.status_code, repr(crumb[:20]))
fin = int(time.time())
for sym, typ in (("MSFT", "annualTotalRevenue"), ("AAPL", "annualTotalRevenue"), ("MSFT", "annualTotalRevenue,annualOperatingIncome")):
    for hote in ("query1", "query2"):
        u = f"https://{hote}.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{sym}?symbol={sym}&type={typ}&merge=false&period1=493590046&period2={fin}&crumb={crumb}"
        r = s.get(u, timeout=20)
        print("\n==", hote, sym, typ, "HTTP", r.status_code, len(r.text)); print(r.text[:900])
