/** Kalshi shortens some city names to keep them unique; spell them out. */
const TEAM_FIXES: Record<string, Record<string, string>> = {
  NFL: { "Los Angeles R": "LA Rams", "Los Angeles C": "LA Chargers", "New York G": "NY Giants", "New York J": "NY Jets" },
  NBA: { "Los Angeles L": "LA Lakers", "Los Angeles C": "LA Clippers", "New York K": "New York" },
  NHL: { "New York R": "NY Rangers", "New York I": "NY Islanders", "Los Angeles K": "LA Kings" },
};

export function fixTeams(text: string, category: string): string {
  const fixes = TEAM_FIXES[category];
  if (!fixes) return text;
  return Object.entries(fixes).reduce((t, [from, to]) => t.split(from).join(to), text);
}

/** The opposite of a leg, in words: "Under 5.5 goals", "Nashville don't win". */
export function noLabel(label: string): string {
  if (/^Over /.test(label)) return label.replace(/^Over /, "Under ");
  const win = /^(.*) win$/.exec(label);
  if (win) return `${win[1]} don't win`;
  const wins = /^(.*) wins by over (.*)$/.exec(label);
  if (wins) return `${wins[1]} don't win by ${wins[2]}`;
  const conf = /^(.*) win the (.*)$/.exec(label);
  if (conf) return `${conf[1]} don't win the ${conf[2]}`;
  if (label === "Both teams score") return "Not both teams score";
  if (label === "Draw") return "No draw";
  const scores = /^(.*) scores( a touchdown)?$/.exec(label);
  if (scores) return `${scores[1]} doesn't score${scores[2] ?? ""}`;
  const plus = /^(.*) (\d+)\+ (points|goals|touchdowns|rebounds|assists)$/.exec(label);
  if (plus) return `${plus[1]} under ${plus[2]} ${plus[3]}`;
  return `Not: ${label}`;
}
