/** The fixed palette for group and host colors. */
export const AVAILABLE_COLORS = [
  { value: "#ef4444", label: "red" },
  { value: "#f97316", label: "orange" },
  { value: "#eab308", label: "yellow" },
  { value: "#22c55e", label: "green" },
  { value: "#3b82f6", label: "blue" },
  { value: "#a855f7", label: "purple" },
  { value: "#ec4899", label: "pink" },
  { value: "#6b7280", label: "gray" },
];

const PALETTE = new Set(AVAILABLE_COLORS.map((c) => c.value));

/** A host's highlight color, or null when it is not one from the palette. */
export function highlightColor(value: unknown): string | null {
  return typeof value === "string" && PALETTE.has(value) ? value : null;
}
