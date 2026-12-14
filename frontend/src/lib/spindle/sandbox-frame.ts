import type { RequestInitDTO, SpindleSandboxFrameHandle, SpindleSandboxFrameOptions } from 'lumiverse-spindle-types'
import { uuidv7 } from '@/lib/uuid'
import { dispatchMessageContentLayout } from '@/lib/message-content-layout'
import { stampExtensionRoot } from './extension-root-stamp'

export interface SandboxCorsResponse {
  status: number
  statusText: string
  headers: Record<string, string>
  body: Uint8Array
  encoding?: 'base64'
}

export interface SandboxCorsProxy {
  isGranted(): boolean
  request(url: string, options?: RequestInitDTO): Promise<SandboxCorsResponse>
}

interface SandboxFrameRecord {
  extensionId: string
  iframe: HTMLIFrameElement
  token: string
  handlers: Set<(payload: unknown) => void>
  minHeight: number
  maxHeight: number
  destroyed: boolean
  corsProxy?: SandboxCorsProxy
  allowEval: boolean
}

const SANDBOX_MESSAGE_KEY = '__lumiverseSpindleSandbox'
export const SANDBOX_CORS_PERMISSION_DENIED = 'PERMISSION_DENIED: cors_proxy — CORS proxy permission not granted'
const sandboxFrames = new Map<string, SandboxFrameRecord>()

let bridgeInstalled = false

function sendCorsPermission(record: SandboxFrameRecord): void {
  record.iframe.contentWindow?.postMessage({
    [SANDBOX_MESSAGE_KEY]: SANDBOX_MESSAGE_KEY,
    token: record.token,
    kind: 'cors-proxy-permission',
    granted: record.corsProxy?.isGranted() === true,
  }, '*')
}

export function refreshSandboxCorsPermission(extensionId: string): void {
  for (const record of sandboxFrames.values()) {
    if (record.extensionId === extensionId && record.corsProxy) sendCorsPermission(record)
  }
}

function ensureBridgeInstalled(): void {
  if (bridgeInstalled || typeof window === 'undefined') return
  window.addEventListener('message', handleSandboxMessage)
  bridgeInstalled = true
}

function handleSandboxMessage(event: MessageEvent): void {
  const data = event.data
  if (!data || typeof data !== 'object') return

  const wire = data as {
    __lumiverseSpindleSandbox?: unknown
    token?: unknown
    payload?: unknown
    height?: unknown
    kind?: unknown
    requestId?: unknown
    url?: unknown
    options?: unknown
  }
  if (wire.__lumiverseSpindleSandbox !== SANDBOX_MESSAGE_KEY) return
  if (typeof wire.token !== 'string' || !wire.token) return

  const record = sandboxFrames.get(wire.token)
  if (!record || record.destroyed) return
  if (event.source !== record.iframe.contentWindow) return

  if (typeof wire.height === 'number' && Number.isFinite(wire.height)) {
    const nextHeight = Math.max(
      record.minHeight,
      Math.min(record.maxHeight, Math.round(wire.height))
    )
    if (record.iframe.style.height !== `${nextHeight}px`) {
      // Auto-sized message widgets can continue expanding after their initial
      // insertion (fonts, images, extension rendering). Dispatch before the
      // height write so a containing virtual chat row can preserve its anchor.
      dispatchMessageContentLayout(record.iframe, { preserveScrollAnchor: true })
      record.iframe.style.height = `${nextHeight}px`
    }
    return
  }

  if (wire.kind === 'cors-proxy-ready') {
    sendCorsPermission(record)
    return
  }

  if (wire.kind === 'cors-proxy-request') {
    const requestId = String(wire.requestId ?? '')
    const url = String(wire.url ?? '')
    const options = wire.options as RequestInitDTO | undefined
    Promise.resolve().then(() => {
      if (!record.corsProxy?.isGranted()) throw new Error(SANDBOX_CORS_PERMISSION_DENIED)
      return record.corsProxy.request(url, options)
    }).then(
      (result) => {
        if (record.destroyed) return
        record.iframe.contentWindow?.postMessage(
          {
            [SANDBOX_MESSAGE_KEY]: SANDBOX_MESSAGE_KEY,
            token: wire.token,
            kind: 'cors-proxy-response',
            requestId,
            result,
          },
          '*'
        )
      },
      (error) => {
        if (record.destroyed) return
        record.iframe.contentWindow?.postMessage(
          {
            [SANDBOX_MESSAGE_KEY]: SANDBOX_MESSAGE_KEY,
            token: wire.token,
            kind: 'cors-proxy-response',
            requestId,
            error: error instanceof Error ? error.message : String(error),
          },
          '*'
        )
      }
    )
    return
  }

  for (const handler of record.handlers) {
    try {
      handler(wire.payload)
    } catch (err) {
      console.error('[Spindle] Sandbox frame message handler failed:', err)
    }
  }
}

export function createSandboxFrame(
  extensionId: string,
  options: SpindleSandboxFrameOptions,
  corsProxy?: SandboxCorsProxy,
): SpindleSandboxFrameHandle {
  ensureBridgeInstalled()

  const token = makeSandboxToken()
  const minHeight = clampDimension(options.minHeight ?? 40, 1, 4000)
  const maxHeight = clampDimension(options.maxHeight ?? 4000, minHeight, 4000)
  const initialHeight = clampDimension(options.initialHeight ?? minHeight, minHeight, maxHeight)

  const iframe = document.createElement('iframe')
  stampExtensionRoot(iframe, extensionId, 'data-spindle-ext')
  iframe.setAttribute('data-spindle-sandbox-frame', token)
  iframe.setAttribute('sandbox', 'allow-scripts')
  iframe.setAttribute(
    'allow',
    "accelerometer 'none'; autoplay 'none'; camera 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; encrypted-media 'none'; geolocation 'none'; gyroscope 'none'; hid 'none'; microphone 'none'; midi 'none'; payment 'none'; serial 'none'; usb 'none'; web-share 'none'"
  )
  iframe.referrerPolicy = 'no-referrer'
  iframe.style.width = '100%'
  iframe.style.height = `${initialHeight}px`
  iframe.style.border = 'none'
  iframe.style.display = 'block'
  iframe.style.overflow = 'hidden'
  iframe.style.background = 'transparent'
  iframe.style.maxWidth = 'none'
  iframe.style.maxHeight = 'none'

  const record: SandboxFrameRecord = {
    extensionId,
    iframe,
    token,
    handlers: new Set(),
    minHeight,
    maxHeight,
    destroyed: false,
    corsProxy,
    allowEval: options.allowEval === true,
  }
  sandboxFrames.set(token, record)

  const destroy = () => {
    if (record.destroyed) return
    record.destroyed = true
    record.handlers.clear()
    sandboxFrames.delete(token)
    iframe.remove()
  }

  const handle: SpindleSandboxFrameHandle = {
    element: iframe,
    setContent(html: string) {
      if (record.destroyed) return
      iframe.srcdoc = buildSandboxDocument({
        html,
        token,
        autoResize: options.autoResize !== false,
        minHeight,
        maxHeight,
        corsProxy: !!record.corsProxy,
        corsProxyGranted: record.corsProxy?.isGranted() === true,
        allowEval: record.allowEval,
      })
    },
    postMessage(payload: unknown) {
      if (record.destroyed) return
      iframe.contentWindow?.postMessage(
        {
          [SANDBOX_MESSAGE_KEY]: SANDBOX_MESSAGE_KEY,
          token,
          payload,
          kind: 'host-message',
        },
        '*'
      )
    },
    onMessage(handler: (payload: unknown) => void) {
      record.handlers.add(handler)
      return () => {
        record.handlers.delete(handler)
      }
    },
    destroy,
  }

  handle.setContent(options.html)
  return handle
}

function buildSandboxDocument(options: {
  html: string
  token: string
  autoResize: boolean
  minHeight: number
  maxHeight: number
  corsProxy?: boolean
  corsProxyGranted?: boolean
  allowEval?: boolean
}): string {
  const injection = buildHeadInjection(options)
  const html = options.html || ''

  if (/<(?:!doctype\b|html\b|head\b|body\b)/i.test(html)) {
    const withHead = injectIntoHead(html, injection)
    return injectBeforeCloseBody(withHead, '')
  }

  return `<!DOCTYPE html><html><head>${injection}</head><body>${html}</body></html>`
}

function buildHeadInjection(options: {
  token: string
  autoResize: boolean
  minHeight: number
  maxHeight: number
  corsProxy?: boolean
  corsProxyGranted?: boolean
  allowEval?: boolean
}): string {
  const tokenLit = JSON.stringify(options.token)
  const autoResizeLit = options.autoResize ? 'true' : 'false'
  const scriptSrc = options.allowEval ? "'unsafe-inline' 'unsafe-eval'" : "'unsafe-inline'"
  const minHeightLit = String(options.minHeight)
  const maxHeightLit = String(options.maxHeight)

  const sandboxApiParts = [
    'postMessage:function(payload){postWire({payload:payload});}',
    'onMessage:function(handler){if(typeof handler!=="function")return function(){};hostMessageHandlers.push(handler);return function(){var idx=hostMessageHandlers.indexOf(handler);if(idx!==-1)hostMessageHandlers.splice(idx,1);};}',
    'requestResize:function(height){requestResize(typeof height==="number"?height:Number(height));}',
  ]

  if (options.corsProxy) {
    sandboxApiParts.push(
      'get corsProxy(){return CORS_GRANTED?corsProxyRequest:undefined;}',
      'get fetchAudio(){return CORS_GRANTED?fetchAudio:undefined;}',
      'get createAudio(){return CORS_GRANTED?createAudioHandle:undefined;}',
      'get fetchFont(){return CORS_GRANTED?fetchFont:undefined;}'
    )
  }

  return [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${scriptSrc}; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; connect-src 'none'; media-src data: blob:; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'; navigate-to 'none'; upgrade-insecure-requests;">`,
    '<meta name="color-scheme" content="dark light">',
    '<style>html,body{margin:0;padding:0;background:transparent!important}body{box-sizing:border-box;overflow-x:hidden}:root{color-scheme:dark light}</style>',
    '<script>(function(){',
    `var KEY=${JSON.stringify(SANDBOX_MESSAGE_KEY)};`,
    `var TOKEN=${tokenLit};`,
    `var AUTO_RESIZE=${autoResizeLit};`,
    `var MIN_HEIGHT=${minHeightLit};`,
    `var MAX_HEIGHT=${maxHeightLit};`,
    `var CORS_GRANTED=${options.corsProxyGranted === true};`,
    'var hostMessageHandlers=[];',
    'var resizeObserver=null;',
    'var mutationObserver=null;',
    'var lastHeight=-1;',
    'function clampHeight(value){if(!Number.isFinite(value))return MIN_HEIGHT;return Math.max(MIN_HEIGHT,Math.min(MAX_HEIGHT,Math.ceil(value)));}',
    'function postWire(extra){try{window.parent.postMessage(Object.assign({__lumiverseSpindleSandbox:KEY,token:TOKEN},extra),"*");}catch{}}',
    `function corsProxyRequest(url, options) {
      if (!CORS_GRANTED) return Promise.reject(new Error(${JSON.stringify(SANDBOX_CORS_PERMISSION_DENIED)}));
      return new Promise(function(resolve, reject) {
        var requestId = Math.random().toString(36).slice(2) + Date.now().toString(36);
        function onResponse(event) {
          var data = event.data;
          if (event.source !== window.parent || !data || typeof data !== "object") return;
          if (data.__lumiverseSpindleSandbox !== KEY || data.token !== TOKEN || data.kind !== "cors-proxy-response") return;
          if (data.requestId !== requestId) return;
          window.removeEventListener("message", onResponse);
          if (data.error) reject(new Error(data.error));
          else resolve(data.result);
        }
        window.addEventListener("message", onResponse);
        postWire({kind: "cors-proxy-request", requestId: requestId, url: url, options: options});
      });
    }`,
    'function proxyBytes(result){var body=result&&result.body;if(body instanceof Uint8Array)return body;if(body instanceof ArrayBuffer)return new Uint8Array(body);if(body&&body.buffer instanceof ArrayBuffer)return new Uint8Array(body.buffer,body.byteOffset||0,body.byteLength);if(typeof body==="string"){var binary=atob(body);var bytes=new Uint8Array(binary.length);for(var i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return bytes;}throw new Error("CORS proxy did not return a binary body");}',
    'function proxyHeader(result,name){var headers=result&&result.headers;if(!headers||typeof headers!=="object")return "";var target=String(name).toLowerCase();for(var key in headers){if(String(key).toLowerCase()===target)return String(headers[key]||"");}return "";}',
    'function fetchMediaBlob(kind,url,options){return corsProxyRequest(url,Object.assign({},options||{},{responseType:"arraybuffer",mediaType:kind})).then(function(result){var bytes=proxyBytes(result);var contentType=proxyHeader(result,"content-type").split(";")[0].trim()||(kind==="audio"?"audio/mpeg":kind==="font"?"font/woff2":"application/octet-stream");var blobUrl=URL.createObjectURL(new Blob([bytes],{type:contentType}));return Object.freeze({url:blobUrl,contentType:contentType,sizeBytes:bytes.byteLength,revoke:function(){URL.revokeObjectURL(blobUrl);}});});}',
    'function fetchAudio(url,options){return fetchMediaBlob("audio",url,options);}',
    'function fetchFont(url,options){return fetchMediaBlob("font",url,options);}',
    'function createAudioHandle(url,options){options=options||{};return fetchMediaBlob("audio",url,options.request).then(function(resource){var audio=new Audio(resource.url);if(options.controls!==undefined)audio.controls=!!options.controls;if(options.loop!==undefined)audio.loop=!!options.loop;if(options.muted!==undefined)audio.muted=!!options.muted;if(options.preload)audio.preload=String(options.preload);if(typeof options.volume==="number")audio.volume=Math.max(0,Math.min(1,options.volume));return Object.freeze({url:resource.url,contentType:resource.contentType,sizeBytes:resource.sizeBytes,element:audio,play:function(){return audio.play();},pause:function(){audio.pause();},revoke:resource.revoke,destroy:function(){audio.pause();audio.removeAttribute("src");try{audio.load();}catch{}audio.remove();resource.revoke();}});});}',
    'function measureHeight(){var body=document.body;var doc=document.documentElement;if(!body)return MIN_HEIGHT;return Math.max(body.scrollHeight,body.offsetHeight,doc?doc.scrollHeight:0,doc?doc.offsetHeight:0,MIN_HEIGHT);}',
    'function requestResize(height){var next=clampHeight(typeof height==="number"?height:measureHeight());if(next===lastHeight)return;lastHeight=next;postWire({height:next});}',
    `function onHostMessage(event) {
      var data = event.data;
      if (event.source !== window.parent || !data || typeof data !== "object") return;
      if (data.__lumiverseSpindleSandbox !== KEY || data.token !== TOKEN) return;
      if (data.kind === "cors-proxy-permission") {
        CORS_GRANTED = data.granted === true;
        return;
      }
      if (data.kind !== "host-message") return;
      for (var i = 0; i < hostMessageHandlers.length; i++) {
        try { hostMessageHandlers[i](data.payload); } catch {}
      }
    }`,
    'function observeSize(){if(!AUTO_RESIZE||!document.body)return;requestResize();window.addEventListener("load",requestResize);window.addEventListener("resize",requestResize);if(typeof ResizeObserver!=="undefined"){try{resizeObserver=new ResizeObserver(function(){requestResize();});resizeObserver.observe(document.documentElement);resizeObserver.observe(document.body);}catch{}}if(typeof MutationObserver!=="undefined"){try{mutationObserver=new MutationObserver(function(){requestResize();});mutationObserver.observe(document.documentElement,{attributes:true,childList:true,characterData:true,subtree:true});}catch{}}}',
    'window.addEventListener("message",onHostMessage);',
    `window.spindleSandbox=Object.freeze({${sandboxApiParts.join(',')}});`,
    options.corsProxy ? 'postWire({kind:"cors-proxy-ready"});' : '',
    'if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",observeSize,{once:true});else observeSize();',
    '})();</script>',
  ].join('')
}

function injectIntoHead(html: string, blob: string): string {
  const openHead = html.match(/<head\b[^>]*>/i)
  if (openHead && openHead.index !== undefined) {
    const index = openHead.index + openHead[0].length
    return html.slice(0, index) + blob + html.slice(index)
  }

  return blob + html
}

function injectBeforeCloseBody(html: string, blob: string): string {
  if (!blob) return html
  const closeBodyIndex = html.search(/<\/body>/i)
  if (closeBodyIndex === -1) return html + blob
  return html.slice(0, closeBodyIndex) + blob + html.slice(closeBodyIndex)
}

function clampDimension(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, Math.round(value)))
}

function makeSandboxToken(): string {
  // uuidv7() uses crypto.getRandomValues(), which (unlike crypto.randomUUID())
  // is available in insecure contexts on Chrome/Android — no fallback needed.
  return uuidv7()
}
