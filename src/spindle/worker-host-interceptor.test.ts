import { afterEach, expect, jest, test } from 'bun:test';
import type { ExtensionInfo, SpindleManifest } from 'lumiverse-spindle-types';
import { WorkerHost } from './worker-host';
import { worldInfoInterceptorChain } from './world-info-interceptor';
import { OwnedMacroResultError } from './macro-interceptor';
import { interceptorPipeline } from './interceptor-pipeline';
import { INTERNAL_PRESET_METADATA_KEY } from './preset-metadata-context';

const extensionId = 'interceptor-boundary-test';
afterEach(() => {
  interceptorPipeline.unregisterByExtension(extensionId);
  worldInfoInterceptorChain.unregisterByExtension(extensionId);
});

function fixture(required: boolean, identifier = extensionId) {
  const host = new WorkerHost(extensionId, {
    identifier, name: extensionId, interceptorTimeoutMs: 1000,
  } as SpindleManifest, {
    id: extensionId, identifier: extensionId, name: extensionId, version: '0.0.0',
    author: '', description: '', github: '', homepage: '', permissions: [],
    granted_permissions: [], enabled: true, installed_at: 0, updated_at: 0,
    has_frontend: false, has_backend: false, status: 'stopped',
    metadata: { install_scope: 'user', installed_by_user_id: 'user' },
  } satisfies ExtensionInfo);
  const posted: any[] = [];
  const internal = host as unknown as {
    hasPermission(permission: string): boolean;
    handleMessage(message: unknown): void;
    pendingRequests: Map<string, unknown>;
    runtime: { mode: string; pid: null; postMessage(message: unknown): void; terminate(): void };
  };
  internal.hasPermission = () => true;
  internal.runtime = { mode: 'worker', pid: null, postMessage: message => { posted.push(message); }, terminate() {} };
  internal.handleMessage({ type: 'register_interceptor', registrationId: 'registered', priority: 1, required });
  return { host, internal, posted };
}

test('registered macros get current preset variables and defaults when both scopes are granted', () => {
  const { host } = fixture(false);
  const worker = host as unknown as {
    hasInstallationPermission(name: string): boolean;
    projectMacroEnvironment(env: unknown): { extra: Record<string, unknown> };
  };
  const scopes = new Set(['presets', 'generation']);
  worker.hasInstallationPermission = name => scopes.has(name);
  const extra = {
    presetId: 'current', promptVariables: { toggle_a: 1 }, promptVariableDefaults: { toggle_a: 0 },
  };
  const project = () => worker.projectMacroEnvironment({
    character: {}, names: {}, variables: { local: new Map() }, dynamicMacros: {}, extra,
  }).extra;
  expect(project()).toMatchObject(extra);
  for (const missing of ['presets', 'generation']) {
    scopes.delete(missing);
    for (const key of Object.keys(extra)) expect(project()).not.toHaveProperty(key);
    scopes.add(missing);
  }
});

test('only owned lore selection rejects worker errors, timeouts and interrupted requests', async () => {
  const { host, internal, posted } = fixture(false);
  internal.handleMessage({ type: 'register_world_info_interceptor' });
  const select = (owned: boolean) => worldInfoInterceptorChain.run([], {
    chatId: 'chat', characterId: 'character', messages: [], chatMetadata: {}, chatTurn: 0,
    activationSettings: { globalScanDepth: 4, maxRecursionPasses: 3 },
  }, 'user', undefined, owned ? extensionId : undefined);
  jest.useFakeTimers();
  try {
    const native = select(false);
    jest.advanceTimersByTime(10000);
    expect((await native).entries).toEqual([]);
    const owned = select(true);
    expect(posted.at(-1).ctx.ownsPreset).toBe(true);
    jest.advanceTimersByTime(10000);
    await expect(owned).rejects.toThrow(/timed out/);
    const error = select(true);
    internal.handleMessage({ type: 'world_info_interceptor_result', requestId: posted.at(-1).requestId, error: 'selection failed' });
    await expect(error).rejects.toThrow(/selection failed/);
    const interrupted = select(true);
    host.notifyPermissionChanged('generation', false, []);
    await expect(interrupted).rejects.toThrow(OwnedMacroResultError);
    expect(internal.pendingRequests.size).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test('live revocation settles an active required interceptor and removes it from later runs', async () => {
  const { host, internal, posted } = fixture(true);
  const input = [{ role: 'user' as const, content: 'test input' }];
  const pending = interceptorPipeline.run(input, {}, 'user');
  const request = posted.find(message => message.type === 'intercept_request');
  internal.hasPermission = () => false;
  host.notifyPermissionChanged('interceptor', false, []);

  expect((await pending).messages).toEqual(input);
  expect(internal.pendingRequests.size).toBe(0);
  expect(posted).toContainEqual(expect.objectContaining({ type: 'intercept_abort', requestId: request.requestId }));
  expect(interceptorPipeline.count).toBe(0);

  internal.hasPermission = () => true;
  host.notifyPermissionChanged('interceptor', true, ['interceptor']);
  expect((await interceptorPipeline.run(input, {}, 'user')).messages).toEqual(input);
  expect(posted.filter(message => message.type === 'intercept_request')).toHaveLength(1);
});

test('the worker receives the preset id and only its own manifest-keyed preset metadata', async () => {
  const { internal, posted } = fixture(false, 'preset_scope_test');
  const shared = {
    chatId: 'chat', presetId: 'preset-1',
    [INTERNAL_PRESET_METADATA_KEY]: {
      preset_scope_test: { chatRanges: [{ start: -4, end: 0 }] },
      [extensionId]: { keyedBy: 'extension row id' },
      other_extension: { secret: 'other' },
    },
  };
  const pending = interceptorPipeline.run([], shared, 'user');
  const request = posted.find(message => message.type === 'intercept_request');
  expect(request.context.presetId).toBe('preset-1');
  expect(request.context.presetMetadata).toEqual({ chatRanges: [{ start: -4, end: 0 }] });
  expect(request.context).not.toHaveProperty(INTERNAL_PRESET_METADATA_KEY);
  expect(JSON.stringify(request.context)).not.toContain('other');
  request.context.presetMetadata.chatRanges[0].start = 99;
  expect(shared[INTERNAL_PRESET_METADATA_KEY].preset_scope_test.chatRanges[0].start).toBe(-4);
  internal.handleMessage({ type: 'intercept_result', requestId: request.requestId, registrationId: 'registered', messages: [] });
  await pending;
});

test('the worker receives a null preset id and no metadata when no preset was resolved', async () => {
  const { internal, posted } = fixture(false, 'preset_scope_test');
  const pending = interceptorPipeline.run([], { chatId: 'chat', presetId: null }, 'user');
  const request = posted.find(message => message.type === 'intercept_request');
  expect(request.context.presetId).toBeNull();
  expect(request.context.presetMetadata).toBeUndefined();
  internal.handleMessage({ type: 'intercept_result', requestId: request.requestId, registrationId: 'registered', messages: [] });
  await pending;
});

test('a required worker error rejects generation instead of returning the original prompt', async () => {
  const { internal, posted } = fixture(true);
  const pending = interceptorPipeline.run([{ role: 'user', content: 'unprocessed' }], {}, 'user').catch(error => error);
  const request = posted.find(message => message.type === 'intercept_request');
  expect(request).toBeDefined();
  internal.handleMessage({ type: 'intercept_result', requestId: request.requestId, registrationId: 'registered', messages: request.messages, error: 'Browser disconnected' });
  expect((await pending).message).toBe('Browser disconnected');
});

test('legacy registrations keep the previous optional worker failure behavior', async () => {
  const { internal, posted } = fixture(false);
  const messages = [{ role: 'user' as const, content: 'unprocessed' }];
  const pending = interceptorPipeline.run(messages, {}, 'user');
  const request = posted.find(message => message.type === 'intercept_request');
  internal.handleMessage({ type: 'intercept_result', requestId: request.requestId, registrationId: 'registered', messages, error: 'Optional failure' });
  expect((await pending).messages).toEqual(messages);
});

test('an empty worker error still rejects a required interceptor', async () => {
  const { internal, posted } = fixture(true);
  const pending = interceptorPipeline.run([], {}, 'user').catch(error => error);
  const request = posted.find(message => message.type === 'intercept_request');
  internal.handleMessage({ type: 'intercept_result', requestId: request.requestId, registrationId: 'registered', messages: [], error: '' });
  expect(await pending).toBeInstanceOf(Error);
});

test('replacing an interceptor does not change a pending invocation failure policy', async () => {
  const { internal, posted } = fixture(true);
  const pending = interceptorPipeline.run([], {}, 'user').catch(error => error);
  const request = posted.find(message => message.type === 'intercept_request');
  internal.handleMessage({ type: 'register_interceptor', registrationId: 'registered', priority: 1, required: false });
  internal.handleMessage({ type: 'intercept_result', requestId: request.requestId, registrationId: 'registered', messages: [], error: 'Original required failure' });
  expect((await pending).message).toBe('Original required failure');
});

test('a reply arriving during request delivery cannot be lost before registration', async () => {
  const { internal } = fixture(true);
  internal.runtime.postMessage = (raw) => {
    const message = raw as any;
    if (message.type === 'intercept_request') internal.handleMessage({
      type: 'intercept_result', requestId: message.requestId, registrationId: message.registrationId,
      messages: [], error: 'Immediate worker failure',
    });
  };
  expect((await interceptorPipeline.run([], {}, 'user').catch(error => error)).message).toBe('Immediate worker failure');
});

test('worker delivery failure releases the pending interceptor immediately', async () => {
  const { internal } = fixture(true);
  internal.runtime.postMessage = () => { throw new Error('Worker closed'); };
  expect((await interceptorPipeline.run([], {}, 'user').catch(error => error)).message).toBe('Extension worker stopped');
  expect(internal.pendingRequests.size).toBe(0);
});

test('cancellation sends an abort to the exact worker invocation and ignores a late result', async () => {
  const { internal, posted } = fixture(true);
  const controller = new AbortController();
  const pending = interceptorPipeline.run([], {}, 'user', controller.signal).catch(error => error);
  const request = posted.find(message => message.type === 'intercept_request');
  const reason = new Error('Stopped');
  controller.abort(reason);
  expect(await pending).toBe(reason);
  expect(posted.filter(message => message.type === 'intercept_abort')).toEqual([
    { type: 'intercept_abort', requestId: request.requestId, registrationId: 'registered', reason: 'Stopped' },
  ]);
  expect(() => internal.handleMessage({ type: 'intercept_result', requestId: request.requestId, registrationId: 'registered', messages: [], error: 'late' })).not.toThrow();
});

test('the interceptor deadline rejects and releases a worker invocation that never replies', async () => {
  const { internal, posted } = fixture(true);
  await expect(interceptorPipeline.run([], {}, 'user')).rejects.toThrow('timed out');
  expect(internal.pendingRequests.size).toBe(0);
  expect(posted.filter(message => message.type === 'intercept_abort')).toHaveLength(1);
});
