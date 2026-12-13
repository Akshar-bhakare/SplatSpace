"use client";

export function Sparkline({
  values,
  color = "#3b82f6",
  label,
  currentValue,
}: {
  values: number[];
  color?: string;
  label: string;
  currentValue: string;
}) {
  const pts = values.length > 1 ? values : [0, 0];
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const w = 220;
  const h = 44;
  const poly = pts
    .map((v, i) => {
      const x = (i / (pts.length - 1)) * w;
      const y = h - 4 - ((v - min) / span) * (h - 8);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <div className="p-3 rounded border border-[#27272A] bg-[#09090B] space-y-1.5">
      <div className="flex items-center justify-between text-[11px] font-mono">
        <span className="text-[#a1a1aa]">{label}</span>
        <span className="text-[#FAFAFA] font-semibold">{currentValue}</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-11 overflow-visible">
        <polyline fill="none" stroke={color} strokeWidth="1.75" points={poly} />
      </svg>
    </div>
  );
}
