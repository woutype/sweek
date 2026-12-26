import { ArrowDownCircleIcon, ArrowUpCircleIcon } from "./Icons";
import { formatBytes, formatSpeed } from "../utils/proxyParser";

interface TrafficGraphProps {
  downHistory: number[];
  upHistory: number[];
  totalDown: number;
  totalUp: number;
}

function SmoothSparkline({
  data,
  stroke,
  fillId,
}: {
  data: number[];
  stroke: string;
  fillId: string;
}) {
  const width = 180;
  const height = 56;
  const maxVal = Math.max(...data, 1024);

  const pts = data.map((v, i) => ({
    x: (i / Math.max(data.length - 1, 1)) * width,
    y: height - Math.min(v / maxVal, 1) * (height - 10) - 5,
  }));

  // Smooth cubic bezier curve through points
  let linePath = "";
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i === 0) {
      linePath += `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    } else {
      const prev = pts[i - 1];
      const cx = ((prev.x + p.x) / 2).toFixed(1);
      linePath += ` C ${cx} ${prev.y.toFixed(1)}, ${cx} ${p.y.toFixed(1)}, ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    }
  }

  const areaPath = `${linePath} L ${width} ${height} L 0 ${height} Z`;
  const last = pts[pts.length - 1];

  return (
    <div className="relative w-full h-14">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="w-full h-full overflow-visible"
      >
        <defs>
          <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
          </linearGradient>
        </defs>
        {/* Subtle baseline grid */}
        <line
          x1="0"
          y1={height - 4}
          x2={width}
          y2={height - 4}
          stroke="currentColor"
          strokeOpacity="0.08"
          strokeDasharray="3 4"
          vectorEffect="non-scaling-stroke"
        />
        <path d={areaPath} fill={`url(#${fillId})`} />
        <path
          d={linePath}
          fill="none"
          stroke={stroke}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {last && (
        <span
          aria-hidden="true"
          style={{
            top: `${(last.y / height) * 100}%`,
            left: `${(last.x / width) * 100}%`,
            backgroundColor: stroke,
          }}
          className="pointer-events-none absolute w-[6px] h-[6px] rounded-full -translate-x-1/2 -translate-y-1/2 opacity-95"
        />
      )}
    </div>
  );
}

export function TrafficGraph({
  downHistory,
  upHistory,
  totalDown,
  totalUp,
}: TrafficGraphProps) {
  const currentDown = downHistory[downHistory.length - 1] ?? 0;
  const currentUp = upHistory[upHistory.length - 1] ?? 0;

  return (
    <div className="glass-card rounded-[32px] p-5 grid grid-cols-2 gap-5">
      {/* Download */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-secondary)]">
            <ArrowDownCircleIcon className="w-4 h-4 text-[var(--accent)]" />
            Принято
          </span>
          <span
            style={{
              backgroundColor: "var(--bg-control)",
              borderTop: "2px solid var(--border-top)",
            }}
            className="text-[11px] font-num font-semibold px-2.5 py-0.5 rounded-full text-[var(--text-secondary)]"
          >
            {formatBytes(totalDown)}
          </span>
        </div>
        <div className="text-[18px] font-bold font-num tracking-tight">
          {formatSpeed(currentDown)}
        </div>
        <SmoothSparkline data={downHistory} stroke="#8B5CF6" fillId="grad-down" />
      </div>

      {/* Upload */}
      <div className="flex flex-col gap-2 border-l border-[var(--border-glass)] pl-5">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-secondary)]">
            <ArrowUpCircleIcon className="w-4 h-4 text-[var(--success)]" />
            Отдано
          </span>
          <span
            style={{
              backgroundColor: "var(--bg-control)",
              borderTop: "2px solid var(--border-top)",
            }}
            className="text-[11px] font-num font-semibold px-2.5 py-0.5 rounded-full text-[var(--text-secondary)]"
          >
            {formatBytes(totalUp)}
          </span>
        </div>
        <div className="text-[18px] font-bold font-num tracking-tight">
          {formatSpeed(currentUp)}
        </div>
        <SmoothSparkline data={upHistory} stroke="#4CC38A" fillId="grad-up" />
      </div>
    </div>
  );
}
