import type { BetterAuthOptions } from 'better-auth';
import { eventBus } from '../ws/bus';
import { EventType } from '../ws/events';

/** Only an explicit sign-out counts here; session revocation/expiry is separate. */
export const logoutSessionHooks = {
  delete: {
    after: async (session, ctx) => {
      if (ctx?.path !== '/sign-out') return;
      eventBus.emit(EventType.USER_LOGGED_OUT, {
        userId: session.userId,
        sessionId: session.id,
        reason: 'logout',
      }, session.userId);
    },
  },
} satisfies NonNullable<NonNullable<BetterAuthOptions['databaseHooks']>['session']>;
