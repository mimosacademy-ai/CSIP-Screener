"use client";

import { BeginnerHome } from "./BeginnerHome";
import { DashboardV3 } from "./DashboardV3";
import { useMode } from "./mode";

export function Home() {
  const [mode, setMode] = useMode();
  return (
    <>
      <div className="page !pb-0 !-mb-2">
        <div className="modes" role="group" aria-label="Paparan">
          <button aria-pressed={mode === "PEMULA"} onClick={() => setMode("PEMULA")}>
            Pemula
          </button>
          <button aria-pressed={mode === "PENUH"} onClick={() => setMode("PENUH")}>
            Penuh
          </button>
        </div>
      </div>
      {mode === "PEMULA" ? <BeginnerHome /> : <DashboardV3 />}
    </>
  );
}
