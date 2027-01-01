/** Destructive test target policy; independent from Supabase staging schema setup. */
export type DisposablePgTarget = { name: string; host: string; login: string };

export function disposablePgTarget(env: NodeJS.ProcessEnv = process.env): DisposablePgTarget {
  let target: URL;
  let login: string;
  try {
    target = new URL(env.APP_DATABASE_URL?.trim() || env.DATABASE_URL?.trim() || "");
    login = decodeURIComponent(target.username);
  } catch {
    throw new Error("Refusing destructive E2E: a valid, dedicated local PostgreSQL URL is required.");
  }
  if (/(?:^|\.)(?:supabase\.(?:co|com)|aivencloud\.com)\.?$/i.test(target.hostname)) {
    throw new Error("Refusing destructive E2E: Supabase and Aiven targets are not allowed.");
  }
  const name = target.pathname.slice(1);
  // Literal loopback only; no DNS aliases, poolers, Unix sockets or URL options
  // that can redirect the driver's host, database, role or startup behaviour.
  if (env.NODE_ENV === "production" || env.RENDER || env.PGOPTIONS || env.PGREPLICATION ||
      !["postgresql:", "postgres:"].includes(target.protocol) ||
      !["127.0.0.1", "[::1]"].includes(target.hostname) || !/^[a-z][a-z0-9_]*_test$/.test(name) ||
      !/^[a-z_][a-z0-9_]*$/.test(login) || target.hash || (target.search && target.search !== "?sslmode=disable")) {
    throw new Error("Refusing destructive E2E: only a direct loopback PostgreSQL _test database is allowed.");
  }
  const host = `${target.hostname}:${target.port || "5432"}`;
  if (env.CSIP_E2E_DISPOSABLE_TARGET !== `${host}/${name}`) {
    throw new Error("Refusing destructive E2E: no explicit authorization for the exact disposable PostgreSQL target.");
  }
  return { name, host, login };
}

export const DISPOSABLE_PG_IDENTITY_SQL = `SELECT current_database() AS name, session_user AS login,
  current_user AS role, pg_backend_pid() AS pid, host(inet_server_addr()) AS address, inet_server_port() AS port,
  NOT pg_is_in_recovery() AND current_setting('transaction_read_only') = 'off' AS writable`;

export type PgIdentity = {
  name: string; login: string; role: string; pid: number; address: string; port: number; writable: boolean;
};

export function verifyDisposablePgIdentity(rows: readonly PgIdentity[], target: DisposablePgTarget): number {
  const connected = rows[0];
  const endpoint = connected && `${connected.address === "::1" ? "[::1]" : connected.address}:${connected.port}`;
  if (rows.length !== 1 || connected.name !== target.name || connected.login !== target.login ||
      connected.role !== target.login || endpoint !== target.host || connected.writable !== true ||
      !Number.isSafeInteger(connected.pid) || connected.pid <= 0) {
    throw new Error("Refusing destructive E2E: connected PostgreSQL identity does not match the authorized target.");
  }
  return connected.pid;
}
