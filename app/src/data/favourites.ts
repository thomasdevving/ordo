/**
 * Favourite games and teams, kept in this browser only. Starring a team
 * follows all its games; starring a game follows that pool.
 */
import { useCallback, useSyncExternalStore } from "react";

const KEY = "ordo.favourites.v1";
const EVENT = "ordo:favourites";

export interface Favourites {
  games: string[];
  teams: string[];
}

const EMPTY: Favourites = { games: [], teams: [] };
let cache: { raw: string | null; value: Favourites } = { raw: null, value: EMPTY };

function read(): Favourites {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return EMPTY;
  }
  if (raw === cache.raw) return cache.value;
  let value = EMPTY;
  try {
    const v = raw ? (JSON.parse(raw) as Partial<Favourites>) : null;
    const strings = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === "string").slice(0, 500) : []);
    if (v) value = { games: strings(v.games), teams: strings(v.teams) };
  } catch {
    /* a broken entry reads as empty */
  }
  cache = { raw, value };
  return value;
}

function write(next: Favourites) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: favourites last for this page only */
    cache = { raw: JSON.stringify(next), value: next };
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void) {
  const onStorage = (e: StorageEvent) => e.key === KEY && onChange();
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** Team names are compared without case or accents. */
export const teamKey = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

export function useFavourites() {
  const favs = useSyncExternalStore(subscribe, read, () => EMPTY);
  const toggle = useCallback((kind: keyof Favourites, id: string) => {
    const cur = read();
    const key = kind === "teams" ? teamKey(id) : id;
    const list = cur[kind];
    write({ ...cur, [kind]: list.includes(key) ? list.filter((x) => x !== key) : [...list, key] });
  }, []);
  const hasGame = useCallback((address: string) => favs.games.includes(address), [favs]);
  const hasTeam = useCallback((name: string) => favs.teams.includes(teamKey(name)), [favs]);
  return { favs, toggle, hasGame, hasTeam, count: favs.games.length + favs.teams.length };
}

/** A game is followed when it's starred or either team is. */
export function isFollowed(f: Favourites, address: string, teams: [string, string] | null): boolean {
  return f.games.includes(address) || (!!teams && teams.some((t) => f.teams.includes(teamKey(t))));
}
