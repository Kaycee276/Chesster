export function buildSparklinePath(
  samples: number[],
  width: number,
  height: number,
): string {
  if (samples.length === 0) return "";
  const padY = 2;
  const usableHeight = Math.max(1, height - padY * 2);

  if (samples.length === 1) {
    const midY = (padY + usableHeight / 2).toFixed(2);
    return `M 0 ${midY} L ${width} ${midY}`;
  }

  const min = Math.min(...samples);
  const max = Math.max(...samples);
  const range = max - min || 1;
  const stepX = width / (samples.length - 1);

  return samples
    .map((val, idx) => {
      const x = (idx * stepX).toFixed(2);
      const norm = (val - min) / range;
      const y = (padY + usableHeight * (1 - norm)).toFixed(2);
      return `${idx === 0 ? "M" : "L"} ${x} ${y}`;
    })
    .join(" ");
}

export function getSparklineColor(latestMs: number): string {
  if (latestMs < 150) return "#10b981";
  if (latestMs <= 400) return "#f59e0b";
  return "#ef4444";
}
