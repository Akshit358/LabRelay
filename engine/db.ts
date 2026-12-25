/** The little that LabRelay needs from a database. Postgres on a server, PGlite (Postgres in WebAssembly) in a browser or a test. */
export type Row = Record<string, any>;
export type Query = <T extends Row = Row>(sql: string, params?: unknown[]) => Promise<T[]>;
export interface Db {
  query: Query;
  tx<T>(work: (query: Query) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
}
