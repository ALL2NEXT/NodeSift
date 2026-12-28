export type RGBColor = readonly [number, number, number];
type ColorStop = readonly [number, RGBColor];

const LATENCY_COLOR_STOPS: readonly ColorStop[] = [
  [0, [0x7b, 0xd8, 0x8f]],
  [0.3, [0xc2, 0xcf, 0x5c]],
  [0.6, [0xf0, 0xa0, 0x4b]],
  [1, [0xe0, 0x60, 0x60]],
];

const SPEED_COLOR_STOPS: readonly ColorStop[] = [
  [0, [0x7b, 0xd8, 0x8f]],
  [0.5, [0x46, 0xc7, 0xc7]],
  [1, [0x5b, 0x8d, 0xef]],
];

export const TABLE_CELL_COLORS = {
  failure: [0xe0, 0x60, 0x60] as const,
  zeroSpeed: [0x9e, 0x9e, 0x9e] as const,
  neutral: [0xa0, 0xa0, 0xa0] as const,
};

function interpolateTableColor(
  stops: readonly ColorStop[],
  progress: number,
): RGBColor {
  const value = Math.max(0, Math.min(1, progress));
  if (value <= stops[0][0]) return stops[0][1];
  for (let index = 1; index < stops.length; index += 1) {
    const [end, endColor] = stops[index];
    if (value <= end) {
      const [start, startColor] = stops[index - 1];
      const ratio = (value - start) / (end - start);
      return [
        Math.trunc(startColor[0] + (endColor[0] - startColor[0]) * ratio),
        Math.trunc(startColor[1] + (endColor[1] - startColor[1]) * ratio),
        Math.trunc(startColor[2] + (endColor[2] - startColor[2]) * ratio),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

export function tableCellColors(color: RGBColor) {
  const [red, green, blue] = color;
  const luminance = 0.299 * red + 0.587 * green + 0.114 * blue;
  return {
    backgroundColor: `rgb(${red}, ${green}, ${blue})`,
    color: luminance > 130 ? "#1a1a1a" : "#ffffff",
  };
}

export function latencyCellColor(milliseconds: number): RGBColor {
  return interpolateTableColor(LATENCY_COLOR_STOPS, milliseconds / 2_000);
}

export function lossCellColor(percent: number): RGBColor {
  return interpolateTableColor(LATENCY_COLOR_STOPS, percent / 100);
}

export function speedCellColor(megabitsPerSecond: number): RGBColor {
  const bytesPerSecond = (Math.max(0, megabitsPerSecond) * 1_000_000) / 8;
  const progress = Math.log1p(bytesPerSecond) / Math.log1p(1 << 30);
  return interpolateTableColor(SPEED_COLOR_STOPS, progress);
}
