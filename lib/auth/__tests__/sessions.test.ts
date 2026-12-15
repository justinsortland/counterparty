import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { endSessions } from "../sessions";

// The installed SDK with a fake server, so an upgrade that changes how it
// reports errors is noticed.
const token = [{ alg: "HS256" }, { sub: "alice", exp: 4_102_444_800 }, {}]
  .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
  .join(".");
const session = { access_token: token, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4_102_444_800, user: { id: "alice" } };

function client(logout: () => Promise<Response>) {
  const fetch = vi.fn<typeof globalThis.fetch>(logout);
  const supabase = createClient("http://supabase.test", "key", {
    auth: {
      autoRefreshToken: false,
      storageKey: "session",
      storage: { getItem: (key) => (key === "session" ? JSON.stringify(session) : null), setItem: () => {}, removeItem: () => {} },
    },
    global: { fetch },
  });
  return { supabase, fetch };
}
const answer = (status: number) => async () =>
  new Response(status === 204 ? null : JSON.stringify({ code: status, msg: "raw" }), { status });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("endSessions", () => {
  it("confirms only what Supabase confirmed", async () => {
    const { supabase, fetch } = client(answer(204));
    expect(await endSessions(supabase, "others")).toBe(true);
    expect(String(fetch.mock.calls[0][0])).toBe("http://supabase.test/auth/v1/logout?scope=others");
  });

  it.each([401, 403, 404])("doesn't take %i for success, as the SDK's signOut() does", async (status) => {
    expect((await client(answer(status)).supabase.auth.signOut({ scope: "others" })).error).toBeNull();
    expect(await endSessions(client(answer(status)).supabase, "others")).toBe(false);
  });

  it.each([429, 500, 503])("reports %i as not confirmed", async (status) => {
    expect(await endSessions(client(answer(status)).supabase, "global")).toBe(false);
  });

  it("reports a network failure as not confirmed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {}); // the SDK logs it
    const { supabase } = client(() => Promise.reject(new TypeError("fetch failed")));
    expect(await endSessions(supabase, "global")).toBe(false);
  });

  it("stops waiting after 10 seconds", async () => {
    vi.useFakeTimers();
    const result = endSessions(client(() => new Promise(() => {})).supabase, "global");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe(false);
  });
});
