import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/** Series hues, validated for dark mode on --surface (dataviz validate_palette: all checks pass). */
export const SERIES = { ordo: "#8f6bff", kalshi: "#29b3a6" } as const;

export interface LineSeries {
  key: string;
  label: string;
  color: string;
  points: [number, number][];
}

interface Props {
  series: LineSeries[];
  from: number;
  to: number;
  /** Fixed y range; computed from the data (with a little air) when left out. */
  yDomain?: [number, number];
  yFormat: (v: number) => string;
  /** Text for a time in the tooltip and table. */
  tFormat: (t: number) => string;
  /** Vertical annotations, e.g. kickoff. */
  marks?: { t: number; label: string }[];
  /** A horizontal reference line, e.g. zero P&L. */
  baseline?: number;
  height?: number;
  label: string;
}

const PAD = { top: 12, right: 14, bottom: 24, left: 46 };

/** Last value at or before t (prices hold until they change). */
function valueAt(points: [number, number][], t: number): number | null {
  let lo = 0;
  let hi = points.length - 1;
  if (hi < 0 || points[0][0] > t) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  return points[lo][1];
}

function niceTicks(lo: number, hi: number, count = 4): number[] {
  const span = hi - lo || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count + 0.5) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v / step) * step);
  return out;
}

function timeTicks(from: number, to: number, width: number): { t: number; text: string }[] {
  const span = to - from;
  const n = Math.max(2, Math.min(6, Math.floor(width / 110)));
  const day = span > 1.5 * 86_400;
  const out: { t: number; text: string }[] = [];
  for (let i = 0; i <= n; i++) {
    const t = from + (span * i) / n;
    const d = new Date(t * 1000);
    out.push({
      t,
      text: day ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
    });
  }
  return out;
}

/** A small, quiet line chart: 2px lines, hairline grid, crosshair with one tooltip for every series, and a table view. */
export function LineChart({ series, from, to, yDomain, yFormat, tFormat, marks = [], baseline, height = 220, label }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shown = series.filter((s) => s.points.length);
  const [y0, y1] = useMemo(() => {
    if (yDomain) return yDomain;
    const vals = shown.flatMap((s) => s.points.map((p) => p[1]));
    if (baseline !== undefined) vals.push(baseline);
    if (!vals.length) return [0, 1];
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const air = (hi - lo || Math.abs(hi) || 1) * 0.12;
    return [lo - air, hi + air];
  }, [shown, yDomain, baseline]);

  const w = width - PAD.left - PAD.right;
  const h = height - PAD.top - PAD.bottom;
  const x = (t: number) => PAD.left + ((t - from) / (to - from || 1)) * w;
  const y = (v: number) => PAD.top + (1 - (v - y0) / (y1 - y0 || 1)) * h;

  // Every time any series has a point: the crosshair snaps to these.
  const times = useMemo(() => [...new Set(shown.flatMap((s) => s.points.map((p) => p[0])))].filter((t) => t >= from && t <= to).sort((a, b) => a - b), [shown, from, to]);

  const path = (pts: [number, number][]) => {
    let d = "";
    for (const [t, v] of pts) {
      if (t < from || t > to) continue;
      const px = x(t).toFixed(1);
      // Values hold until the next change, so draw steps.
      d += d ? `H${px}V${y(v).toFixed(1)}` : `M${px},${y(v).toFixed(1)}`;
    }
    // The last value holds to the right edge.
    return d ? `${d}H${x(to).toFixed(1)}` : "";
  };

  const snap = (px: number) => {
    if (!times.length) return null;
    const t = from + ((px - PAD.left) / w) * (to - from);
    let best = times[0];
    for (const c of times) if (Math.abs(c - t) < Math.abs(best - t)) best = c;
    return best;
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(snap(e.clientX - r.left));
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (!times.length) return;
    const i = hover === null ? times.length - 1 : times.indexOf(hover);
    if (e.key === "ArrowLeft") setHover(times[Math.max(0, i - 1)]);
    else if (e.key === "ArrowRight") setHover(times[Math.min(times.length - 1, i + 1)]);
    else if (e.key === "Escape") setHover(null);
    else return;
    e.preventDefault();
  };

  const yTicks = niceTicks(y0, y1);
  const tip = hover === null ? null : { t: hover, rows: shown.map((s) => ({ s, v: valueAt(s.points, hover) })) };
  const tipLeft = hover === null ? 0 : Math.min(Math.max(x(hover) - 90, 0), width - 180);
  // A table view of at most 40 rows, evenly spaced in time.
  const tableTimes = times.length > 40 ? Array.from({ length: 40 }, (_, i) => times[Math.round((i * (times.length - 1)) / 39)]) : times;

  return (
    <div className="lchart" ref={wrap}>
      {shown.length > 1 && (
        <ul className="lchart-legend" aria-hidden>
          {shown.map((s) => (
            <li key={s.key}>
              <span className="key" style={{ background: s.color }} />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={label}
        aria-describedby={`${id}-table`}
        tabIndex={0}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} className="grid" />
            <text x={PAD.left - 8} y={y(v)} className="tick" textAnchor="end" dominantBaseline="middle">
              {yFormat(v)}
            </text>
          </g>
        ))}
        {timeTicks(from, to, w).map((tk, i, all) => (
          <text key={tk.t} x={x(tk.t)} y={height - 6} className="tick" textAnchor={i === 0 ? "start" : i === all.length - 1 ? "end" : "middle"}>
            {tk.text}
          </text>
        ))}
        {baseline !== undefined && <line x1={PAD.left} x2={width - PAD.right} y1={y(baseline)} y2={y(baseline)} className="base" />}
        {marks
          .filter((m) => m.t >= from && m.t <= to)
          .map((m) => (
            <g key={m.label} className="mark">
              <line x1={x(m.t)} x2={x(m.t)} y1={PAD.top} y2={PAD.top + h} />
              <text x={x(m.t) + 5} y={PAD.top + 10}>
                {m.label}
              </text>
            </g>
          ))}
        {shown.map((s) => (
          <path key={s.key} d={path(s.points)} stroke={s.color} className="line" />
        ))}
        {shown.map((s) => {
          const last = [...s.points].reverse().find((p) => p[0] <= to);
          return last && last[0] >= from ? <circle key={s.key} cx={x(Math.min(to, last[0]))} cy={y(last[1])} r={4} fill={s.color} className="end" /> : null;
        })}
        {tip && (
          <g className="cross">
            <line x1={x(tip.t)} x2={x(tip.t)} y1={PAD.top} y2={PAD.top + h} />
            {tip.rows.map(({ s, v }) => (v === null ? null : <circle key={s.key} cx={x(tip.t)} cy={y(v)} r={4} fill={s.color} className="end" />))}
          </g>
        )}
      </svg>
      {tip && (
        <div className="lchart-tip" style={{ left: tipLeft }} role="status">
          <b>{tFormat(tip.t)}</b>
          {tip.rows.map(({ s, v }) => (
            <span key={s.key}>
              <i style={{ background: s.color }} />
              {s.label}
              <em>{v === null ? "–" : yFormat(v)}</em>
            </span>
          ))}
        </div>
      )}
      <details className="lchart-table">
        <summary>Show as table</summary>
        <table id={`${id}-table`}>
          <thead>
            <tr>
              <th>Time</th>
              {shown.map((s) => (
                <th key={s.key}>{s.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tableTimes.map((t) => (
              <tr key={t}>
                <td>{tFormat(t)}</td>
                {shown.map((s) => {
                  const v = valueAt(s.points, t);
                  return <td key={s.key}>{v === null ? "–" : yFormat(v)}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
