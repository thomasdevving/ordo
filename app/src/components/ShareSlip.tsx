import { useState } from "react";
import { IconBrandX, IconCheck, IconCopy, IconShare3 } from "@tabler/icons-react";
import { comboCardUrl, sharePageUrl, type ComboLink, type OutcomeSet } from "@predictorial/sdk";
import type { Address } from "@solana/kit";
import { BLINKS_URL } from "../config";
import { useDevnetAccount } from "../chain/useTx";

interface Props {
  cluster: string;
  set: OutcomeSet;
  /** Whole USDC the friend's Blink suggests. */
  stake: number | null;
  /** "Nashville win + Over 5.5 goals" */
  label: string;
  odds: string;
}

/**
 * Turns the slip into a Blink: a link that renders the combo, its price and
 * stake buttons in any Blink-aware wallet or feed, so a friend can bet it
 * without opening the app. The sharer's wallet is the referrer.
 */
export function ShareSlip({ cluster, set, stake, label, odds }: Props) {
  const { account } = useDevnetAccount();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const link: ComboLink = {
    cluster: cluster as Address,
    set,
    ...(stake && stake >= 1 ? { amount: Math.round(stake) } : {}),
    ...(account ? { ref: account.address as Address } : {}),
  };
  const url = sharePageUrl(BLINKS_URL, link);
  const card = comboCardUrl(BLINKS_URL, link);
  const text = `${label} at ${odds} on Predictorial. Bet it straight from this Blink (Solana devnet, test USDC):`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      window.prompt("Copy this link", url);
    }
  };
  const native = typeof navigator !== "undefined" && "share" in navigator;

  return (
    <div className={`share-slip ${open ? "open" : ""}`}>
      <button type="button" className="btn ghost block share-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <IconShare3 size={18} aria-hidden />
        Share as a Blink
      </button>
      {open && (
        <div className="share-box">
          <div className={`share-card ${loaded ? "loaded" : ""}`}>
            <img src={card} alt={`Preview: ${label}, ${odds}`} width={800} height={800} onLoad={() => setLoaded(true)} />
          </div>
          <p className="fine">
            Friends with a Blink-aware wallet (Phantom, Backpack, Solflare) can bet it right from the post. Everyone else opens it here.
            {account ? " Bets placed through your link pay you a share of the fee." : ""}
          </p>
          <div className="share-actions">
            <button type="button" className="btn primary" onClick={() => void copy()}>
              {copied ? <IconCheck size={18} aria-hidden /> : <IconCopy size={18} aria-hidden />}
              {copied ? "Copied" : "Copy link"}
            </button>
            <a className="btn ghost" href={`https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`} target="_blank" rel="noreferrer">
              <IconBrandX size={18} aria-hidden />
              Post
            </a>
            {native && (
              <button type="button" className="btn ghost icon-only" aria-label="More ways to share" onClick={() => void navigator.share({ title: "Predictorial combo", text, url }).catch(() => {})}>
                <IconShare3 size={18} aria-hidden />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
