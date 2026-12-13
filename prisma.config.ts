import { defineConfig } from "prisma/config";
import { assertSafePrismaCommand } from "./lib/safety/environment";

// With this file present, Prisma commands no longer load .env on their own.
assertSafePrismaCommand(process.argv.slice(2));

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "npx tsx prisma/seed.ts",
  },
});
