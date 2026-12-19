import { uuidv4 } from "../utils/uuid";
import { upgradeWebSocket } from "@hono/bun";
import { Buffer } from "node:buffer";
import { eventBus } from "./bus";
import { EventType } from "./events";
import { auth } from "../auth";
import { approvedAuthRequest } from "../auth/request-origin";
import { isConnectionFromExplicitTrustedProxy } from "../utils/client-ip";
import { consumeDesktopNotificationTicket, consumeTicket } from "./tickets";
import { getWorkerHost } from "../spindle/lifecycle";
import { readFrontendSessionId, registerFrontendSession, frontendPresenceKey } from '../spindle/frontend-session';
import { submitPresentationResult } from "../spindle/presentation-requests";
import * as managerSvc from "../spindle/manager.service";
import { getFirstUserId } from "../auth/seed";
import { validateRoomCredential } from "../services/room-auth";
import * as multiplayerSvc from "../services/multiplayer.service";
import { queuedWebSocketEvents } from "./receive-queue";

const WS_MESSAGE_SIZE_LIMIT_DEFAULT = 1024 * 1024;
const WS_MESSAGE_SIZE_LIMIT_SPINDLE_BACKEND_MSG = 4 * 1024 * 1024;

export const wsHandler = upgradeWebSocket((c) => {
  // Authenticate during upgrade — extract userId + sessionId
  let userId: string | null = null;
  let userRole: string | null = null;
  let sessionId: string | null = null;
  let frontendSessionId: string | undefined;
  let unregisterFrontendSession: (() => void) | undefined;
  let heartbeatOnly = false;
  let desktopNotificationOnly = false;
  // Multiplayer: set when this socket is a room participant (peer or joined
  // local account). The participantId is connection-scoped and authoritative —
  // inbound room_* messages NEVER trust a participantId from the payload.
  let roomAuth: { roomId: string; participantId: string } | null = null;

  return queuedWebSocketEvents({
    async onOpen(_event, ws) {
      console.log("[WS] onOpen fired");

      try {
        const url = new URL(c.req.url);
        heartbeatOnly = url.searchParams.get("heartbeat") === "1";

        // Auth path 4: a single-use ticket issued from a durable desktop
        // destination credential. This socket never joins the user's normal
        // pub/sub topic and can only receive native-notification frames.
        const desktopNotificationTicket = url.searchParams.get("notificationTicket");
        if (desktopNotificationTicket !== null) {
          const destination = consumeDesktopNotificationTicket(desktopNotificationTicket);
          if (!destination) {
            ws.send(JSON.stringify({
              event: "AUTH_ERROR",
              payload: { message: "Invalid or expired desktop notification ticket" },
              timestamp: Date.now(),
            }));
            ws.close(1008, "Invalid desktop notification ticket");
            return;
          }

          const raw = (ws as any).raw as import("bun").ServerWebSocket<unknown>;
          if (!raw) {
            ws.close(1011, "Notification transport unavailable");
            return;
          }
          desktopNotificationOnly = true;
          eventBus.addDesktopNotificationClient(raw, destination.userId, destination.destinationId);
          ws.send(JSON.stringify({
            event: EventType.CONNECTED,
            payload: {
              message: "Desktop notification destination connected",
              destinationId: destination.destinationId,
              notificationOnly: true,
            },
            timestamp: Date.now(),
          }));
          return;
        }

        // Auth path 3: room token (remote multiplayer peer, synthetic identity).
        // A peer is NOT a host-local account: it gets NO userId, NO user:/system
        // subscription, and only ever joins its room:{roomId} topic.
        const roomToken = url.searchParams.get("roomToken");
        if (roomToken) {
          const credential = await validateRoomCredential({ roomToken });
          if (ws.raw?.readyState !== 1) return;
          if (!credential) {
            ws.send(JSON.stringify({
              event: "AUTH_ERROR",
              payload: { message: "Invalid or expired room token" },
              timestamp: Date.now(),
            }));
            ws.close(1008, "Invalid room token");
            return;
          }
          const join = multiplayerSvc.joinByToken(credential.roomId, credential.subject, {
            displayName: credential.displayName,
          });
          if (!join.ok) {
            ws.send(JSON.stringify({
              event: "AUTH_ERROR",
              payload: { message: `Cannot join room: ${join.reason}`, reason: join.reason },
              timestamp: Date.now(),
            }));
            ws.close(1008, "Join refused");
            return;
          }
          const rawPeer = (ws as any).raw as import("bun").ServerWebSocket<unknown>;
          // Token connections are always peers → subscribe to the feed topic.
          if (rawPeer) eventBus.subscribeClientToRoom(rawPeer, join.room.id, join.participant.id, { feed: true });
          roomAuth = { roomId: join.room.id, participantId: join.participant.id };
          ws.send(JSON.stringify({
            event: EventType.CONNECTED,
            payload: { message: "Connected to room", userId: null, role: "peer", peer: true, roomId: join.room.id, participantId: join.participant.id },
            timestamp: Date.now(),
          }));
          ws.send(JSON.stringify({
            event: EventType.ROOM_STATUS,
            payload: multiplayerSvc.buildHydrationPayload(join.room, join.participant.id),
            timestamp: Date.now(),
          }));
          return;
        }

        // Auth path 1: single-use ticket (preferred, avoids token in URL)
        const ticket = url.searchParams.get("ticket");
        if (ticket) {
          const ticketUserId = consumeTicket(ticket);
          if (!ticketUserId) {
            console.warn("[WS] Auth failed — invalid or expired ticket");
            ws.send(
              JSON.stringify({
                event: "AUTH_ERROR",
                payload: { message: "Invalid or expired ticket" },
                timestamp: Date.now(),
              })
            );
            ws.close(1008, "Invalid or expired ticket");
            return;
          }
          userId = ticketUserId;
          // Ticket auth doesn't carry role/session — fetch from DB
          const { getDb } = await import("../db/connection");
          if (ws.raw?.readyState !== 1) return;
          const row = getDb()
            .query('SELECT id, role FROM "user" WHERE id = ?')
            .get(ticketUserId) as { id: string; role: string } | null;
          userRole = row?.role || "user";
          sessionId = `ticket-${uuidv4()}`;
        } else {
          // Auth path 2: cookie-based session (original path)
          const request = approvedAuthRequest(c.req.raw, isConnectionFromExplicitTrustedProxy(c));
          const session = await auth.api.getSession({
            request,
            headers: request.headers,
            asResponse: false,
          });
          if (ws.raw?.readyState !== 1) return;

          if (!session) {
            console.warn("[WS] Auth failed — no session found");
            ws.send(
              JSON.stringify({
                event: "AUTH_ERROR",
                payload: { message: "Authentication required" },
                timestamp: Date.now(),
              })
            );
            ws.close(1008, "Authentication required");
            return;
          }

          userId = session.user.id;
          userRole = session.user.role || null;

          // Same as requireAuth: if BetterAuth omitted the role, read from DB
          if (!userRole) {
            const { getDb } = await import("../db/connection");
            if (ws.raw?.readyState !== 1) return;
            const row = getDb()
              .query('SELECT role FROM "user" WHERE id = ?')
              .get(userId) as { role: string } | null;
            userRole = row?.role || "user";
          }

          sessionId = session.session.id;
        }

        // Dedicated browser-worker liveness connection. It authenticates like
        // the application socket but never joins the event bus, so expensive
        // or long-running application WS handlers cannot delay its pong.
        if (heartbeatOnly) {
          ws.send(JSON.stringify({ type: "heartbeat_ready", timestamp: Date.now() }));
          return;
        }

        if (ws.raw?.readyState !== 1) return;
        try {
          frontendSessionId = readFrontendSessionId(url.searchParams.get('frontend_session') ?? undefined);
          if (frontendSessionId && userId) {
            const owner = userId, documentId = frontendSessionId;
            unregisterFrontendSession = registerFrontendSession(owner, documentId, {
              executionOwner: url.searchParams.get("frontend_runtime") !== "widget",
              send: value => { if (ws.raw?.readyState !== 1) throw new Error('Frontend session disconnected'); ws.send(value); },
              close: () => { if (ws.raw && ws.raw.readyState < 2) ws.close(1000, 'Frontend session reconnected'); },
              closed: () => eventBus.emit(EventType.FRONTEND_SESSION_CLOSED, { frontendSessionId: documentId }, owner),
            });
          }
        } catch {
          ws.close(1008, 'Invalid frontend session');
          return;
        }

        // Self-healing: first user (user 0) is always the instance owner.
        if (userId && userRole !== "owner") {
          const cachedFirstId = getFirstUserId();
          if (cachedFirstId && cachedFirstId === userId) {
            const { getDb } = await import("../db/connection");
            if (ws.raw?.readyState !== 1) return;
            getDb().run('UPDATE "user" SET role = ? WHERE id = ?', ["owner", userId]);
            userRole = "owner";
            console.log(`[WS] Self-healed owner role for first user ${userId}`);
          }
        }

        console.log(`[WS] Authenticated as user ${userId}, session ${sessionId}`);

        const raw = (ws as any).raw as import("bun").ServerWebSocket<unknown>;
        if (raw) {
          eventBus.addClient(raw, userId, sessionId ? frontendPresenceKey(sessionId, frontendSessionId) : undefined);
          console.log(`[WS] Client registered for user ${userId} (total: ${eventBus.clientCount})`);
        } else {
          console.warn("[WS] Could not extract raw Bun WebSocket — events will not reach this client");
        }

        // A newly opened frontend missed registrations from already-running workers.
        // Match live command broadcasts: personal commands belong only to their owner.
        const extensions = await managerSvc.listForUser(userId!, userRole);
        if (ws.raw?.readyState !== 1) return;
        const extensionCommands = extensions.flatMap(extension => {
          if (!extension.enabled || (extension.metadata?.install_scope === 'user' && extension.metadata.installed_by_user_id !== userId)) return [];
          const commands = getWorkerHost(extension.id)?.getRegisteredCommands() ?? [];
          return commands.length ? [{ extensionId: extension.id, extensionName: extension.name, commands }] : [];
        });
        ws.send(
          JSON.stringify({
            event: EventType.CONNECTED,
            payload: { message: "Connected to Lumiverse event bus", userId, role: userRole, extensionCommands },
            timestamp: Date.now(),
          })
        );
      } catch (err) {
        console.error("[WS] onOpen error:", err);
        ws.close(1011, "WebSocket authentication failed");
      }
    },
    async onMessage(event, ws) {
      try {
        // Refresh activity timestamp for sweep — any inbound message counts
        const raw = (ws as any).raw as import("bun").ServerWebSocket<unknown>;
        if (raw) eventBus.touchClient(raw);

        // Guard against oversized payloads. Most client messages are small
        // control frames, but extension backend messages can carry user data.
        const raw_data = event.data as string;
        const rawDataBytes = Buffer.byteLength(raw_data, "utf8");
        let sizeLimit = WS_MESSAGE_SIZE_LIMIT_DEFAULT;
        let detectedType: string | null = null;

        if (rawDataBytes > WS_MESSAGE_SIZE_LIMIT_DEFAULT) {
          const typeMatch = raw_data.slice(0, 256).match(/^\s*\{\s*"type"\s*:\s*"([^"]+)"/);
          detectedType = typeMatch?.[1] ?? null;
          if (detectedType === "SPINDLE_BACKEND_MSG") {
            sizeLimit = WS_MESSAGE_SIZE_LIMIT_SPINDLE_BACKEND_MSG;
          }
        }

        if (rawDataBytes > sizeLimit) {
          console.warn(
            `[WS] dropped oversized message: ${rawDataBytes} bytes ` +
              `(limit=${sizeLimit}, type=${detectedType ?? "unknown"})`,
          );
          return;
        }

        const data = JSON.parse(raw_data);
        if (data.type === "ping") {
          // Echo a client-generated probe id when present. This lets a resumed
          // PWA distinguish a new foreground round trip from a pong that was
          // queued before the document was frozen.
          ws.send(JSON.stringify({
            type: "pong",
            timestamp: Date.now(),
            ...(typeof data.id === "string" ? { id: data.id } : {}),
          }));
          return;
        }

        if (desktopNotificationOnly) return;
        if (heartbeatOnly) return;

        if (data.type === "visibility") {
          if (userId && sessionId) {
            eventBus.setUserVisibility(userId, frontendPresenceKey(sessionId, frontendSessionId), !!data.visible);
          }
          return;
        }

        if (data.type === "stream_focus") {
          if (raw && userId) {
            const chatId = typeof data.chatId === "string" ? data.chatId : null;
            eventBus.setClientStreamFocus(raw, userId, chatId);
          }
          return;
        }

        // ── Multiplayer room inbound messages ──
        // The acting participant is ALWAYS resolved from connection-scoped
        // roomAuth — a participantId in the payload is never trusted.
        if (data.type === "room_join") {
          // Local-account user joining a room (multi-tab / LAN). Peers connect
          // with a room token at upgrade instead (handled in onOpen).
          if (!userId) return;
          const roomId = typeof data.roomId === "string" ? data.roomId : null;
          if (!roomId) return;
          const join = multiplayerSvc.joinByUser(roomId, userId, {
            displayName: typeof data.displayName === "string" ? data.displayName : undefined,
            persona: data.persona,
          });
          if (!join.ok) {
            ws.send(JSON.stringify({ event: "ROOM_JOIN_REJECTED", payload: { roomId, reason: join.reason }, timestamp: Date.now() }));
            return;
          }
          // Only the host may set the room's character (bot) avatar — it's
          // relayed to peers (who can't fetch the owner-scoped endpoint).
          if (data.characterAvatar && join.participant.role === "host") {
            multiplayerSvc.setRoomCharacterAvatar(join.room.id, data.characterAvatar);
          }
          // The host gets chat/gen events on its user topic already; only peers
          // subscribe to the feed topic (avoids double-delivery to the host).
          if (raw) {
            eventBus.subscribeClientToRoom(raw, join.room.id, join.participant.id, {
              feed: join.participant.role !== "host",
            });
          }
          roomAuth = { roomId: join.room.id, participantId: join.participant.id };
          ws.send(JSON.stringify({
            event: EventType.ROOM_STATUS,
            payload: multiplayerSvc.buildHydrationPayload(join.room, join.participant.id),
            timestamp: Date.now(),
          }));
          return;
        }

        if (data.type === "room_leave") {
          if (!roomAuth) return;
          multiplayerSvc.leaveParticipant(roomAuth.roomId, roomAuth.participantId);
          if (raw) eventBus.unsubscribeClientFromRoom(raw, roomAuth.roomId, roomAuth.participantId);
          roomAuth = null;
          return;
        }

        if (data.type === "room_message") {
          if (!roomAuth) return;
          const result = multiplayerSvc.submitPeerMessage(
            roomAuth.roomId,
            roomAuth.participantId,
            data.content,
            data.associative_regex_append,
          );
          if (!result.ok) {
            ws.send(JSON.stringify({ event: "ROOM_MESSAGE_REJECTED", payload: { reason: result.reason }, timestamp: Date.now() }));
          }
          return;
        }

        if (data.type === "room_persona_change") {
          if (!roomAuth) return;
          multiplayerSvc.updateParticipantPersona(roomAuth.roomId, roomAuth.participantId, data.persona);
          return;
        }

        if (data.type === "room_persona_lorebook") {
          if (!roomAuth) return;
          multiplayerSvc.updateParticipantLorebook(roomAuth.roomId, roomAuth.participantId, data.lorebook);
          return;
        }

        if (data.type === "room_typing") {
          if (!roomAuth) return;
          multiplayerSvc.markTyping(roomAuth.roomId, roomAuth.participantId, !!data.typing);
          return;
        }

        if (data.type === "room_pass_turn") {
          if (!roomAuth) return;
          multiplayerSvc.passTurn(roomAuth.roomId, roomAuth.participantId);
          return;
        }

        if (data.type === "SPINDLE_TEXT_EDITOR_RESULT") {
          if (userId && data.requestId) {
            submitPresentationResult(userId, frontendSessionId, EventType.SPINDLE_TEXT_EDITOR_RESULT, data.requestId, {
              text: data.text,
              cancelled: data.cancelled !== false,
            });
          }
          return;
        }

        if (data.type === "SPINDLE_CONFIRM_RESULT") {
          if (userId && data.requestId) {
            submitPresentationResult(userId, frontendSessionId, EventType.SPINDLE_CONFIRM_RESULT, data.requestId, {
              confirmed: data.confirmed === true,
            });
          }
          return;
        }

        if (data.type === "SPINDLE_MODAL_RESULT") {
          if (userId && data.requestId) {
            submitPresentationResult(userId, frontendSessionId, EventType.SPINDLE_MODAL_RESULT, data.requestId, {
              dismissedBy: data.dismissedBy === "cleanup" ? "cleanup" : "user",
            });
          }
          return;
        }

        if (data.type === "SPINDLE_INPUT_PROMPT_RESULT") {
          if (userId && data.requestId) {
            submitPresentationResult(userId, frontendSessionId, EventType.SPINDLE_INPUT_PROMPT_RESULT, data.requestId, {
              value: typeof data.value === "string" ? data.value : null,
              cancelled: data.cancelled !== false,
            });
          }
          return;
        }

        if (data.type === "SPINDLE_BACKEND_MSG") {
          const extensionId = typeof data.extensionId === "string" ? data.extensionId : null;
          if (!extensionId) return;
          if (!userId) return;

          const ext = await managerSvc.getExtensionForUser(extensionId, userId, userRole);
          if (ws.raw?.readyState !== 1) return;
          if (!ext) {
            return;
          }

          const host = getWorkerHost(extensionId);
          if (!host) return;

          if (
            data.payload &&
            typeof data.payload === "object" &&
            (data.payload as Record<string, unknown>).type === "message_tag_intercepted"
          ) {
            eventBus.emit(EventType.MESSAGE_TAG_INTERCEPTED, {
              extensionId,
              identifier: host.manifest.identifier,
              ...(data.payload as Record<string, unknown>),
            }, userId);
          }

          host.sendFrontendMessage(data.payload, userId!, frontendSessionId);
        }

        if (data.type === "SPINDLE_FRONTEND_PROCESS_EVENT") {
          const extensionId = typeof data.extensionId === "string" ? data.extensionId : null;
          const processId = typeof data.processId === "string" ? data.processId : null;
          const processEvent = typeof data.event === "string" ? data.event : null;
          if (!extensionId || !processId || !processEvent || !userId) return;

          const ext = await managerSvc.getExtensionForUser(extensionId, userId, userRole);
          if (ws.raw?.readyState !== 1) return;
          if (!ext) return;

          const host = getWorkerHost(extensionId);
          if (!host) return;

          if (
            processEvent !== "ready" &&
            processEvent !== "heartbeat" &&
            processEvent !== "complete" &&
            processEvent !== "fail" &&
            processEvent !== "frontend_unloaded"
          ) {
            return;
          }

          host.handleFrontendProcessEvent(
            processId,
            userId,
            processEvent,
            typeof data.error === "string" ? data.error : undefined,
          );
          return;
        }

        if (data.type === "SPINDLE_FRONTEND_PROCESS_MSG") {
          const extensionId = typeof data.extensionId === "string" ? data.extensionId : null;
          const processId = typeof data.processId === "string" ? data.processId : null;
          if (!extensionId || !processId || !userId) return;

          const ext = await managerSvc.getExtensionForUser(extensionId, userId, userRole);
          if (ws.raw?.readyState !== 1) return;
          if (!ext) return;

          const host = getWorkerHost(extensionId);
          if (!host) return;

          host.handleFrontendProcessMessage(processId, userId, data.payload);
          return;
        }

        if (data.type === "SPINDLE_UI_REGISTRY_SYNC") {
          if (userId) {
            const { setUserExtensionDrawerTabs } = await import("../spindle/ui-frontend-state.service");
            if (ws.raw?.readyState !== 1) return;
            setUserExtensionDrawerTabs(userId, data.drawerTabs);
          }
          return;
        }

        if (data.type === "SPINDLE_COMMAND_INVOKE") {
          const extensionId = typeof data.extensionId === "string" ? data.extensionId : null;
          const commandId = typeof data.commandId === "string" ? data.commandId : null;
          if (!extensionId || !commandId || !userId) return;

          const ext = await managerSvc.getExtensionForUser(extensionId, userId, userRole);
          if (ws.raw?.readyState !== 1) return;
          if (!ext) return;

          const host = getWorkerHost(extensionId);
          if (!host) return;

          host.invokeCommand(commandId, data.context ?? {}, userId, frontendSessionId);
        }
      } catch (err) {
        // Malformed JSON is the common case — drop those silently. Any other
        // error here is a real bug (DB error, worker crash, etc.) that we
        // need a record of so we can debug from the operator log.
        if (err instanceof SyntaxError) return;
        console.error(
          "[WS] onMessage handler failed:",
          err instanceof Error ? err.stack || err.message : err,
        );
      }
    },
    onClose(_event, ws) {
      unregisterFrontendSession?.();
      const raw = (ws as any).raw as import("bun").ServerWebSocket<unknown>;
      if (raw) {
        eventBus.removeClient(raw);
      }
      if (roomAuth) {
        multiplayerSvc.handleDisconnect(roomAuth.roomId, roomAuth.participantId);
        roomAuth = null;
      }
    },
  });
});
