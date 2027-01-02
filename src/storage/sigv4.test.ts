import { describe, expect, test } from "bun:test";
import {
  amzDate,
  canonicalHeaders,
  canonicalQueryString,
  dateStamp,
  sha256Hex,
  signRequest,
  signingKey,
  uriEncode,
} from "./sigv4";

const credentials = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};

const fixedDate = new Date("2026-12-17T13:45:01.000Z");

describe("sigv4 primitives", () => {
  test("formats timestamps in the two shapes S3 wants", () => {
    expect(amzDate(fixedDate)).toBe("20261217T134501Z");
    expect(dateStamp(fixedDate)).toBe("20261217");
  });

  test("encodes paths the way SigV4 requires", () => {
    expect(uriEncode("a b+c")).toBe("a%20b%2Bc");
    expect(uriEncode("dir/file name.png")).toBe("dir%2Ffile%20name.png");
    expect(uriEncode("dir/file name.png", false)).toBe("dir/file%20name.png");
    expect(uriEncode("~_-.")).toBe("~_-.");
  });

  test("sorts and encodes query parameters", () => {
    expect(canonicalQueryString({ b: "2", a: "1", "list-type": "2" })).toBe("a=1&b=2&list-type=2");
    expect(canonicalQueryString({ prefix: "a/b c" })).toBe("prefix=a%2Fb%20c");
    expect(canonicalQueryString({})).toBe("");
  });

  test("lowercases, trims and sorts headers", () => {
    const { canonical, signedHeaders } = canonicalHeaders({ "X-Amz-Date": " 20261217T134501Z ", Host: "example" });
    expect(signedHeaders).toBe("host;x-amz-date");
    expect(canonical).toBe("host:example\nx-amz-date:20261217T134501Z\n");
  });

  test("derives a deterministic signing key", () => {
    const key = signingKey(credentials.secretAccessKey, "20261217", "us-east-1", "s3");
    expect(key.length).toBe(32);
    expect(Buffer.from(key).toString("hex")).toBe(
      Buffer.from(signingKey(credentials.secretAccessKey, "20261217", "us-east-1", "s3")).toString("hex"),
    );
    expect(Buffer.from(signingKey(credentials.secretAccessKey, "20261218", "us-east-1", "s3")).toString("hex")).not.toBe(
      Buffer.from(key).toString("hex"),
    );
  });

  test("hashes empty and non-empty bodies", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex(new TextEncoder().encode("hello"))).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });
});

describe("signRequest", () => {
  test("produces the documented Authorization shape", () => {
    const { headers, signature } = signRequest({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      headers: { range: "bytes=0-9" },
      region: "us-east-1",
      credentials,
      now: fixedDate,
    });

    expect(headers.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/20261217/us-east-1/s3/aws4_request, ` +
        `SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=${signature}`,
    );
    expect(headers["x-amz-content-sha256"]).toBe(sha256Hex(""));
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
  });

  test("is deterministic for identical inputs and changes with the body", () => {
    const base = {
      method: "PUT",
      host: "s3.us-east-005.backblazeb2.com",
      path: "/bucket/images/a.webp",
      region: "us-east-005",
      credentials,
      now: fixedDate,
    } as const;

    const first = signRequest({ ...base, body: new TextEncoder().encode("one") }).signature;
    const again = signRequest({ ...base, body: new TextEncoder().encode("one") }).signature;
    const other = signRequest({ ...base, body: new TextEncoder().encode("two") }).signature;

    expect(first).toBe(again);
    expect(first).not.toBe(other);
  });

  test("signs UNSIGNED-PAYLOAD literally when asked", () => {
    const { headers } = signRequest({
      method: "PUT",
      host: "s3.example.com",
      path: "/b/k.webp",
      region: "us-east-1",
      credentials,
      payloadHash: "UNSIGNED-PAYLOAD",
      now: fixedDate,
    });
    expect(headers["x-amz-content-sha256"]).toBe("UNSIGNED-PAYLOAD");
  });

  test("includes the session token when one is supplied", () => {
    const { headers } = signRequest({
      method: "GET",
      host: "s3.example.com",
      path: "/b/k",
      region: "us-east-1",
      credentials: { ...credentials, sessionToken: "token-123" },
      now: fixedDate,
    });
    expect(headers["x-amz-security-token"]).toBe("token-123");
    expect(headers.authorization).toContain("x-amz-security-token");
  });
});
