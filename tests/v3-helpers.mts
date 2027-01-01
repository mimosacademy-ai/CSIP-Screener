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
