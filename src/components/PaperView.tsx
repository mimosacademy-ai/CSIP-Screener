"use client";

/** The two paper accounts of the signals, one at a time: the one with limits, and the one that takes everything. */
import { useState } from "react";
import { AllSignalsView } from "./AllSignalsView";
import { useMode } from "./mode";
import { TraderView } from "./TraderView";

export function PaperView() {
  const [mode] = useMode();
  const [all, setAll] = useState(false);
  const ms = mode !== "PENUH";
  return (
    <>
      <div className="page !pb-0">
        <div className="frames" role="group" aria-label={ms ? "Akaun simulasi" : "Paper account"} lang={ms ? "ms" : "en"}>
          <button aria-pressed={!all} onClick={() => setAll(false)}>Trader Faez</button>
          <button aria-pressed={all} onClick={() => setAll(true)}>{ms ? "Semua signal" : "All signals"}</button>
        </div>
      </div>
      {all ? <AllSignalsView /> : <TraderView />}
    </>
  );
}
