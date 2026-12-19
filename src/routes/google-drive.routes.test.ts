import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { closeDatabase, getDb, initDatabase } from "../db/connection";

mock.module("../auth/middleware", () => ({
  requireOwner: (_c: unknown, next: () => Promise<void>) => next(),
}));
mock.module("../crypto/init", () => ({ getEncryptionKeyBytes: () => new Uint8Array(32).fill(7) }));

const { googleDriveRoutes } = await import("./google-drive.routes");
const { getSecret, putSecret } = await import("../services/secrets.service");
const userId = "drive-owner";
const app = new Hono();
app.use("*", async (c, next) => { c.set("userId", userId); await next(); });
app.route("/", googleDriveRoutes);
app.onError((_error, c) => c.json({ error: "Request failed" }, 500));

beforeEach(async () => {
  initDatabase(":memory:");
  getDb().exec(`CREATE TABLE secrets (key TEXT, user_id TEXT, encrypted_value TEXT, iv TEXT, tag TEXT,
    updated_at INTEGER, PRIMARY KEY (key, user_id))`);
  await putSecret(userId, "google_drive_client_id", "client-fixture");
});
afterEach(() => {
  mock.restore();
  closeDatabase();
});

async function authorize() {
  const session = await app.request("/auth");
  expect(session.status).toBe(200);
  const { session_token } = await session.json();
  return app.request("/auth/callback", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ session_token, code: "code-fixture" }),
  });
}

test("Google Drive authorization and refresh persist tokens before replying", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
    access_token: "initial-access", refresh_token: "initial-refresh", expires_in: 0,
  })).mockResolvedValueOnce(Response.json({ access_token: "fresh-access", expires_in: 3600 }));

  expect((await authorize()).status).toBe(200);
  expect(await (await app.request("/auth/status")).json()).toMatchObject({ authorized: true });
  expect(await (await app.request("/access-token")).json()).toEqual({ access_token: "fresh-access" });
  expect(await getSecret(userId, "google_drive_access_token")).toBe("fresh-access");
  expect(Number(await getSecret(userId, "google_drive_access_token_expiry"))).toBeGreaterThan(Date.now());
  expect(await (await app.request("/access-token")).json()).toEqual({ access_token: "fresh-access" });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect((fetch.mock.calls[1][1]?.body as URLSearchParams).has("client_secret")).toBe(false);
});

test("Google Drive sends a configured client secret on token refresh", async () => {
  await putSecret(userId, "google_drive_client_secret", "secret-fixture");
  await putSecret(userId, "google_drive_refresh_token", "initial-refresh");
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ access_token: "fresh-access", expires_in: 3600 }));

  expect(await (await app.request("/access-token")).json()).toEqual({ access_token: "fresh-access" });
  const form = fetch.mock.calls[0][1]?.body as URLSearchParams;
  expect(Object.fromEntries(form)).toEqual({
    client_id: "client-fixture", client_secret: "secret-fixture", refresh_token: "initial-refresh", grant_type: "refresh_token",
  });
});

test("a failed Google Drive token write rolls back the related token writes", async () => {
  getDb().exec(`CREATE TRIGGER fail_refresh BEFORE INSERT ON secrets
    WHEN NEW.key = 'google_drive_refresh_token'
    BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END`);
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    access_token: "initial-access", refresh_token: "initial-refresh", expires_in: 3600,
  }));

  expect((await authorize()).status).toBe(500);
  expect(getDb().query("SELECT key FROM secrets").all()).toEqual([{ key: "google_drive_client_id" }]);
});
