import { fileURLToPath } from "node:url";
import { initializeDatabase } from "../src/db/migrations.ts";

const dataDirectory = process.env.NOVEL_STUDIO_DATA_DIR ?? fileURLToPath(new URL("../data/", import.meta.url));
const migrationsDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));

try {
  const { applied, sqliteVersion, backupPath } = await initializeDatabase(dataDirectory, migrationsDirectory);
  const status = applied.length > 0 ? `applied ${applied.join(", ")}` : "schema is current";
  console.log(`Novel Studio database verified (SQLite ${sqliteVersion}, ${status}).`);
  if (backupPath) console.log(`Pre-migration backup verified at ${backupPath}`);
} catch (error) {
  console.error("Novel Studio startup failed.", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
