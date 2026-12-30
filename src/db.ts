import pg from "pg";
import { config } from "./config.js";

// A pool reuses database connections instead of opening one per query.
export const db = new pg.Pool({ connectionString: config.databaseUrl });
