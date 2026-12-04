/**
 * Public bettor pages: a bettor's record, the leaderboard and private groups.
 * Every number comes from onchain trades the indexer reads; every bet links
 * to the transactions behind it, so a record can be checked, not just trusted.
 */
import { useEffect, useState, type ReactNode } from "react";
import type { UiWalletAccount } from "@wallet-standard/react";
import { IconCheck, IconCopy, IconExternalLink, IconTrophy, IconUsers } from "@tabler/icons-react";
import { OutcomeSet } from "@predictorial/sdk";
import { explorerTx } from "../chain/onchain";
import { useDevnetAccount } from "../chain/useTx";
import { NameForm } from "../components/NameForm";
import { signError, Signer } from "../components/Sign";
import { WalletButton } from "../components/WalletButton";
import { RPC_URL } from "../config";
import { displayName, fixTeams, liveOpen, noLabel, phaseOf, type Market } from "../data/markets";
import { legsOf } from "../data/pool";
import {
  createGroup,
  fetchBettor,
  fetchGroup,
  fetchLeaderboard,
  joinGroup,
  leaveGroup,
  type BetRecord,
  type Bettor,
  type BettorSummary,
  type GroupView,
  type RecordTotals,
} from "../data/social";
import type { Pick } from "../sim/combo";
import { shortAddr, usdc, usdcSigned } from "../format";
import { TeamBadge } from "./bits";
import { Empty } from "./Home";

/** Copy a bet into the slip; `ref` is credited on the trade. */
export type OnCopy = (market: Market, picks: Pick[], ref: string) => void;

function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    load()
      .then((d) => live && setData(d))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}

const who = (b: { owner: string; name: string | null }) => b.name ?? shortAddr(b.owner);
const roi = (t: RecordTotals) => (t.roiBps === null ? "–" : `${t.roiBps > 0 ? "+" : ""}${(t.roiBps / 100).toFixed(1)}%`);
const tone = (v: bigint) => (v > 0n ? "up" : v < 0n ? "down" : "");

function CopyText({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="link-btn copy-text"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        } catch {
          window.prompt("Copy", text);
        }
      }}
    >
      {done ? <IconCheck size={14} aria-hidden /> : <IconCopy size={14} aria-hidden />}
      {done ? "Copied" : label}
    </button>
  );
}

// ---- profile -------------------------------------------------------------------

export function Profile({ address, markets, now, onCopy }: { address: string; markets: Market[] | null; now: number; onCopy: OnCopy }) {
  const { account } = useDevnetAccount();
  const { data, error, reload } = useLoad(() => fetchBettor(address), [address]);
  const mine = account?.address === address;
  const [editing, setEditing] = useState(false);

  if (error) return <Empty title="Couldn't load this record">{error}</Empty>;
  if (!data)
    return (
      <div className="profile" aria-busy="true">
        <div className="profile-head skeleton-card" />
      </div>
    );
  const t = data.totals;
  const open = data.bets.filter((b) => b.result === "open" || b.result === "pending");
  const done = data.bets.filter((b) => b.result !== "open" && b.result !== "pending");

  return (
    <div className="profile">
      <header className="profile-head">
        <TeamBadge name={data.name ?? address.slice(0, 2)} size={56} />
        <div className="profile-id">
          <h1 className="page-title">{who(data)}</h1>
          <p className="profile-addr">
            <a href={explorerAccount(address)} target="_blank" rel="noreferrer" title="This wallet on Solana Explorer">
              {shortAddr(address)} <IconExternalLink size={13} aria-hidden />
            </a>
            <CopyText text={`${window.location.origin}${window.location.pathname}#/u/${address}`} label="Copy profile link" />
            {mine && !editing && (
              <button type="button" className="link-btn" onClick={() => setEditing(true)}>
                {data.name ? "Change name" : "Set a username"}
              </button>
            )}
          </p>
          {data.groups.length > 0 && (
            <p className="profile-groups">
              <IconUsers size={15} aria-hidden />
              {data.groups.map((g) => (
                <a key={g.id} href={`#/g/${g.id}`}>
                  {g.name}
                </a>
              ))}
            </p>
          )}
        </div>
      </header>
      {mine && editing && account && (
        <div className="profile-edit">
          <NameForm
            account={account}
            current={data.name}
            cancel="Cancel"
            onDone={(n) => {
              setEditing(false);
              if (n) reload();
            }}
          />
        </div>
      )}

      <dl className="record-stats">
        <Stat label="Settled P&L" value={usdcSigned(t.settledPnl)} tone={tone(t.settledPnl)} />
        <Stat label="Return" value={roi(t)} hint="Settled P&L over the stake on settled bets" />
        <Stat label="Won · lost" value={`${t.won} · ${t.lost}`} />
        <Stat label="Open bets" value={String(t.open)} hint={t.open ? `Worth ${usdcSigned(t.pnl - t.settledPnl)} vs. stake if cashed out now` : undefined} />
      </dl>
      {data.copies.trades > 0 && (
        <p className="note ok copies">
          {data.copies.copiers} {data.copies.copiers === 1 ? "bettor" : "bettors"} copied {data.copies.trades === 1 ? "a slip" : `${data.copies.trades} slips`} from here, earning {usdc(data.copies.earned)} USDC in referral fees.
        </p>
      )}
      <p className="fine">Built from onchain trades on Solana devnet. Each bet links to the transactions behind it, so anyone can check this record.</p>

      {data.bets.length === 0 ? (
        <Empty title="No bets yet">{mine ? <>Pick a game on the <a href="#/sports">games page</a> to start your record.</> : "This wallet hasn't placed a bet yet."}</Empty>
      ) : (
        <>
          {open.length > 0 && <BetSection title="Open" bets={open} markets={markets} now={now} owner={data} mine={mine} onCopy={onCopy} />}
          {done.length > 0 && <BetSection title="Settled" bets={done} markets={markets} now={now} owner={data} mine={mine} onCopy={onCopy} />}
        </>
      )}
    </div>
  );
}

function explorerAccount(address: string) {
  return explorerTx(RPC_URL, address).replace("/tx/", "/address/");
}

function Stat({ label, value, tone, hint }: { label: string; value: string; tone?: string; hint?: string }) {
  return (
    <div title={hint}>
      <dt>{label}</dt>
      <dd className={tone}>{value}</dd>
    </div>
  );
}

const RESULT: Record<BetRecord["result"], [string, string]> = {
  open: ["Open", "soon"],
  pending: ["Awaiting result", "done"],
  won: ["Won", "won"],
  lost: ["Lost", "done"],
  cashed: ["Cashed out", "done"],
  void: ["Refunded", "done"],
};

function BetSection(p: { title: string; bets: BetRecord[]; markets: Market[] | null; now: number; owner: Bettor; mine: boolean; onCopy: OnCopy }) {
  return (
    <section className="section">
      <h2 className="section-title">
        {p.title} <span className="count">{p.bets.length}</span>
      </h2>
      <ul className="bet-list">
        {p.bets.map((b) => (
          <RecordRow key={b.position} bet={b} {...p} />
        ))}
      </ul>
    </section>
  );
}

function RecordRow({ bet: b, markets, now, owner, mine, onCopy }: { bet: BetRecord; markets: Market[] | null; now: number; owner: Bettor; mine: boolean; onCopy: OnCopy }) {
  const m = markets?.find((x) => x.address === b.cluster) ?? null;
  // Games that left the board keep their name and labels in the indexer.
  const game = owner.games[b.cluster];
  const names = m ? legsOf(m).map((l) => l.yesLabel) : game ? game.legs.map((l) => fixTeams(l, game.category)) : null;
  const title = m ? displayName(m) : game ? fixTeams(game.name, game.category) : null;
  const set = OutcomeSet.fromHex(b.set);
  const raw = names ? set.picks(names.length, set) : null;
  const picks: Pick[] | null = raw ? raw.map((x) => (x === null ? null : x ? "yes" : "no")) : null;
  const lines = names && picks ? picks.map((pk, i) => (pk ? (pk === "yes" ? names[i] : noLabel(names[i])) : null)).filter((x): x is string => !!x) : ["Custom combo"];
  const canCopy = !mine && m && picks && (phaseOf(m, now) === "upcoming" || liveOpen(m, now));
  const [label, cls] = RESULT[b.result];
  const settled = b.result !== "open" && b.result !== "pending";

  return (
    <li className={`bet ${b.result === "won" ? "won" : b.result === "lost" ? "lost" : ""}`}>
      <div className="bet-head">
        {m ? <a href={`#/m/${m.address}`}>{title}</a> : <span className="bet-game">{title ?? `Pool ${b.cluster.slice(0, 4)}…`}</span>}
        <span className={`pill ${cls}`}>{label}</span>
      </div>
      <ul className="bet-picks">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <dl className="bet-nums">
        <div>
          <dt>Staked</dt>
          <dd>{usdc(b.staked > 0n ? b.staked : 0n)}</dd>
        </div>
        <div>
          <dt>{settled ? "P&L" : "Pays"}</dt>
          <dd className={settled ? tone(b.pnl) : ""}>{settled ? usdcSigned(b.pnl) : usdc(b.shares)}</dd>
        </div>
      </dl>
      <div className="bet-actions">
        {canCopy && (
          <button type="button" className="btn primary small" onClick={() => onCopy(m, picks, owner.owner)}>
            <IconCopy size={16} aria-hidden />
            Copy this bet
          </button>
        )}
        <span className="tx-links">
          {b.sigs.slice(-3).map((s, i, all) => (
            <a key={s} href={explorerTx(RPC_URL, s)} target="_blank" rel="noreferrer">
              {all.length > 1 ? `Tx ${b.sigs.length - all.length + i + 1}` : "Transaction"} <IconExternalLink size={13} aria-hidden />
            </a>
          ))}
        </span>
      </div>
    </li>
  );
}

// ---- leaderboard and groups -----------------------------------------------------

function BettorTable({ rows, highlight, by }: { rows: BettorSummary[]; highlight?: string; by: "roi" | "pnl" }) {
  return (
    <div className="board-wrap">
      <table className="board">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Bettor</th>
            <th scope="col" className="num">
              {by === "roi" ? "Return" : "P&L"}
            </th>
            <th scope="col" className="num">
              Settled P&L
            </th>
            <th scope="col" className="num">
              Won · lost
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.owner} className={r.owner === highlight ? "me" : ""}>
              <td className="rank">{i + 1}</td>
              <td>
                <a href={`#/u/${r.owner}`} className="board-who">
                  <TeamBadge name={r.name ?? r.owner.slice(0, 2)} size={26} />
                  {who(r)}
                </a>
              </td>
              <td className={`num strong ${by === "pnl" ? tone(r.totals.pnl) : ""}`}>{by === "roi" ? roi(r.totals) : usdcSigned(r.totals.pnl)}</td>
              <td className={`num ${tone(r.totals.settledPnl)}`}>{usdcSigned(r.totals.settledPnl)}</td>
              <td className="num">
                {r.totals.won} · {r.totals.lost}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Leaders() {
  const { account } = useDevnetAccount();
  const board = useLoad(fetchLeaderboard, []);
  return (
    <div className="leaders">
      <h1 className="page-title">
        <IconTrophy size={34} aria-hidden />
        Leaderboard
      </h1>
      <p className="lede">Ranked by return on settled bets. You need three settled bets to appear, so one lucky combo doesn't top the board.</p>
      {board.error ? (
        <Empty title="Couldn't load the leaderboard">{board.error}</Empty>
      ) : !board.data ? (
        <div className="board-wrap skeleton-card" aria-busy="true" />
      ) : board.data.length === 0 ? (
        <Empty title="Nobody qualifies yet">The board fills once bettors have three settled bets. Place a few combos and check back after the games.</Empty>
      ) : (
        <BettorTable rows={board.data} highlight={account?.address} by="roi" />
      )}
      <MyGroups account={account} />
    </div>
  );
}

function MyGroups({ account }: { account: UiWalletAccount | null }) {
  const me = useLoad(() => (account ? fetchBettor(account.address) : Promise.resolve(null)), [account?.address]);
  return (
    <section className="section groups">
      <h2 className="section-title">
        <IconUsers size={22} aria-hidden /> Groups
      </h2>
      <p className="lede">A private table for your friends: everyone's record side by side, ranked by P&L. Share the link to invite them.</p>
      {!account ? (
        <div className="empty">
          <b>Connect a wallet to start a group</b>
          <WalletButton />
        </div>
      ) : (
        <>
          {me.data && me.data.groups.length > 0 && (
            <ul className="group-list">
              {me.data.groups.map((g) => (
                <li key={g.id}>
                  <a href={`#/g/${g.id}`}>{g.name}</a>
                </li>
              ))}
            </ul>
          )}
          <NewGroup account={account} />
        </>
      )}
    </section>
  );
}

function NewGroup({ account }: { account: UiWalletAccount }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = name.trim().length >= 3 && name.trim().length <= 32;
  return (
    <Signer account={account} fallback={<p className="note">This wallet can't sign messages, so it can't create groups.</p>}>
      {(sign) => (
        <form
          className="group-new"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valid) return;
            setBusy(true);
            setError(null);
            try {
              const g = await createGroup(account.address, name.trim(), sign);
              window.location.hash = `#/g/${g.id}`;
            } catch (err) {
              setError(signError(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="name-input">
            <span>New group</span>
            <input value={name} maxLength={32} placeholder="e.g. Sunday crew" onChange={(e) => setName(e.target.value)} />
          </label>
          <button type="submit" className="btn primary" disabled={!valid || busy}>
            {busy ? "Check your wallet…" : "Create group"}
          </button>
          {error && <p className="note warn">{error}</p>}
        </form>
      )}
    </Signer>
  );
}

export function Group({ id }: { id: string }) {
  const { account } = useDevnetAccount();
  const g = useLoad(() => fetchGroup(id), [id]);
  if (g.error) return <Empty title={g.error === "Not found" ? "No group here" : "Couldn't load this group"}>{g.error === "Not found" ? "The link may be wrong, or everyone left the group." : g.error}</Empty>;
  if (!g.data)
    return (
      <div className="leaders" aria-busy="true">
        <div className="board-wrap skeleton-card" />
      </div>
    );
  const group = g.data;
  const member = !!account && group.members.some((m) => m.owner === account.address);
  return (
    <div className="leaders">
      <h1 className="page-title">
        <IconUsers size={34} aria-hidden />
        {group.name}
      </h1>
      <p className="lede">
        {group.members.length} {group.members.length === 1 ? "member" : "members"}, ranked by P&L including open bets.{" "}
        <CopyText text={`${window.location.origin}${window.location.pathname}#/g/${group.id}`} label="Copy invite link" />
      </p>
      <BettorTable rows={group.members} highlight={account?.address} by="pnl" />
      <div className="group-foot">
        {!account ? <WalletButton label="Connect to join" /> : <Membership account={account} group={group} member={member} onChange={g.reload} />}
      </div>
    </div>
  );
}

function Membership({ account, group, member, onChange }: { account: UiWalletAccount; group: GroupView; member: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = (fn: () => Promise<unknown>) => async () => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChange();
    } catch (e) {
      setError(signError(e));
    } finally {
      setBusy(false);
    }
  };
  const wrap = (node: ReactNode) => (
    <>
      {node}
      {error && <p className="note warn">{error}</p>}
    </>
  );
  return (
    <Signer account={account} fallback={<p className="note">This wallet can't sign messages, so it can't join groups.</p>}>
      {(sign) =>
        wrap(
          member ? (
            <button type="button" className="btn ghost" disabled={busy} onClick={act(() => leaveGroup(account.address, group.id, sign))}>
              {busy ? "Check your wallet…" : "Leave group"}
            </button>
          ) : (
            <button type="button" className="btn primary" disabled={busy} onClick={act(() => joinGroup(account.address, group.id, sign))}>
              {busy ? "Check your wallet…" : "Join group"}
            </button>
          ),
        )
      }
    </Signer>
  );
}
