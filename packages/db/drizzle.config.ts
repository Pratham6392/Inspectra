import { loadEnvFile } from "@inspectra/config";
import { defineConfig } from "drizzle-kit";

loadEnvFile();

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://inspectra:inspectra@localhost:5432/inspectra",
  },
});
