// Ninja slim speech files (13 Dec, option 1).
// The pack holds the listener's speech files with its big number tables sent at lower precision
// (8-bit per row for the sound model, 16-bit for the voice-adjustment tables; everything else exact).
// This rebuilds the normal files in memory and hands them to the listener as one archive.
// Nothing is written to the phone's storage: the pack and the archive exist only while loading.
(function () {
  const F16 = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const s = h >> 15, e = (h >> 10) & 31, f = h & 1023;
    const v = e === 0 ? f * Math.pow(2, -24) : e === 31 ? (f ? NaN : Infinity) : (1 + f / 1024) * Math.pow(2, e - 15);
    F16[h] = s ? -v : v;
  }

  function readHeader(buf) {
    const b = new Uint8Array(buf);
    if (String.fromCharCode.apply(null, b.subarray(0, 8)) !== 'MMVSLIM1') throw new Error('not a Ninja slim pack');
    const len = new DataView(buf).getUint32(8, true);
    const header = JSON.parse(new TextDecoder().decode(b.subarray(12, 12 + len)));
    let base = 12 + len; while (base % 4) base++;
    return {header, base};
  }

  // One file's bytes, rebuilt from its segments.
  function rebuildFile(buf, base, e) {
    const src = new Uint8Array(buf), out = new Uint8Array(e.size);
    let pos = 0;
    for (const s of e.segs) {
      if (s[0] === 'raw') {
        out.set(src.subarray(base + s[1], base + s[1] + s[2]), pos); pos += s[2];
      } else if (s[0] === 'q8') {
        const [, off, soff, rows, cols, fb] = s;
        const q = new Int8Array(buf, base + off, rows * cols), sc = new Float32Array(buf, base + soff, rows);
        const t = fb === 4 ? new Float32Array(rows * cols) : new Float64Array(rows * cols);
        for (let r = 0, i = 0; r < rows; r++) { const k = sc[r]; for (let c = 0; c < cols; c++, i++) t[i] = q[i] * k; }
        out.set(new Uint8Array(t.buffer), pos); pos += t.byteLength;
      } else if (s[0] === 'h16') {
        const [, off, count, fb] = s;
        const h = new Uint16Array(buf, base + off, count);
        const t = fb === 4 ? new Float32Array(count) : new Float64Array(count);
        for (let i = 0; i < count; i++) t[i] = F16[h[i]];
        out.set(new Uint8Array(t.buffer), pos); pos += t.byteLength;
      } else throw new Error('unknown part in the slim pack');
    }
    if (pos !== e.size) throw new Error('slim pack file size mismatch: ' + e.path);
    return out;
  }

  // A plain tar archive (folders included), as the listener expects.
  function tarHeader(name, size, isDir) {
    const h = new Uint8Array(512), enc = new TextEncoder();
    const put = (str, at, len) => h.set(enc.encode(str).subarray(0, len), at);
    const oct = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
    put(name, 0, 100); put(isDir ? '0000755\0' : '0000644\0', 100, 8); put('0000000\0', 108, 8); put('0000000\0', 116, 8);
    put(oct(size, 12), 124, 12); put(oct(0, 12), 136, 12); put('        ', 148, 8); put(isDir ? '5' : '0', 156, 1);
    put('ustar\0', 257, 6); put('00', 263, 2);
    let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    return h;
  }

  function toTar(buf, onFile) {
    const {header, base} = readHeader(buf);
    let total = 1024;
    for (const e of header.entries) total += 512 + (e.dir ? 0 : Math.ceil(e.size / 512) * 512);
    const tar = new Uint8Array(total);
    let pos = 0;
    for (const e of header.entries) {
      if (e.dir) { tar.set(tarHeader(e.path, 0, true), pos); pos += 512; continue; }
      const data = rebuildFile(buf, base, e);
      if (onFile) onFile(e, data);
      tar.set(tarHeader(e.path, e.size, false), pos); pos += 512;
      tar.set(data, pos); pos += Math.ceil(e.size / 512) * 512;
    }
    return tar;
  }

  // Downloads the pack (fresh, not cached), unzips it and rebuilds the archive. Returns {tar, downloadMs, rebuildMs, bytes}.
  async function fetchSlim(url, onFile) {
    const t0 = performance.now();
    const resp = await fetch(url, {cache: 'no-store'});
    if (!resp.ok) throw new Error('the speech files did not download (' + resp.status + ')');
    const buf = await new Response(resp.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const t1 = performance.now();
    const tar = toTar(buf, onFile);
    return {tar, downloadMs: Math.round(t1 - t0), rebuildMs: Math.round(performance.now() - t1), bytes: buf.byteLength};
  }

  window.NinjaSlim = {fetchSlim, toTar};
})();
