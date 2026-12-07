// Minimal ZIP support with no dependencies.
//   ZipWriter  streams "stored" entries (no compression: videos and images are already compressed)
//              straight to an HTTP response, with CRC-32 computed while streaming. Up to 4 GB.
//   readZipEntry  reads one entry from a small zip held in memory (used for .docx text).
import { createReadStream, statSync } from 'node:fs';
import { crc32, inflateRawSync } from 'node:zlib';

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export class ZipWriter {
  constructor(out) { this.out = out; this.offset = 0; this.entries = []; }

  async #write(buf) {
    this.offset += buf.length;
    if (!this.out.write(buf)) await new Promise(r => this.out.once('drain', r));
  }

  async #entry(name, source, mtime = new Date()) {
    const nameBuf = Buffer.from(name.replace(/^\/+/, ''), 'utf8');
    const { time, date } = dosTime(mtime);
    const start = this.offset;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0808, 6);   // bit 3: sizes follow; bit 11: UTF-8 name
    h.writeUInt16LE(0, 8); h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12);
    h.writeUInt16LE(nameBuf.length, 26);
    await this.#write(h); await this.#write(nameBuf);
    let crc = 0, size = 0;
    for await (const chunk of source) { crc = crc32(chunk, crc); size += chunk.length; await this.#write(chunk); }
    if (this.offset > 0xffffffff) throw new Error('zip larger than 4 GB');
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc >>> 0, 4); dd.writeUInt32LE(size, 8); dd.writeUInt32LE(size, 12);
    await this.#write(dd);
    this.entries.push({ nameBuf, crc: crc >>> 0, size, start, time, date });
  }

  addBuffer(name, data, mtime) { return this.#entry(name, [Buffer.isBuffer(data) ? data : Buffer.from(String(data))], mtime); }
  addFile(name, path) { return this.#entry(name, createReadStream(path, { highWaterMark: 1 << 20 }), statSync(path).mtime); }

  async finish() {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0808, 8);
      c.writeUInt16LE(0, 10); c.writeUInt16LE(e.time, 12); c.writeUInt16LE(e.date, 14);
      c.writeUInt32LE(e.crc, 16); c.writeUInt32LE(e.size, 20); c.writeUInt32LE(e.size, 24);
      c.writeUInt16LE(e.nameBuf.length, 28); c.writeUInt32LE(e.start, 42);
      await this.#write(c); await this.#write(e.nameBuf);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8); end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(this.offset - cdStart, 12); end.writeUInt32LE(cdStart, 16);
    await this.#write(end);
    this.out.end();
  }
}

/** Contents of one named entry of a zip file in memory, or null. Handles stored and deflated entries. */
export function readZipEntry(buf, wanted) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('damaged zip directory');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    if (name === wanted) {
      const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(dataStart, dataStart + csize);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data, { maxOutputLength: 64 << 20 });
      throw new Error(`unsupported zip compression ${method}`);
    }
    p += 46 + nlen + xlen + clen;
  }
  return null;
}
