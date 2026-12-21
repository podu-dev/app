type PgErr = { code?: string; constraint?: string; constraint_name?: string; cause?: unknown };

/**
 * True for a Postgres unique violation (SQLSTATE 23505) on `constraint`, looking through up to four wrapped causes
 * (drizzle and the drivers wrap the error). If the driver error carries no constraint name, the code alone counts.
 */
export function isUniqueViolation(e: unknown, constraint: string): boolean {
  for (let x = e as PgErr | undefined, i = 0; x && i < 4; x = x.cause as PgErr | undefined, i++) {
    if (x.code !== '23505') continue;
    const c = x.constraint ?? x.constraint_name;
    return c === undefined || c === constraint;
  }
  return false;
}
