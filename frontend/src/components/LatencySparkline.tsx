import React from "react";
import { buildSparklinePath, getSparklineColor } from "../utils/sparkline";

interface LatencySparklineProps {
  samples: number[];
  width?: number;
  height?: number;
  label?: string;
}

export const LatencySparkline: React.FC<LatencySparklineProps> = ({
  samples,
  width = 80,
  height = 22,
  label = "Latency sparkline",
}) => {
  if (samples.length === 0) return null;

  const path = buildSparklinePath(samples, width, height);
  const latest = samples[samples.length - 1];
  const color = getSparklineColor(latest);

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
      data-testid="latency-sparkline"
      className="shrink-0 overflow-visible"
    >
      <path
        d={path}
        fill="none"
        stroke={color}
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};
