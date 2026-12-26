import fsp from "node:fs/promises";
import path from "node:path";

export async function createSyntheticAsar(targetPath, fileMap) {
  const header = { files: {} };
  const chunks = [];
  let offset = 0;

  for (const [relPath, content] of Object.entries(fileMap)) {
    const parts = relPath.split("/").filter(Boolean);
    let node = header;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!node.files[part]) node.files[part] = { files: {} };
      node = node.files[part];
    }
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
    node.files[parts[parts.length - 1]] = {
      size: buf.length,
      offset: String(offset),
    };
    chunks.push(buf);
    offset += buf.length;
  }

  const jsonBuf = Buffer.from(JSON.stringify(header), "utf8");
  const alignedJsonLen = Math.ceil(jsonBuf.length / 4) * 4;
  const headerSize = alignedJsonLen + 8;
  const pickle = Buffer.alloc(16);
  pickle.writeUInt32LE(4, 0);
  pickle.writeUInt32LE(headerSize, 4);
  pickle.writeUInt32LE(alignedJsonLen + 4, 8);
  pickle.writeUInt32LE(jsonBuf.length, 12);

  const padding = Buffer.alloc(alignedJsonLen - jsonBuf.length);
  await fsp.mkdir(path.dirname(targetPath), { recursive: true });
  await fsp.writeFile(targetPath, Buffer.concat([pickle, jsonBuf, padding, ...chunks]));
}
