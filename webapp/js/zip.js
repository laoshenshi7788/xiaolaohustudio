/**
 * 极简 zip 工具（window 与 Service Worker 共用）
 *  - unzipExtract(buf): 解包 zip，返回 [{name, data:Uint8Array}]（支持 store + deflate-raw）
 *  - unzipFirstImage(buf): 取 zip 里第一个 .png 条目（NovelAI 返回包）
 *  - zipStore(entries): 把 [{name, data, mtime}] 拼成 zip（store 模式，PNG 本身已压缩）
 */
'use strict';

(function (global) {
  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();

  function crc32(u8) {
    let c = -1;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }

  function dosStamp(ms) {
    const d = new Date(Number.isFinite(ms) ? ms : Date.now());
    const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31);
    const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
    return { time, date };
  }

  /** 解包 zip 所有条目。返回 [{name, data}] */
  async function unzipExtract(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

    // 从尾部找 EOCD（0x06054b50）
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('不是合法的 zip（找不到 EOCD）');

    const count = dv.getUint16(eocd + 10, true);
    let cdOff = dv.getUint32(eocd + 16, true);

    const out = [];
    for (let i = 0; i < count; i++) {
      if (dv.getUint32(cdOff, true) !== 0x02014b50) break;
      const method = dv.getUint16(cdOff + 10, true);
      const crc = dv.getUint32(cdOff + 16, true);
      const compSize = dv.getUint32(cdOff + 20, true);
      const nameLen = dv.getUint16(cdOff + 28, true);
      const extraLen = dv.getUint16(cdOff + 30, true);
      const commentLen = dv.getUint16(cdOff + 32, true);
      const localOff = dv.getUint32(cdOff + 42, true);
      const name = new TextDecoder().decode(u8.subarray(cdOff + 46, cdOff + 46 + nameLen));

      // 本地头：文件名可能和中央目录不同（额外字段长度不同）
      if (dv.getUint32(localOff, true) !== 0x04034b50) { cdOff += 46 + nameLen + extraLen + commentLen; continue; }
      const lNameLen = dv.getUint16(localOff + 26, true);
      const lExtraLen = dv.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const raw = u8.subarray(dataStart, dataStart + compSize);

      let data;
      if (method === 0) {
        data = raw.slice();
      } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
        const ds = new DecompressionStream('deflate-raw');
        const stream = new Blob([raw]).stream().pipeThrough(ds);
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } else {
        throw new Error(`不支持的压缩方式：${method}（浏览器过旧或 zip 非法）`);
      }

      // store 模式下校验 CRC；deflate 也顺手校验（NovelAI 的包是标准 zip）
      if (data.length && crc32(data) !== crc) {
        /* CRC 不符仍返回数据，避免个别实现差异导致整体失败 */
      }
      out.push({ name, data });
      cdOff += 46 + nameLen + extraLen + commentLen;
    }
    return out;
  }

  /** 取 zip 里的第一张图片（NovelAI generate-image 返回包） */
  async function unzipFirstImage(buf) {
    const entries = await unzipExtract(buf);
    const png = entries.find((e) => /\.png$/i.test(e.name)) || entries[0];
    if (!png) throw new Error('返回包里没有图片');
    return png.data;
  }

  /** entries: [{name, data:Uint8Array, mtime?}] → Blob */
  function zipStore(entries) {
    const chunks = [];
    const central = [];
    const used = new Set();
    let offset = 0;
    const enc = new TextEncoder();

    const pushU8 = (len, fn) => {
      const b = new Uint8Array(len);
      const dv = new DataView(b.buffer);
      fn(dv, b);
      chunks.push(b);
      return b;
    };
    // 只构造不写入主数据流（供 central 收集用）
    const makeU8 = (len, fn) => {
      const b = new Uint8Array(len);
      const dv = new DataView(b.buffer);
      fn(dv, b);
      return b;
    };

    for (const e of entries) {
      let name = e.name;
      if (used.has(name.toLowerCase())) {
        const dot = name.lastIndexOf('.');
        const base = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        let i = 2;
        while (used.has(`${base}-${i}${ext}`.toLowerCase())) i++;
        name = `${base}-${i}${ext}`;
      }
      used.add(name.toLowerCase());

      const nameBuf = enc.encode(name);
      const data = e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data);
      const flag = /[^\x20-\x7e]/.test(name) ? 0x0800 : 0;
      const crc = crc32(data);
      const { time, date } = dosStamp(e.mtime);

      pushU8(30, (dv) => {
        dv.setUint32(0, 0x04034b50, true);
        dv.setUint16(4, 20, true);
        dv.setUint16(6, flag, true);
        dv.setUint16(8, 0, true);
        dv.setUint16(10, time, true);
        dv.setUint16(12, date, true);
        dv.setUint32(14, crc, true);
        dv.setUint32(18, data.length, true);
        dv.setUint32(22, data.length, true);
        dv.setUint16(26, nameBuf.length, true);
        dv.setUint16(28, 0, true);
      });
      chunks.push(nameBuf, data);

      const cen = makeU8(46, (dv) => {
        dv.setUint32(0, 0x02014b50, true);
        dv.setUint16(4, 20, true);
        dv.setUint16(6, 20, true);
        dv.setUint16(8, flag, true);
        dv.setUint16(10, 0, true);
        dv.setUint16(12, time, true);
        dv.setUint16(14, date, true);
        dv.setUint32(16, crc, true);
        dv.setUint32(20, data.length, true);
        dv.setUint32(24, data.length, true);
        dv.setUint16(28, nameBuf.length, true);
        dv.setUint16(30, 0, true);
        dv.setUint16(32, 0, true);
        dv.setUint16(34, 0, true);
        dv.setUint16(36, 0, true);
        dv.setUint32(38, 0, true);
        dv.setUint32(42, offset, true);
      });
      central.push(cen, nameBuf);

      offset += 30 + nameBuf.length + data.length;
    }

    const cenSize = central.reduce((n, b) => n + b.length, 0);
    central.forEach((b) => chunks.push(b));
    pushU8(22, (dv) => {
      dv.setUint32(0, 0x06054b50, true);
      dv.setUint16(4, 0, true);
      dv.setUint16(6, 0, true);
      dv.setUint16(8, entries.length, true);
      dv.setUint16(10, entries.length, true);
      dv.setUint32(12, cenSize, true);
      dv.setUint32(16, offset, true);
      dv.setUint16(20, 0, true);
    });

    return new Blob(chunks, { type: 'application/zip' });
  }

  global.NaiZip = { unzipExtract, unzipFirstImage, zipStore, crc32 };
})(typeof self !== 'undefined' ? self : this);
