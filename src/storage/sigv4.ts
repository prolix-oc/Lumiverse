/**
 * AWS Signature Version 4 request signing for the object-storage client.
 *
 * Deliberately narrow: the app needs GET, PUT, HEAD, DELETE and a paginated
 * LIST, so this signs one request at a time and returns the headers to send.
 * Keeping it here rather than adding the AWS SDK keeps the dependency surface
 * where the rest of the project has it (hono, sharp, and little else).
 *
 * Reference: https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html
 */

import { createHmac } from "node:crypto";

const encoder = new TextEncoder();
const ALGORITHM = "AWS4-HMAC-SHA256";

export interface SigningCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  /** Temporary credentials (STS) carry a session token that must be sent too. */
  sessionToken?: string;
}

export interface SignParams {
  method: string;
  /** Bucket host, e.g. `s3.us-east-005.backblazeb2.com`. */
  host: string;
  /** Path-style (`/bucket/key`) or virtual-hosted style. */
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  /** Request body, needed for the payload hash. Omit for empty bodies. */
  body?: Uint8Array;
  /** Literal payload hash to sign, e.g. `UNSIGNED-PAYLOAD` for streamed bodies. */
  payloadHash?: string;
  region: string;
  service?: string;
  credentials: SigningCredentials;
  /** Injectable for deterministic tests. */
  now?: Date;
}

export function sha256Hex(data: Uint8Array | string): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

function hmac(key: Uint8Array | string, data: string): Uint8Array {
  return new Uint8Array(createHmac("sha256", key as string | Uint8Array).update(data).digest());
}

/** `2026-12-17T13:45:01.000Z` → `20261217T134501Z` */
export function amzDate(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

export function dateStamp(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

/** RFC 3986 encoding, as SigV4 requires (unlike encodeURIComponent for some chars). */
export function uriEncode(value: string, encodeSlash = true): string {
  let out = "";
  for (const char of value) {
    if (/[A-Za-z0-9_.~-]/.test(char)) out += char;
    else if (char === "/" && !encodeSlash) out += char;
    else out += encoder.encode(char).reduce((acc, byte) => acc + "%" + byte.toString(16).toUpperCase().padStart(2, "0"), "");
  }
  return out;
}

export function canonicalQueryString(query: Record<string, string> = {}): string {
  // S3 requires query parameters in the query string to stay unencoded, so the
  // pieces are encoded individually and joined with `&`.
  return Object.keys(query)
    .map((key) => [key, query[key]] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

export function canonicalHeaders(headers: Record<string, string>): { canonical: string; signedHeaders: string } {
  const entries = Object.entries(headers)
    .map(([key, value]) => [key.toLowerCase().trim(), value.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    canonical: entries.map(([key, value]) => `${key}:${value}\n`).join(""),
    signedHeaders: entries.map(([key]) => key).join(";"),
  };
}

export function signingKey(secretAccessKey: string, date: string, region: string, service: string): Uint8Array {
  const kDate = hmac(`AWS4${secretAccessKey}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

export function signRequest(params: SignParams): { headers: Record<string, string>; signature: string } {
  const now = params.now ?? new Date();
  const service = params.service ?? "s3";
  const region = params.region;
  const payloadHash =
    params.payloadHash ?? (params.body ? sha256Hex(params.body) : sha256Hex(""));

  const headers: Record<string, string> = {
    host: params.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate(now),
    ...params.headers,
  };
  if (params.credentials.sessionToken) headers["x-amz-security-token"] = params.credentials.sessionToken;

  const { canonical, signedHeaders } = canonicalHeaders(headers);
  const canonicalRequest = [
    params.method.toUpperCase(),
    params.path || "/",
    canonicalQueryString(params.query),
    canonical,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${dateStamp(now)}/${region}/${service}/aws4_request`;
  const stringToSign = [ALGORITHM, amzDate(now), scope, sha256Hex(canonicalRequest)].join("\n");

  const key = signingKey(params.credentials.secretAccessKey, dateStamp(now), region, service);
  const signature = createHmac("sha256", key).update(stringToSign).digest("hex");

  headers.authorization = `${ALGORITHM} Credential=${params.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers, signature };
}
