/** Shared minimal test harness for V3 suites (no external test framework). */
export function suite(name: string) {
  let passed = 0;
  const failures: string[] = [];
  console.log(`\n== ${name} ==`);
  return {
    check(label: string, ok: boolean, detail?: unknown) {
      if (ok) { passed++; console.log(`  ok   ${label}`); }
      else { failures.push(label); console.log(`  FAIL ${label}${detail === undefined ? "" : ` -> ${JSON.stringify(detail)}`}`); }
    },
    done() {
      console.log(`${passed} passed, ${failures.length} failed`);
      if (failures.length) process.exitCode = 1;
      return failures.length === 0;
    },
  };
}

export const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

/** Deterministic, non-market factor observations for approval plumbing tests. */
export function syntheticRiskHistory(asOfMs: number, ...symbols: string[]) {
  const btc = Array.from({ length: 48 }, (_, i) => i % 2 ? 0.004 : -0.004);
  const eth = Array.from({ length: 48 }, (_, i) => i % 4 < 2 ? 0.003 : -0.003);
  return { asOfMs, factors: { btc, eth }, series: symbols.map((symbol) => ({ symbol, returns: btc.map((b, i) => b * 0.5 + eth[i] * 0.2) })) };
}
