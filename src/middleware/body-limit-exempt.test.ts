import { describe, expect, test } from "bun:test";
import { isLargeUploadBodyLimitExemptPath } from "./body-limit-exempt";

describe("isLargeUploadBodyLimitExemptPath", () => {
  test("lets only animated-crop POSTs use the route's 50 MB file cap", () => {
    expect(isLargeUploadBodyLimitExemptPath('/api/v1/images/crop-animated', 'POST')).toBe(true);
    expect(isLargeUploadBodyLimitExemptPath('/api/v1/images/crop-animated', 'GET')).toBe(false);
    expect(isLargeUploadBodyLimitExemptPath('/api/v1/images/crop-animated/extra', 'POST')).toBe(false);
  });
  test.each([
    "/api/v1/characters/abc/expressions/upload-zip",
    "/api/v1/characters/abc/expressions/groups/Group%20A/upload-zip",
  ])("uses the expression upload cap only for POST %s", (path) => {
    expect(isLargeUploadBodyLimitExemptPath(path, "POST")).toBe(true);
    expect(isLargeUploadBodyLimitExemptPath(path, "PUT")).toBe(false);
    expect(isLargeUploadBodyLimitExemptPath(path + "/extra", "POST")).toBe(false);
  });
  test("lets only native capture response POSTs use the broker's larger authenticated limit", () => {
    const path = "/api/desktop/v1/capture/devices/device-a/responses";
    expect(isLargeUploadBodyLimitExemptPath(path, "POST")).toBe(true);
    for (const method of ["GET", "PUT", undefined]) expect(isLargeUploadBodyLimitExemptPath(path, method)).toBe(false);
    for (const suffix of ["/extra", "-other"]) expect(isLargeUploadBodyLimitExemptPath(path + suffix, "POST")).toBe(false);
    expect(isLargeUploadBodyLimitExemptPath("/api/desktop/v1/capture/devices", "POST")).toBe(false);
  });

  test("allows the wallpaper upload endpoint through the global 10MB guard", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/images/wallpapers")).toBe(true);
  });

  test("allows chat audio uploads through the global 10MB guard", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/audio")).toBe(true);
  });

  test("allows saved theme packs with embedded assets through the global 10MB guard", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/settings/saved-themes")).toBe(true);
  });

  test("still rejects unrelated image routes", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/images/rebuild-thumbnails")).toBe(false);
  });

  test("allows Qwen custom voice uploads through the global 10MB guard", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/tts-connections/abc/qwen/custom-voices")).toBe(true);
  });

  test("allows character-card replacements through the global 10MB guard", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/characters/character-1/replace-card")).toBe(true);
  });

  test("allows only character avatar POSTs through the global 10MB guard", () => {
    const path = "/api/v1/characters/character-1/avatar";
    expect(isLargeUploadBodyLimitExemptPath(path, "POST")).toBe(true);
    for (const method of ["GET", "PUT", undefined]) expect(isLargeUploadBodyLimitExemptPath(path, method)).toBe(false);
    for (const suffix of ["/extra", "-other", "/nested"]) {
      expect(isLargeUploadBodyLimitExemptPath(path + suffix, "POST")).toBe(false);
    }
  });

  test.each([
    "/api/v1/characters/preview-card-import",
    "/api/v1/characters/character-1/preview-card-update",
    "/api/v1/characters/character-1/apply-card-update",
  ])("allows character-card uploads to %s through the global 10MB guard", (path) => {
    expect(isLargeUploadBodyLimitExemptPath(path, "POST")).toBe(true);
  });

  test("keeps unrelated and nested character routes behind the global guard", () => {
    for (const path of [
      "/api/v1/characters/character-1",
      "/api/v1/characters/import-url",
      "/api/v1/characters/preview-card-update",
      "/api/v1/characters/apply-card-update",
      "/api/v1/characters/preview-card-import/extra",
      "/api/v1/characters/character-1/preview-card-update/extra",
      "/api/v1/characters/character-1/apply-card-update-extra",
      "/api/v1/characters/character-1/nested/preview-card-update",
      "/api/v1/characters/character-1/nested/apply-card-update",
    ]) {
      expect(isLargeUploadBodyLimitExemptPath(path, "POST")).toBe(false);
    }
  });

  test("allows only raw character-job file uploads through the global 10MB guard", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/characters/import-jobs/job-1/files/12")).toBe(true);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/characters/import-jobs/job-1/start")).toBe(false);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/characters/import-jobs")).toBe(false);
  });

  test("allows SillyTavern ZIP backups through the global 10MB guard", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/st-migration/backup")).toBe(true);
  });

  test("allows only CharacterLibrary bundle uploads through the global guard", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/cl-migration/bundles", "PUT")).toBe(true);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/cl-migration/bundles", "put")).toBe(true);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/cl-migration/bundles", "POST")).toBe(false);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/cl-migration/jobs/job-1/execute", "POST")).toBe(false);
  });

  test("allows full preset writes through the global 10MB guard", () => {
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/presets", "POST")).toBe(true);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/presets/preset-1", "PUT")).toBe(true);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/presets", "GET")).toBe(false);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/presets/preset-1", "POST")).toBe(false);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/presets/stash", "POST")).toBe(false);
    expect(isLargeUploadBodyLimitExemptPath("/api/v1/presets/stash", "PUT")).toBe(true);
  });
});
