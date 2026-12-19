import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { env } from "../env";

export function resolveSpindleStoragePath(basePath: string, path = "."): string {
  const root = resolve(env.dataDir);
  const base = resolve(basePath);
  const target = resolve(base, path);
  const insideBase = relative(base, target);
  const insideData = relative(root, target);
  if ([insideBase, insideData].some(part => isAbsolute(part) || part === ".." || part.startsWith(`..${sep}`))) {
    throw new Error("Path traversal detected");
  }

  const components = insideData.split(sep).filter(Boolean);
  if (process.platform === "win32" && components.some(part =>
    /[. ]$|:|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error("Invalid Windows storage path");
  }
  let current = root;
  for (const [index, component] of components.entries()) {
    current = join(current, component);
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (!info) break;
    if (info.isSymbolicLink() || (info.isFile() && info.nlink > 1) || (!info.isFile() && !info.isDirectory())) {
      throw new Error("Spindle storage requires ordinary files and directories without links");
    }
    if (index < components.length - 1 && !info.isDirectory()) throw new Error("Storage path parent is not a directory");
  }
  return target;
}

function openStorageFile(path: string, flags: number): number {
  const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
  const fd = openSync(resolveSpindleStoragePath(env.dataDir, path), flags | noFollow | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink > 1) throw new Error("Spindle storage requires an ordinary file without links");
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function readStorageFile(path: string): Buffer {
  const fd = openStorageFile(path, constants.O_RDONLY);
  try { return readFileSync(fd); } finally { closeSync(fd); }
}

export function writeStorageFile(path: string, data: string | Uint8Array): void {
  const fd = openStorageFile(path, constants.O_WRONLY | constants.O_CREAT);
  try {
    ftruncateSync(fd, 0);
    writeFileSync(fd, data);
  } finally {
    closeSync(fd);
  }
}
