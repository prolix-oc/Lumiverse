import { describe, expect, test } from "bun:test";
import { loadEnv } from "./env";
import { createMediaStorage } from "./storage/media-storage";

/**
 * The wiring bug this covers: `loadEnv()` and the storage factory have to agree
 * on the shape of the S3 settings. They did not once — the environment carried
 * flat `accessKeyId`/`secretAccessKey` fields while `createMediaStorage()`
 * read `s3.credentials.*`, so a correctly configured server crashed on boot
 * with "MEDIA_STORAGE=s3 requires …" and systemd restart-looped it.
 */
function withEnv(vars: Record<string, string>, run: () => void): void {
  const previous = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  Object.assign(process.env, vars);
  try {
    run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const S3_VARS = {
  MEDIA_STORAGE: "s3",
  MEDIA_S3_BUCKET: "lumiverse",
  MEDIA_S3_ENDPOINT: "s3.us-east-005.backblazeb2.com",
  MEDIA_S3_REGION: "us-east-005",
  MEDIA_S3_PREFIX: "images",
  MEDIA_S3_ACCESS_KEY_ID: "key-id",
  MEDIA_S3_SECRET_ACCESS_KEY: "secret",
};

describe("media storage configuration", () => {
  test("loadEnv produces a config the storage factory accepts", () => {
    withEnv(S3_VARS, () => {
      const env = loadEnv();
      expect(env.mediaStorageDriver).toBe("s3");
      const storage = createMediaStorage({ driver: env.mediaStorageDriver, s3: env.mediaS3 ?? undefined });
      expect(storage.kind).toBe("s3");
      expect(storage.durable).toBe(true);
    });
  });

  test("the local driver stays the default", () => {
    withEnv({ MEDIA_STORAGE: "" }, () => {
      const env = loadEnv();
      expect(env.mediaStorageDriver).toBe("local");
      expect(env.mediaS3).toBeNull();
      expect(createMediaStorage({ driver: env.mediaStorageDriver, s3: env.mediaS3 ?? undefined }).durable).toBe(false);
    });
  });

  test("a missing credential is named, not silently accepted", () => {
    withEnv({ ...S3_VARS, MEDIA_S3_ACCESS_KEY_ID: "" }, () => {
      expect(() => loadEnv()).toThrow(/MEDIA_S3_ACCESS_KEY_ID/);
    });
  });

  test("prefixes lose their slashes and path style defaults to on", () => {
    withEnv({ ...S3_VARS, MEDIA_S3_PREFIX: "/photos/", MEDIA_S3_PATH_STYLE: "" }, () => {
      const env = loadEnv();
      expect(env.mediaS3?.prefix).toBe("photos");
      expect(env.mediaS3?.pathStyle).toBe(true);
    });
  });
});
