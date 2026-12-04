export function createD1(migrationsDir: string): D1Database & { raw: { prepare(sql: string): { all(...p: unknown[]): unknown[]; get(...p: unknown[]): unknown; run(...p: unknown[]): unknown } } };
