/**
 * Distributed transactional kill-switch store (V3.1 P0-D).
 *
 * Singleton PostgreSQL row with atomic `INSERT ... ON CONFLICT DO NOTHING`
 * activation (no duplicate activation across workers), compare-and-swap reset,
 * reason/equity/timestamp/recovery metadata, and fail-closed reads when the
 * state cannot be verified. Protective exits and monitoring remain available
 * because entry vetoes never block exit/monitoring paths.
 */
import type { KillSwitchState, KillSwitchStore } from "./portfolioRisk";
import { utcDayStartMs } from "./portfolioRisk";

export type SqlExecutor = {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
};

export type ActivationInput = {
  reason: string;
  activatedAtMs: number;
  dayUtc?: number;
  triggeringEquity: unknown;
  activationToken?: string;
};

export type ResetInput = {
  expectedActivationToken: string;
  authorisedBy: string;
  reason: string;
  resetAtMs: number;
  dayUtc?: number;
};

type Row = {
  active: boolean;
  day_utc: string | number | null;
  reason: string | null;
  activated_at_ms: string | number | null;
  triggering_equity: unknown;
  reset_at_ms: string | number | null;
  reset_authorized_by: string | null;
  activation_token: string | null;
  version: string | number;
  updated_at_ms: string | number;
};

const num = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined ? null : Number(v);

export type StoredKillSwitchState = KillSwitchState & { activationToken: string | null };

export function stateFromRow(row: Row): StoredKillSwitchState {
  return {
    active: Boolean(row.active),
    dayUtc: num(row.day_utc),
    reason: row.reason,
    activatedAtMs: num(row.activated_at_ms),
    triggeringEquity: (row.triggering_equity ?? null) as KillSwitchState["triggeringEquity"],
    resetAtMs: num(row.reset_at_ms),
    resetAuthorisedBy: row.reset_authorized_by,
    activationToken: row.activation_token ?? null,
  };
}

export class PostgresKillSwitchStore implements KillSwitchStore {
  /** lockReads requires one transaction-scoped executor for the whole decision/write. */
  constructor(private readonly db: SqlExecutor, private readonly lockReads = false) {}

  /** Fail-open method used by legacy callers; prefer loadStrict() for any entry decision. */
  async load(): Promise<KillSwitchState | null> {
    const state = await this.loadStrict();
    this._token = state.activationToken;
    return state;
  }

  /** Fail-closed read: malformed or missing state must never permit new entries. */
  async loadStrict(): Promise<StoredKillSwitchState> {
    let res: { rows: Row[] };
    try {
      const query = "SELECT * FROM v3_kill_switch_state WHERE id = 1";
      res = await this.db.query<Row>(this.lockReads ? `${query} FOR UPDATE` : query);
    } catch (err) {
      throw new Error(`Kill-switch state unavailable; new entries fail closed: ${(err as Error).message}`);
    }
    const row = res.rows[0];
    if (!row || typeof row.active !== "boolean") {
      throw new Error("Kill-switch state is missing or malformed; new entries fail closed");
    }
    const state = stateFromRow(row);
    if (state.active && (!state.activatedAtMs || !state.reason || !state.activationToken)) {
      throw new Error("Active kill switch lacks required activation metadata; new entries fail closed");
    }
    return state;
  }

  get activationToken(): string | null { return this._token; }
  private _token: string | null = null;

  /** Atomically activate once. Concurrent callers see the winning activation. */
  async activate(input: ActivationInput): Promise<{ activated: boolean; state: KillSwitchState }> {
    const token = input.activationToken ?? `ks-${input.activatedAtMs}-${Math.random().toString(36).slice(2, 10)}`;
    const dayUtc = input.dayUtc ?? utcDayStartMs(input.activatedAtMs);
    const res = await this.db.query<Row>(
      `INSERT INTO v3_kill_switch_state
         (id, active, day_utc, reason, activated_at_ms, triggering_equity, activation_token, updated_at_ms)
       VALUES (1, TRUE, $1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT (id) DO UPDATE SET
         active = TRUE,
         day_utc = EXCLUDED.day_utc,
         reason = EXCLUDED.reason,
         activated_at_ms = EXCLUDED.activated_at_ms,
         triggering_equity = EXCLUDED.triggering_equity,
         reset_at_ms = NULL,
         reset_authorized_by = NULL,
         activation_token = EXCLUDED.activation_token,
         updated_at_ms = EXCLUDED.updated_at_ms
       WHERE v3_kill_switch_state.active = FALSE
       RETURNING *`,
      [dayUtc, input.reason, input.activatedAtMs, JSON.stringify(input.triggeringEquity ?? null), token, input.activatedAtMs],
    );
    if (res.rows[0]) {
      this._token = token;
      return { activated: true, state: stateFromRow(res.rows[0]) };
    }
    const existing = await this.loadStrict();
    this._token = existing.activationToken;
    return { activated: false, state: existing };
  }

  /** Compare-and-swap reset; refuses to clear an unknown or mismatched activation. */
  async reset(input: ResetInput): Promise<KillSwitchState> {
    if (!input.expectedActivationToken) throw new Error("CAS reset requires the activation token");
    const dayUtc = input.dayUtc ?? utcDayStartMs(input.resetAtMs);
    const res = await this.db.query<Row>(
      `UPDATE v3_kill_switch_state
          SET active = FALSE,
              day_utc = $1,
              reason = $2,
              reset_at_ms = $3,
              reset_authorized_by = $4,
              activation_token = NULL,
              updated_at_ms = $3
        WHERE id = 1 AND active = TRUE AND activation_token = $5
        RETURNING *`,
      [dayUtc, input.reason, input.resetAtMs, input.authorisedBy, input.expectedActivationToken],
    );
    if (!res.rows[0]) {
      const current = await this.loadStrict();
      throw new Error(`Kill-switch CAS reset rejected: activation token mismatch (active=${current.active})`);
    }
    this._token = null;
    return stateFromRow(res.rows[0]);
  }

  /** KillSwitchStore adapter: activation is never overwritten by another worker. */
  async save(state: KillSwitchState): Promise<void> {
    if (state.active) {
      await this.activate({
        reason: state.reason ?? "Kill switch activated",
        activatedAtMs: state.activatedAtMs ?? Date.now(),
        dayUtc: state.dayUtc ?? undefined,
        triggeringEquity: state.triggeringEquity,
      });
      return;
    }
    const current = await this.loadStrict();
    if (!current.active) return;
    const token = this._token ?? current.activationToken;
    if (!token) throw new Error("Kill-switch reset refused: activation token unavailable");
    if (!state.resetAuthorisedBy || !state.resetAtMs) {
      throw new Error("Kill-switch reset requires explicit authorisation metadata");
    }
    await this.reset({
      expectedActivationToken: token,
      authorisedBy: state.resetAuthorisedBy,
      reason: state.reason ?? "Authorised recovery",
      resetAtMs: state.resetAtMs,
      dayUtc: state.dayUtc ?? undefined,
    });
  }
}

export function activationTokenOf(row: Row): string | null {
  return row.activation_token ?? null;
}
