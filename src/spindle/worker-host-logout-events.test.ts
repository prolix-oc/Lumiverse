import { expect, test } from 'bun:test';
import type { ExtensionInfo, SpindleManifest } from 'lumiverse-spindle-types';
import { WorkerHost } from './worker-host';
import { eventBus } from '../ws/bus';
import { EventType } from '../ws/events';

for (const scope of ['user', 'operator'] as const) {
  test(`${scope} worker logout subscriptions preserve user scope without extra permissions`, async () => {
    const host = new WorkerHost('logout-test', { identifier: 'logout-test' } as SpindleManifest, {
      id: 'logout-test', identifier: 'logout-test', name: 'Test', version: '0.0.0', author: '',
      description: '', github: '', homepage: '', permissions: [], granted_permissions: [],
      enabled: true, installed_at: 0, updated_at: 0, has_frontend: false, has_backend: false,
      status: 'stopped', metadata: { install_scope: scope, installed_by_user_id: 'owner' },
    } satisfies ExtensionInfo);
    const internal = host as unknown as { handleMessage(message: unknown): void; postToWorker(message: unknown): void };
    const posted: unknown[] = [];
    internal.postToWorker = message => { posted.push(message); };
    internal.handleMessage({ type: 'subscribe_event', event: EventType.USER_LOGGED_OUT });
    try {
      for (const userId of ['owner', 'other']) {
        eventBus.emit(EventType.USER_LOGGED_OUT, { userId, sessionId: `${userId}-session`, reason: 'logout' }, userId);
      }
      await Bun.sleep(10);
      expect(posted).toEqual((scope === 'user' ? ['owner'] : ['owner', 'other']).map(userId => ({
        type: 'event', event: EventType.USER_LOGGED_OUT, userId,
        payload: { userId, sessionId: `${userId}-session`, reason: 'logout' },
      })));
      internal.handleMessage({ type: 'unsubscribe_event', event: EventType.USER_LOGGED_OUT });
      eventBus.emit(EventType.USER_LOGGED_OUT, { userId: 'owner', sessionId: 'next-session', reason: 'logout' }, 'owner');
      await Bun.sleep(10);
      expect(posted).toHaveLength(scope === 'user' ? 1 : 2);
    } finally {
      internal.handleMessage({ type: 'unsubscribe_event', event: EventType.USER_LOGGED_OUT });
    }
  });
}
