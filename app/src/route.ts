/** Hash routes, so the static Vercel build needs no rewrites. */
import { useEffect, useState } from "react";

export type Route =
  | { page: "landing" }
  | { page: "landing-slip" }
  | { page: "home"; category?: string; live?: boolean }
  | { page: "market"; address: string }
  | { page: "bets" }
  | { page: "practice" }
  | { page: "how" };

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
    case "sports":
      return { page: "home" };
    case "landing-slip":
      return { page: "landing-slip" };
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
