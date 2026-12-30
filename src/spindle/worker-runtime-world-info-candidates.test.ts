import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WorldInfoInterceptorChain } from './world-info-interceptor';

for (const mode of ['worker', 'process'] as const) test(`local candidates and same-callback votes survive ${mode} transport`, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spindle-local-lore-'));
  const entry = join(directory, 'backend.mjs');
  await Bun.write(entry, `spindle.registerWorldInfoInterceptor(async ctx => {
    if (ctx.chatId === 'preview') {
      let writeError;
      try { await spindle.userStorage.setJson('fixture.json', { fresh: true }); }
      catch (error) { writeError = error.message; }
      const resolved = await spindle.macros.resolve('fixture', { commit: true });
      return { writeError, text: resolved.text };
    }
    if (ctx.ownsPreset) throw new Error('owner selection failed');
    return ({
    additionalEntries: [{ id:'local', world_book_id:'ignored', comment:'Local', content:'raw', key:[], keysecondary:[],
      disabled:false, constant:true, extensions:{}, position:0, depth:0, role:'assistant', priority:100,
      probability:100, use_probability:false, automation_id:null, selective:false, selective_logic:0,
      group_name:'',group_override:false,group_weight:1,match_whole_words:false,case_sensitive:false,use_regex:false,
      prevent_recursion:false,exclude_recursion:false,delay_until_recursion:false,exclude_greeting:true,
      scan_depth:null,order_value:100,sticky:0,cooldown:0,delay:0 }],
    mutated:[{id:'local',content:'resolved',outputOrder:'insertion'}], captured:['local']
  }); },100);`);
  const registered = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<any>();
  const failed = Promise.withResolvers<any>();
  const previewReplies = new Map(['preview-query', 'preview-dry-run', 'preview-prompt'].map(id => [id, Promise.withResolvers<unknown>()]));
  let writes = 0;
  let send!: (message: unknown) => void;
  const receive = (message: any) => {
    if (message.type === 'permissions_get_granted') send({ type: 'response', requestId: message.requestId, result: ['generation'] });
    else if (message.type === 'user_storage_write') {
      writes++;
      send({ type: 'response', requestId: message.requestId });
    }
    else if (message.type === 'macros_resolve') {
      send({ type: 'response', requestId: message.requestId, result: { text: String(message.commit), diagnostics: [] } });
    }
    else if (message.type === 'register_world_info_interceptor') registered.resolve();
    else if (message.type === 'world_info_interceptor_result') {
      if (message.requestId === 'owner') failed.resolve(message);
      else if (previewReplies.has(message.requestId)) previewReplies.get(message.requestId)!.resolve(message.result);
      else reply.resolve(message.result);
    }
    else if (message.type === 'log' && message.level === 'error') { registered.reject(new Error(message.message)); reply.reject(new Error(message.message)); }
  };
  const runtime = join(import.meta.dir, 'worker-runtime.ts');
  let worker: Worker | undefined, child: ReturnType<typeof Bun.spawn> | undefined;
  if (mode === 'worker') { worker = new Worker(runtime); worker.onmessage = event => receive(event.data); send = message => worker!.postMessage(message); }
  else { child = Bun.spawn([process.execPath, runtime], { stdout: 'ignore', stderr: 'pipe', ipc: receive }); send = message => child!.send(message); }
  const timer = setTimeout(() => { registered.reject(new Error('Registration timed out')); reply.reject(new Error('World info timed out')); }, 5000);
  void reply.promise.catch(() => {});
  try {
    send({ type: 'init', manifest: { identifier: 'local_lore', entry_backend: pathToFileURL(entry).href, permissions: ['generation'] }, storagePath: directory });
    await registered.promise;
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: 'installation', priority: 100, handler: async ctx => {
      send({ type: 'world_info_interceptor_request', requestId: 'query', ctx }); return reply.promise;
    } });
    const result = await chain.run([], { chatId: 'chat', characterId: 'character', chatMetadata: {}, messages: [], chatTurn: 0,
      activationSettings: { globalScanDepth: null, maxRecursionPasses: 3 } });
    const id = JSON.stringify(['spindle', 'installation', 'chat', 'local']);
    expect(result.entries).toMatchObject([{ id, content: 'resolved', role: 'assistant' }]);
    expect([...result.captureRequests.get('installation')!]).toEqual([id]);
    expect(result.insertionOrderByEntryId.get(id)).toBe('installation');
    send({ type: 'world_info_interceptor_request', requestId: 'owner', ctx: { ownsPreset: true } });
    expect((await failed.promise).error).toBe('owner selection failed');
    send({ type: 'world_info_interceptor_request', requestId: 'preview-query', ctx: { chatId: 'preview', purpose: 'query' } });
    send({ type: 'world_info_interceptor_request', requestId: 'preview-dry-run', ctx: { chatId: 'preview', purpose: 'prompt', dryRun: true, ownsPreset: true } });
    send({ type: 'world_info_interceptor_request', requestId: 'preview-prompt', ctx: { chatId: 'preview', purpose: 'prompt', dryRun: false, ownsPreset: true } });
    const [query, dryRun, prompt] = await Promise.all([...previewReplies.values()].map(reply => reply.promise));
    expect(query).toMatchObject({ text: 'false', writeError: expect.stringContaining('read-only World Info evaluation') });
    expect(dryRun).toEqual(query);
    expect(prompt).toEqual({ text: 'true', writeError: undefined });
    expect(writes).toBe(1);
  } finally {
    clearTimeout(timer); worker?.terminate();
    if (child) { child.kill(); await child.exited; }
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);
