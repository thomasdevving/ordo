import { useId } from "react";
import { MARK_PATH, MARK_VIEWBOX } from "@predictorial/sdk";

/** Brand mark: a ball with two seams. */
export function Mark({ size = 30 }: { size?: number }) {
  const id = useId();
  return (
    <svg className="mark" width={size} height={size} viewBox={MARK_VIEWBOX} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#b9a4ff" />
          <stop offset="1" stopColor="#6a2cf5" />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d={MARK_PATH} />
    </svg>
  );
}
