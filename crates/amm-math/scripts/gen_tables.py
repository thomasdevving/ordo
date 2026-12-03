"""Regenerate src/tables.rs. Run from crates/amm-math: python3 scripts/gen_tables.py > src/tables.rs"""
from decimal import Decimal, getcontext

getcontext().prec = 60
ONE = Decimal(2) ** 62


def q(v):
    return int((v * ONE).to_integral_value())


def arr(name, xs):
    lines = [f"pub const {name}: [u128; 64] = ["]
    for i in range(0, 64, 4):
        lines.append("    " + ", ".join(str(x) for x in xs[i : i + 4]) + ",")
    lines.append("];")
    return "\n".join(lines) + "\n"


def main():
    ln2 = Decimal(2).ln()
    exp2 = [q(Decimal(2) ** (Decimal(j) / 64)) for j in range(64)]
    lnt = [q((1 + Decimal(j) / 64).ln()) for j in range(64)]
    inv = [q(1 / (1 + Decimal(j) / 64)) for j in range(64)]
    out = "//! Lookup tables in Q62, produced by `scripts/gen_tables.py`.\n\n"
    out += arr("EXP2_TABLE", exp2) + "\n" + arr("LN_TABLE", lnt) + "\n" + arr("INV_TABLE", inv)
    out += f"\npub const LN2: u128 = {q(ln2)};\npub const LOG2_E: u128 = {q(1 / ln2)};\n"
    print(out, end="")


if __name__ == "__main__":
    main()
