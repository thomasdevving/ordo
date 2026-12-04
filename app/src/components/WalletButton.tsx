import { useEffect, useRef, useState } from "react";
import { useSelectedWalletAccount } from "@solana/react";
import { useConnect, useDisconnect, type UiWallet } from "@wallet-standard/react";
import { IconLogout, IconWallet } from "@tabler/icons-react";
import { shortAddr } from "../format";
import { useName } from "../data/social";

function ConnectOption({ wallet, onDone }: { wallet: UiWallet; onDone: () => void }) {
  const [, setSelected] = useSelectedWalletAccount();
  const [isConnecting, connect] = useConnect(wallet);
  const [error, setError] = useState<string | null>(null);
  return (
    <li>
      <button
        type="button"
        className="wallet-option"
        disabled={isConnecting}
        onClick={async () => {
          setError(null);
          try {
            const accounts = await connect();
            if (accounts[0]) {
              setSelected(accounts[0]);
              onDone();
            }
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          }
        }}
      >
        {wallet.icon && <img src={wallet.icon} alt="" width={18} height={18} />}
        {isConnecting ? `Connecting ${wallet.name}…` : wallet.name}
      </button>
      {error && <span className="note warn">{error}</span>}
    </li>
  );
}

function Disconnect({ wallet }: { wallet: UiWallet }) {
  const [, setSelected] = useSelectedWalletAccount();
  const [isDisconnecting, disconnect] = useDisconnect(wallet);
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label="Disconnect wallet"
      title="Disconnect"
      disabled={isDisconnecting}
      onClick={async () => {
        await disconnect().catch(() => undefined);
        setSelected(undefined);
      }}
    >
      <IconLogout size={18} />
    </button>
  );
}

/** Header control: lists Wallet Standard wallets, shows the connected account. */
export function WalletButton({ label = "Connect wallet", block = false }: { label?: string; block?: boolean }) {
  const [selected, , wallets] = useSelectedWalletAccount();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  // Close on Escape or a click outside the menu.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onDown = (e: MouseEvent) => menu.current && !menu.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const owner = selected ? wallets.find((w) => w.accounts.some((a) => a.address === selected.address)) : undefined;
  const name = useName(selected?.address);

  if (selected) {
    return (
      <div className="wallet-connected">
        <a className="wallet-addr" href={`#/u/${selected.address}`} title={`${selected.address} · your public record`}>
          <IconWallet size={16} aria-hidden />
          {name ?? shortAddr(selected.address)}
        </a>
        {owner && <Disconnect wallet={owner} />}
      </div>
    );
  }
  return (
    <div className={`wallet-menu ${block ? "block" : ""}`} ref={menu}>
      <button type="button" className={`btn ${block ? "primary block" : "light"}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <IconWallet size={18} aria-hidden />
        {label === "Connect wallet" ? (
          <span>
            Connect<span className="hide-sm"> wallet</span>
          </span>
        ) : (
          label
        )}
      </button>
      {open && (
        <ul className="wallet-list">
          {wallets.length === 0 && <li className="wallet-none">No Solana wallet found. Install Phantom, Solflare or Backpack, then reload.</li>}
          {wallets.map((w) => (
            <ConnectOption key={w.name} wallet={w} onDone={() => setOpen(false)} />
          ))}
        </ul>
      )}
    </div>
  );
}
