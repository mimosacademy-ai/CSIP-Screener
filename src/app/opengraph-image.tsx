import { ImageResponse } from "next/og";
import { SITE } from "@/lib/site";

export const alt = `${SITE.name}: belajar membaca pasaran crypto`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** A drawing of the board, not a reading of the market. */
const ROWS = ["1111110100", "0111110100", "2222200200", "0111010000", "2202200000", "0010010000"];
const COLOR: Record<string, string> = { "1": "#35bfa8", "2": "#ee7a66" };

export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, background: "#0a1a33", color: "#f3f6fc" }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 88 }}>{SITE.name}</div>
          <div style={{ fontSize: 36, color: "#b5c6e0", marginTop: 8 }}>Belajar membaca pasaran crypto, syarat demi syarat</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {ROWS.map((row, i) => (
            <div key={i} style={{ display: "flex", gap: 12 }}>
              {[...row].map((c, j) => (
                <div key={j} style={{ width: 94, height: 28, borderRadius: 6, background: COLOR[c] ?? "#10264a", border: `2px solid ${COLOR[c] ?? "#2a4a7a"}` }} />
              ))}
            </div>
          ))}
        </div>
      </div>
    ),
    size,
  );
}
