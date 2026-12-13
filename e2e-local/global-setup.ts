import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cleanUp } from "./support";

export default async function globalSetup() {
  const log = process.env.BLOCKED_HOSTS_LOG!;
  mkdirSync(path.dirname(log), { recursive: true });
  writeFileSync(log, "");
  await cleanUp();
  return cleanUp;
}
