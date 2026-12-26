import fsp from "node:fs/promises";
import { createRequire } from "node:module";

function getRawFsPromises() {
  if (process.versions && process.versions.electron) {
    try {
      const req = createRequire(import.meta.url);
      return req("original-fs").promises;
    } catch {
      // fall back to standard fs/promises
    }
  }
  return fsp;
}

/**
 * Minimal read-only ASAR archive reader.
 * Parses the 16-byte Chromium Pickle header once and reads individual file slices
 * directly from resources/app.asar without extracting anything to disk.
 */
export class AsarReader {
  constructor(asarPath, handle, header, dataOffset) {
    this.asarPath = asarPath;
    this.handle = handle;
    this.header = header;
    this.dataOffset = dataOffset;
  }

  static async open(asarPath) {
    const rawFsp = getRawFsPromises();
    const handle = await rawFsp.open(asarPath, "r");
    try {
      const pickle = Buffer.alloc(16);
      const { bytesRead } = await handle.read(pickle, 0, 16, 0);
      if (bytesRead < 16) {
        throw new Error(`Invalid ASAR file (too short): ${asarPath}`);
      }

const MAX_HEADER_BYTES = 64 * 1024 * 1024; // 64 MB safety cap for ASAR header JSON

      const headerSize = pickle.readUInt32LE(4);
      const jsonByteLength = pickle.readUInt32LE(12);
      if (
        jsonByteLength === 0 ||
        jsonByteLength > MAX_HEADER_BYTES ||
        headerSize < jsonByteLength + 8
      ) {
        throw new Error(`Invalid ASAR header lengths in ${asarPath}`);
      }
      const dataOffset = headerSize + 8;

      const jsonBuf = Buffer.alloc(jsonByteLength);
      let totalRead = 0;
      while (totalRead < jsonByteLength) {
        const res = await handle.read(
          jsonBuf,
          totalRead,
          jsonByteLength - totalRead,
          16 + totalRead
        );
        if (res.bytesRead === 0) {
          throw new Error(`Unexpected EOF while reading ASAR header: ${asarPath}`);
        }
        totalRead += res.bytesRead;
      }

      const header = JSON.parse(jsonBuf.toString("utf8"));
      return new AsarReader(asarPath, handle, header, dataOffset);
    } catch (err) {
      await handle.close();
      throw err;
    }
  }

  _getEntry(relPath) {
    const normalized = String(relPath || "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");
    if (!normalized) return this.header;

    const parts = normalized.split("/").filter(Boolean);
    let current = this.header;
    for (const part of parts) {
      if (part === ".." || part === ".") return null;
      if (!current || !current.files || !Object.prototype.hasOwnProperty.call(current.files, part)) {
        return null;
      }
      current = current.files[part];
    }
    return current;
  }

  exists(relPath) {
    return this._getEntry(relPath) !== null;
  }

  isDirectory(relPath) {
    const entry = this._getEntry(relPath);
    return Boolean(entry && entry.files && entry.offset === undefined);
  }

  isFile(relPath) {
    const entry = this._getEntry(relPath);
    return Boolean(entry && entry.offset !== undefined);
  }

  listDir(relPath) {
    const entry = this._getEntry(relPath);
    if (!entry || !entry.files) return [];
    return Object.keys(entry.files);
  }

  async readFile(relPath) {
    if (!this.handle) {
      throw new Error("AsarReader is closed");
    }
    const entry = this._getEntry(relPath);
    if (!entry || entry.offset === undefined) {
      const err = new Error(`File not found in ASAR: ${relPath}`);
      err.code = "ENOENT";
      throw err;
    }
    if (entry.unpacked) {
      const err = new Error(`File is unpacked outside ASAR: ${relPath}`);
      err.code = "ERR_ASAR_UNPACKED";
      throw err;
    }

    const size = Number(entry.size);
    if (size === 0) return Buffer.alloc(0);

    const fileOffset = this.dataOffset + Number(entry.offset);
    const buf = Buffer.alloc(size);
    let totalRead = 0;
    while (totalRead < size) {
      const { bytesRead } = await this.handle.read(
        buf,
        totalRead,
        size - totalRead,
        fileOffset + totalRead
      );
      if (bytesRead === 0) {
        throw new Error(`Unexpected EOF reading ${relPath} from ASAR`);
      }
      totalRead += bytesRead;
    }
    return buf;
  }

  async readText(relPath) {
    const buf = await this.readFile(relPath);
    return buf.toString("utf8");
  }

  async close() {
    if (this.handle) {
      await this.handle.close();
      this.handle = null;
    }
  }
}
