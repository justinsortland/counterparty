// Loaded into Next.js during integration tests only. Reads FAULTS_FILE on every
// request, so a test can make Supabase's sign-out fail while the app runs.
//
//   logout: "network"   the connection fails
//   logout: 503         any status: Supabase answers with that error
import fs from "node:fs";

const file = process.env.FAULTS_FILE;
const original = globalThis.fetch;

function faults() {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

if (file) {
  globalThis.fetch = async function (input, init) {
    const { logout } = faults();
    if (logout && new URL(new Request(input, init).url).pathname === "/auth/v1/logout") {
      if (logout === "network") throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ code: logout, error_code: "injected", msg: "raw Supabase detail" }), {
        status: logout,
        headers: { "content-type": "application/json" },
      });
    }
    return original(input, init);
  };
}
