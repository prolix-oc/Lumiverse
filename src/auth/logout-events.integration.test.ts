import { afterAll, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { logoutSessionHooks } from './logout-events';
import { eventBus } from '../ws/bus';
import { EventType, type EventMessage } from '../ws/events';

const database = new Database(':memory:');
const origin = 'http://localhost:17860';
const password = 'logout-event-integration-password';
const options = {
  database,
  secret: 'isolated-logout-event-integration-test-secret',
  baseURL: origin,
  emailAndPassword: { enabled: true },
  databaseHooks: { session: logoutSessionHooks },
} satisfies BetterAuthOptions;
await (await getMigrations(options)).runMigrations();
const auth = betterAuth(options);
afterAll(() => database.close());

async function signIn(email: string) {
  const response = await auth.handler(new Request(`${origin}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password }),
  }));
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const session = await auth.api.getSession({ headers: new Headers({ Cookie: cookie }) });
  expect(session).not.toBeNull();
  return { cookie, session: session! };
}

test('explicit sign-out emits one credential-free event for the deleted session and its owner', async () => {
  await auth.api.signUpEmail({ body: { email: 'owner@example.test', name: 'Owner', password } });
  await auth.api.signUpEmail({ body: { email: 'other@example.test', name: 'Other', password } });
  const first = await signIn('owner@example.test');
  const second = await signIn('owner@example.test');
  const other = await signIn('other@example.test');
  const events: EventMessage[] = [];
  const unsub = eventBus.on(EventType.USER_LOGGED_OUT, event => events.push(event));
  const signOut = (cookie?: string) => auth.handler(new Request(`${origin}/api/auth/sign-out`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
    body: '{}',
  }));
  try {
    // A rejected request must not emit or delete the session.
    const rejected = await auth.handler(new Request(`${origin}/api/auth/sign-out`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: first.cookie },
      body: JSON.stringify({ callbackURL: 42 }),
    }));
    expect(rejected.status).toBe(400);
    expect((await signOut(first.cookie)).status).toBe(200);
    await Bun.sleep(10); // EventBus dispatches worker listeners on the next turn.
    expect(events).toHaveLength(1);
    expect(events[0].userId).toBe(first.session.user.id);
    expect(events[0].payload).toEqual({
      userId: first.session.user.id,
      sessionId: first.session.session.id,
      reason: 'logout',
    });
    expect(JSON.stringify(events[0])).not.toContain(first.session.session.token);
    expect(await auth.api.getSession({ headers: new Headers({ Cookie: first.cookie }) })).toBeNull();
    expect((await auth.api.getSession({ headers: new Headers({ Cookie: second.cookie }) }))?.user.id).toBe(first.session.user.id);
    expect((await auth.api.getSession({ headers: new Headers({ Cookie: other.cookie }) }))?.user.id).toBe(other.session.user.id);

    await signOut(first.cookie);
    await signOut();
    // Administrative/API revocation is not an explicit logout.
    await auth.api.revokeSession({ headers: new Headers({ Cookie: second.cookie }), body: { token: second.session.session.token } });
    await Bun.sleep(10);
    expect(events).toHaveLength(1);
  } finally {
    unsub();
  }
});
