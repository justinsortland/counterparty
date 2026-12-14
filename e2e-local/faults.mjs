// Loaded into Next.js and the worker during integration tests only. Reads
// FAULTS_FILE on every request, so a test can make Supabase Auth or Storage
// fail, or answer as another Supabase project would, while the app runs.
//
//   auth: "unavailable"          every Auth admin call answers 503
//   auth: "delete-unavailable"   only deleting a user answers 503
//   auth: "other-project"        Auth admin knows none of this project's users
//   storage: "unavailable"       every Storage call answers 503
//   storage: "remove-unavailable" only removing files answers 503
//   storage: "other-project"     the bucket was created at another time
//   logout: "network"            the connection fails when signing out
//   logout: 503                  any status: signing out answers with that error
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

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

if (file) {
  globalThis.fetch = async function (input, init) {
    const active = faults();
    if (!active.auth && !active.storage && !active.logout) return original(input, init);
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const method = request.method.toUpperCase();

    if (active.logout && pathname === "/auth/v1/logout") {
      if (active.logout === "network") throw new TypeError("fetch failed");
      return json(active.logout, { code: active.logout, error_code: "injected", msg: "raw Supabase detail" });
    }
    if (pathname.startsWith("/auth/v1/admin/")) {
      if (active.auth === "unavailable") return json(503, { code: 503, msg: "Service Unavailable" });
      if (active.auth === "delete-unavailable" && method === "DELETE") return json(503, { code: 503, msg: "Service Unavailable" });
      if (active.auth === "other-project" && pathname.startsWith("/auth/v1/admin/users/")) {
        return json(404, { code: 404, error_code: "user_not_found", msg: "User not found" });
      }
    }
    if (pathname.startsWith("/storage/v1/")) {
      if (active.storage === "unavailable") return json(503, { statusCode: "503", error: "Service Unavailable", message: "unavailable" });
      if (active.storage === "remove-unavailable" && method === "DELETE") {
        return json(503, { statusCode: "503", error: "Service Unavailable", message: "unavailable" });
      }
      if (active.storage === "other-project" && method === "GET" && pathname === "/storage/v1/bucket/artifacts") {
        const body = await (await original(input, init)).json();
        return json(200, { ...body, created_at: "2020-01-01T00:00:00.000Z" });
      }
    }
    return original(input, init);
  };
}
