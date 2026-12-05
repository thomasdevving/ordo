/** Hash routes, so the static Vercel build needs no rewrites. */
import { isAddress } from "@solana/kit";
import { useEffect, useState } from "react";

export type Route =
  | { page: "landing" }
  | { page: "home"; category?: string; live?: boolean }
  | { page: "market"; address: string }
  | { page: "bets" }
  | { page: "practice" }
  | { page: "how" }
  | { page: "risks" }
  | { page: "proof" }
  | { page: "favourites" }
  /** A bettor's public record. */
  | { page: "profile"; address: string }
  | { page: "leaders" }
  | { page: "group"; id: string }
  /** A shared combo: loads it into the slip, then opens the game. `ref` is the wallet that shared it. */
  | { page: "combo"; cluster: string; set: string; amount?: number; ref?: string };

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  switch (parts[0]) {
    case "m":
      return parts[1] ? { page: "market", address: parts[1] } : { page: "home" };
    case "sport":
      return { page: "home", category: parts[1] };
    case "live":
      return { page: "home", live: true };
    case "bets":
      return { page: "bets" };
    case "practice":
      return { page: "practice" };
    case "how":
      return { page: "how" };
    case "risks":
    case "rules":
      return { page: "risks" };
    case "favourites":
      return { page: "favourites" };
    case "proof":
      return { page: "proof" };
    case "c":
      return parts[1] && /^[0-9a-f]{64}$/i.test(parts[2] ?? "")
        ? {
            page: "combo",
            cluster: parts[1],
            set: parts[2],
            ...(Number(parts[3]) > 0 ? { amount: Number(parts[3]) } : {}),
            ...(isAddress(parts[4] ?? "") ? { ref: parts[4] } : {}),
          }
        : { page: "home" };
    case "u":
      return ADDRESS.test(parts[1] ?? "") ? { page: "profile", address: parts[1] } : { page: "leaders" };
    case "leaders":
      return { page: "leaders" };
    case "g":
      return /^[\w-]{4,32}$/.test(parts[1] ?? "") ? { page: "group", id: parts[1] } : { page: "leaders" };
    case "sports":
      return { page: "home" };
    default:
      return { page: "landing" };
  }
}

export function href(r: Route): string {
  switch (r.page) {
    case "market":
      return `#/m/${r.address}`;
    case "home":
      return r.live ? "#/live" : r.category ? `#/sport/${encodeURIComponent(r.category)}` : "#/sports";
    case "landing":
      return "#/";
    case "combo":
      return `#/c/${r.cluster}/${r.set}${r.ref ? `/${r.amount ?? 0}/${r.ref}` : r.amount ? `/${r.amount}` : ""}`;
    case "profile":
      return `#/u/${r.address}`;
    case "group":
      return `#/g/${r.id}`;
    default:
      return `#/${r.page}`;
  }
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => {
      setRoute(parseRoute(window.location.hash));
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const go = (r: Route) => {
  window.location.hash = href(r);
};
