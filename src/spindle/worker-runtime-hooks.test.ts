import { uuidv4 } from "../utils/uuid";
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ExtensionInfo, SpindleManifest } from 'lumiverse-spindle-types';
import { macroInterceptorChain, OwnedMacroResultError } from './macro-interceptor';
import { WorkerHost } from './worker-host';

test('worker hooks preserve thrown values and propagate cancellation across the process boundary', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spindle-hook-test-'));
  const entry = join(directory, 'backend.mjs');
  await Bun.write(entry, `
    async function handle(context, signal) {
      if (context.wait) {
        spindle.sendToFrontend({ waiting: context.id });
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        throw signal.reason;
      }
      throw context.failure;
    }
    spindle.registerMacroInterceptor(async (ctx) => {
      if (ctx.template === 'THROW_BOOM') throw new Error('owned syntax failure');
      if (ctx.template === 'DRY_PREVIEW') {
        await Bun.sleep(1);
        spindle.updateMacroValue('test-owned-preview', 'preview');
      }
      return { text: ctx.template, touchedVars: [ctx.sourceOwner.extensionIdentifier] };
    }, 42, { handlesOwnedSources: true });
    spindle.registerContextHandler(handle, 100, { required: true });
    spindle.registerInterceptor((_messages, context) => handle(context, context.signal), { required: true });
    spindle.onFrontendMessage((payload, userId, frontendSessionId) => {
      spindle.sendToFrontend(payload, userId, { frontendSessionId });
    });
  `);
  const received: any[] = [];
  const listeners = new Set<() => void>();
  const worker = Bun.spawn([process.execPath, join(import.meta.dir, 'worker-runtime.ts')], {
    stdout: 'ignore', stderr: 'pipe',
    ipc(message: any, child) {
      if (message.type === 'permissions_get_granted') {
        child.send({ type: 'response', requestId: message.requestId, result: ['context_handler', 'interceptor'] });
      }
      received.push(message);
      for (const listener of listeners) listener();
    },
  });
  function waitFor(predicate: (message: any) => boolean): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        listeners.delete(check);
        reject(new Error('Worker did not deliver the expected hook response'));
      }, 2_000);
      const check = () => {
        const message = received.find(predicate);
        if (!message) return;
        clearTimeout(timer);
        listeners.delete(check);
        resolve(message);
      };
      listeners.add(check);
      check();
    });
  }
  try {
    worker.send({ type: 'init', manifest: { identifier: 'hook-test', entry_backend: pathToFileURL(entry).href }, storagePath: directory });
    await waitFor(message => message.message === '__worker_ready__');
    expect(received.find(message => message.type === 'register_macro_interceptor')).toMatchObject({ priority: 42, handlesOwnedSources: true });
    worker.send({ type: 'macro_interceptor_request', requestId: 'owned-macro', ctx: { template: '{{setvar::x::1}}', sourceOwner: { extensionIdentifier: 'hook-test' } } });
    expect((await waitFor(message => message.type === 'macro_interceptor_result' && message.requestId === 'owned-macro')).result)
      .toEqual({ text: '{{setvar::x::1}}', touchedVars: ['hook-test'] });
    worker.send({ type: 'macro_interceptor_request', requestId: 'owned-macro-err', ctx: { template: 'THROW_BOOM', sourceOwner: { extensionIdentifier: 'hook-test' } } });
    expect(await waitFor(message => message.type === 'macro_interceptor_result' && message.requestId === 'owned-macro-err'))
      .toMatchObject({ requestId: 'owned-macro-err', error: 'owned syntax failure' });
    worker.send({
      type: 'macro_interceptor_request',
      requestId: 'owned-preview',
      ctx: {
        template: 'DRY_PREVIEW',
        sourceOwner: { extensionIdentifier: 'hook-test' },
        assemblyId: 'preview',
        commit: false,
      },
    });
    expect(await waitFor(message => message.type === 'macro_interceptor_result' && message.requestId === 'owned-preview'))
      .toMatchObject({ error: expect.stringContaining('non-committing macro resolution') });
    expect(received.some(message => message.type === 'update_macro_value')).toBe(false);
    const registration = received.find(message => message.type === 'register_interceptor');
    expect(registration.required).toBe(true);
    expect(received.find(message => message.type === 'register_context_handler').required).toBe(true);
    worker.send({ type: 'frontend_message', userId: 'owner', frontendSessionId: '0123456789abcdef0123456789abcdef', payload: { echo: true } });
    expect(await waitFor(message => message.type === 'frontend_message' && message.payload.echo)).toMatchObject({
      userId: 'owner', frontendSessionId: '0123456789abcdef0123456789abcdef', payload: { echo: true },
    });
    for (const kind of ['context_handler', 'intercept']) {
      for (const failure of [null, undefined, '', 'failure', false, 0]) {
        const requestId = uuidv4();
        worker.send({ type: `${kind}_request`, requestId, registrationId: registration.registrationId, messages: [], context: { failure } });
        const response = await waitFor(message => message.type === `${kind}_result` && message.requestId === requestId);
        expect(response.error).toBe(String(failure));
      }
      const requestId = uuidv4();
      worker.send({ type: `${kind}_request`, requestId, registrationId: registration.registrationId, messages: [], context: { wait: true, id: requestId } });
      await waitFor(message => message.type === 'frontend_message' && message.payload.waiting === requestId);
      worker.send({ type: `${kind}_abort`, requestId, registrationId: registration.registrationId, reason: 'Cancelled by test' });
      const response = await waitFor(message => message.type === `${kind}_result` && message.requestId === requestId);
      expect(response.error).toBe('Cancelled by test');
    }
  } finally {
    worker.kill();
    await worker.exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

test('WorkerHost propagates macro_interceptor_result errors to OwnedMacroResultError and advertises owned-preset-evaluation-v1', async () => {
  const extensionId = 'owned-macro-err-host-test';
  const host = new WorkerHost(
    extensionId,
    { identifier: extensionId, name: extensionId, permissions: ['macro_interceptor'] } as unknown as SpindleManifest,
    {
      id: extensionId, identifier: extensionId, name: extensionId, version: '0.0.0',
      author: '', description: '', github: '', homepage: '', permissions: ['macro_interceptor'],
      granted_permissions: ['macro_interceptor'], enabled: true, installed_at: 0, updated_at: 0,
      has_frontend: false, has_backend: false, status: 'stopped',
      metadata: { install_scope: 'user', installed_by_user_id: 'owner-user' },
    } satisfies ExtensionInfo,
  );
  const posted: any[] = [];
  const internal = host as unknown as {
    hasPermission(permission: string): boolean;
    handleMessage(message: unknown): void;
    runtime: { mode: string; pid: null; postMessage(message: unknown): void; terminate(): void };
  };
  internal.hasPermission = () => true;
  internal.runtime = {
    mode: 'worker',
    pid: null,
    postMessage: (msg: any) => {
      posted.push(msg);
      if (msg.type === 'macro_interceptor_request') {
        internal.handleMessage({
          type: 'macro_interceptor_result',
          requestId: msg.requestId,
          result: undefined,
          error: 'unterminated {{#when}} block',
        });
      }
    },
    terminate() {},
  };

  try {
    internal.handleMessage({ type: 'register_macro_interceptor', priority: 10, handlesOwnedSources: true });
    await expect(
      macroInterceptorChain.runOwned({
        template: '{{#when::1}}',
        env: {
          commit: false,
          names: {} as any,
          character: {} as any,
          chat: {} as any,
          system: {} as any,
          variables: { local: {}, global: {}, chat: {} },
          dynamicMacros: {},
          extra: {},
        },
        commit: false,
        phase: 'prompt',
        sourceOwner: { extensionIdentifier: extensionId },
        userId: 'owner-user',
      }),
    ).rejects.toThrow(OwnedMacroResultError);

    try {
      await macroInterceptorChain.runOwned({
        template: '{{#when::1}}',
        env: {
          commit: false,
          names: {} as any,
          character: {} as any,
          chat: {} as any,
          system: {} as any,
          variables: { local: {}, global: {}, chat: {} },
          dynamicMacros: {},
          extra: {},
        },
        commit: false,
        phase: 'prompt',
        sourceOwner: { extensionIdentifier: extensionId },
        userId: 'owner-user',
      });
    } catch (err) {
      expect(err).toBeInstanceOf(OwnedMacroResultError);
      expect((err as Error).message).toContain('unterminated {{#when}} block');
    }

    // Verify WorkerHost advertises owned-preset-evaluation-v1 in init capabilities
    const source = await Bun.file(join(import.meta.dir, 'worker-host.ts')).text();
    expect(source).toContain('"owned-preset-evaluation-v1": 1');
  } finally {
    macroInterceptorChain.unregisterByExtension(extensionId);
  }
});
