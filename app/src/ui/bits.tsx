import type { ReactNode } from "react";
import {
  IconBallAmericanFootball,
  IconBallBasketball,
  IconBallFootball,
  IconCurrencyBitcoin,
  IconIceSkating,
  IconTrophy,
  IconLayoutGrid,
  type Icon,
} from "@tabler/icons-react";
import { kickoffText, liveOpen, odds, phaseOf, type Market } from "../data/markets";

const ICONS: Record<string, Icon> = {
  NBA: IconBallBasketball,
  NFL: IconBallAmericanFootball,
  NHL: IconIceSkating,
  "Premier League": IconBallFootball,
  "Champions League": IconTrophy,
  Crypto: IconCurrencyBitcoin,
};

export function CategoryIcon({ category, size = 18 }: { category: string; size?: number }) {
  const I = ICONS[category] ?? IconLayoutGrid;
  return <I size={size} stroke={1.75} aria-hidden />;
}

/** A team's monogram on a hue derived from its name, so the same team always looks the same. */
export function TeamBadge({ name, size = 28 }: { name: string; size?: number }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const words = name.replace(/[^A-Za-z ]/g, "").split(" ").filter(Boolean);
  const mono = (words.length > 1 ? words[0][0] + words[words.length - 1][0] : name.slice(0, 2)).toUpperCase();
  return (
    <span className="badge" style={{ "--h": h, width: size, height: size, fontSize: size * 0.38 } as React.CSSProperties} aria-hidden>
      {mono}
    </span>
  );
}

/** `paused` overrides the indexer's copy of the pause flag when the pool's own account is at hand. */
export function StatePill({ market, now, paused }: { market: Market; now: number; paused?: boolean }) {
  const phase = phaseOf(market, now);
  if (liveOpen(market, now))
    return (
      <span className="pill live">
        <span className="dot" aria-hidden />
        {(paused ?? market.live?.suspended) ? "Live · paused" : "Live · bet now"}
      </span>
    );
  if (phase === "inplay")
    return (
      <span className="pill live">
        <span className="dot" aria-hidden />
        In play
      </span>
    );
  if (phase === "final") return <span className="pill done">Final</span>;
  if (phase === "void") return <span className="pill done">Void · refunded</span>;
  if (phase === "funding") return <span className="pill">Opening soon</span>;
  const soon = market.closeTime - now < 3 * 3600;
  return <span className={`pill ${soon ? "soon" : ""}`}>{soon ? `Starts in ${kickoffText(market.closeTime, now)}` : kickoffText(market.closeTime, now)}</span>;
}

export function OddsButton({
  label,
  price,
  on,
  disabled,
  onClick,
  wide,
  title,
}: {
  title?: string;
  label: ReactNode;
  price: number;
  on?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  wide?: boolean;
}) {
  return (
    <button type="button" className={`odd ${on ? "on" : ""} ${wide ? "wide" : ""}`} aria-pressed={!!on} disabled={disabled} onClick={onClick} title={title}>
      <span className="odd-label">{label}</span>
      <span className="odd-num">{disabled ? <LockGlyph /> : odds(price)}</span>
    </button>
  );
}

function LockGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-label="closed">
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

export function Money({ v, unit = true }: { v: bigint | number; unit?: boolean }) {
  const n = typeof v === "bigint" ? Number(v) / 1e6 : v / 1e6;
  return (
    <span className="money">
      {n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      {unit && <small> USDC</small>}
    </span>
  );
}

/** Pool size, compact: "$2k", "$10k". */
export function compactUsd(v: bigint): string {
  const n = Number(v) / 1e6;
  return n >= 1000 ? `$${(n / 1000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, "")}k` : `$${n.toFixed(0)}`;
}
