"""Print the Q62 exp/ln lookup tables (including the 1024-entry 2^(-j/1024)
table used by exp2_neg) as Rust consts.

    python3 scripts/gen_tables.py > ../crates/amm-math/src/tables.rs

Tables are computed with 40-digit Decimal arithmetic and rounded half-even
to integers, the same values combo_amm.fixed_point uses.
"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from combo_amm.fixed_point import TABLE_PRECISION, build_tables  # noqa: E402


def rust_array(name: str, xs: list[int], ty: str = "u128") -> str:
    lines = [f"pub const {name}: [{ty}; {len(xs)}] = ["]
    for i in range(0, len(xs), 4):
        lines.append("    " + ", ".join(str(x) for x in xs[i:i + 4]) + ",")
    lines.append("];")
    return "\n".join(lines) + "\n"


def main() -> None:
    t = build_tables(TABLE_PRECISION)
    out = "//! Lookup tables in Q62, produced by `scripts/gen_tables.py`.\n\n"
    out += rust_array("EXP2_TABLE", t["EXP2_TABLE"]) + "\n"
    out += rust_array("LN_TABLE", t["LN_TABLE"]) + "\n"
    out += rust_array("INV_TABLE", t["INV_TABLE"])
    out += "\n/// 2^(-j/1024) for the quote hot path.\n" + rust_array("NEG_EXP2_TABLE", t["NEG_EXP2_TABLE"], "u64")
    out += f"\npub const LN2: u128 = {t['LN2']};\npub const LOG2_E: u128 = {t['LOG2_E']};\n"
    sys.stdout.write(out)


if __name__ == "__main__":
    main()
