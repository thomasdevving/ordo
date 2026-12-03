"""Download football-data.co.uk results and odds for the top five European
leagues, seasons 2019/20 to 2024/25, into data/raw/<DIV>_<SEASON>.csv.

    python3 scripts/fetch_football_data.py            # skip files already present
    python3 scripts/fetch_football_data.py --force    # download again

Then run the back-test on them with --data csv.
"""

import argparse
import os
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))

from combo_amm.data import DEFAULT_RAW_DIR, LEAGUES, SEASONS  # noqa: E402

URL = "https://www.football-data.co.uk/mmz4281/{season}/{div}.csv"


def fetch(out_dir: str, force: bool = False, pause: float = 1.0) -> int:
    os.makedirs(out_dir, exist_ok=True)
    failures = 0
    for season in SEASONS:
        for div in LEAGUES:
            path = os.path.join(out_dir, f"{div}_{season}.csv")
            if os.path.exists(path) and not force:
                print(f"have  {path}")
                continue
            url = URL.format(season=season, div=div)
            req = urllib.request.Request(url, headers={"User-Agent": "combo-amm-backtest/0.3"})
            try:
                with urllib.request.urlopen(req, timeout=60) as resp:
                    body = resp.read()
            except (urllib.error.URLError, TimeoutError) as e:
                print(f"FAIL  {url}: {e}", file=sys.stderr)
                failures += 1
                continue
            if not body.lstrip().startswith((b"Div", b"\xef\xbb\xbfDiv")):
                print(f"FAIL  {url}: unexpected content", file=sys.stderr)
                failures += 1
                continue
            with open(path, "wb") as f:
                f.write(body)
            print(f"saved {path} ({len(body):,} bytes)")
            time.sleep(pause)
    return failures


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=DEFAULT_RAW_DIR)
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    return 1 if fetch(args.out, args.force) else 0


if __name__ == "__main__":
    raise SystemExit(main())
