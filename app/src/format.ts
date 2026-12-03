const usdFmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Base units (6 decimals) to "1,234.56". */
export function usdc(v: bigint | number): string {
  const n = typeof v === "bigint" ? Number(v) / 1e6 : v / 1e6;
  return usdFmt.format(n);
}

export function usdcSigned(v: bigint | number): string {
  const n = typeof v === "bigint" ? Number(v) : v;
  return (n > 0 ? "+" : n < 0 ? "−" : "") + usdc(Math.abs(n));
}

export function pct(p: number, digits = 1): string {
  if (!Number.isFinite(p)) return "–";
  return `${(p * 100).toFixed(digits)}%`;
}

export function pts(d: number): string {
  const v = d * 100;
  return `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)} pts`;
}

export function shares(v: bigint): string {
  return usdFmt.format(Number(v) / 1e6);
}

export function parseUsdc(text: string): bigint | null {
  const t = text.replace(/,/g, "").trim();
  if (!/^\d*(\.\d{0,6})?$/.test(t) || t === "" || t === ".") return null;
  const [whole, frac = ""] = t.split(".");
  return BigInt(whole || "0") * 1_000_000n + BigInt((frac + "000000").slice(0, 6));
}

export function duration(seconds: number): string {
  if (seconds <= 0) return "kicked off";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

export function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}
