// Minimal dependency-free PDF writer (A4, Helvetica). Text wrapping, headings, bullets, tables, rules and page footers.
// Non-Latin characters are replaced (built-in fonts only), so currency is written as "Rs".
const W_ = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];

const clean = (s) => String(s == null ? '' : s)
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/•/g, '-').replace(/₹/g, 'Rs ').replace(/…/g, '...')
  .replace(/\t/g, '    ').replace(/[^\x20-\x7e\n]/g, '?');
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const tw = (s, size, bold) => { let w = 0; for (const ch of s) { const c = ch.charCodeAt(0); w += (W_[c - 32] || 556); } return (w * size * (bold ? 1.06 : 1)) / 1000; };
const f2 = (n) => (Math.round(n * 100) / 100).toString();

class Pdf {
  constructor({ footer = '', title = '' } = {}) { this.W = 595; this.H = 842; this.m = 48; this.footer = clean(footer); this.title = clean(title); this.pages = []; this.newPage(); }
  newPage() { this.ops = []; this.pages.push(this.ops); this.y = this.H - this.m; return this; }
  get width() { return this.W - 2 * this.m; }
  ensure(h) { if (this.y - h < this.m + 24) this.newPage(); }
  space(h = 8) { this.y -= h; return this; }
  wrap(text, size, bold, width) {
    const out = [];
    for (const para of clean(text).split('\n')) {
      if (!para.trim()) { out.push(''); continue; }
      let line = '';
      for (const word of para.split(/\s+/)) {
        const t = line ? `${line} ${word}` : word;
        if (tw(t, size, bold) <= width || !line) line = t; else { out.push(line); line = word; }
      }
      out.push(line);
    }
    return out;
  }
  line(str, x, y, size, bold, color) { this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${f2(size)} Tf ${color.map(f2).join(' ')} rg ${f2(x)} ${f2(y)} Td (${esc(str)}) Tj ET`); }
  text(str, { size = 11, bold = false, color = [0.13, 0.15, 0.2], x = this.m, width = this.width, lead = 1.38, align = 'left' } = {}) {
    for (const ln of this.wrap(str, size, bold, width)) {
      this.ensure(size * lead);
      this.y -= size * lead;
      const w = tw(ln, size, bold);
      const px = align === 'center' ? x + (width - w) / 2 : align === 'right' ? x + width - w : x;
      if (ln) this.line(ln, px, this.y, size, bold, color);
    }
    return this;
  }
  h1(s, o = {}) { this.space(4); return this.text(s, { size: 24, bold: true, color: [0.07, 0.07, 0.12], ...o }).space(4); }
  h2(s) { this.space(10); return this.text(s, { size: 14, bold: true, color: [0.2, 0.22, 0.65] }).space(2); }
  p(s, o = {}) { return this.text(s, { size: 11, ...o }).space(4); }
  small(s) { return this.text(s, { size: 9, color: [0.4, 0.42, 0.5] }); }
  rule() { this.ensure(10); this.ops.push(`0.85 0.86 0.9 RG 0.7 w ${f2(this.m)} ${f2(this.y - 4)} m ${f2(this.W - this.m)} ${f2(this.y - 4)} l S`); this.y -= 10; return this; }
  rect(x, y, w, h, color) { this.ops.push(`${color.map(f2).join(' ')} rg ${f2(x)} ${f2(y)} ${f2(w)} ${f2(h)} re f`); }
  band(color = [0.36, 0.36, 0.94], h = 120) { this.rect(0, this.H - h, this.W, h, color); this.y = this.H - h - 20; return this; }
  bullets(items, size = 11) {
    for (const it of items) {
      const lines = this.wrap(it, size, false, this.width - 16);
      lines.forEach((ln, i) => { this.ensure(size * 1.4); this.y -= size * 1.4; if (i === 0) this.rect(this.m + 2, this.y + size * 0.3, 3.2, 3.2, [0.36, 0.36, 0.94]); this.line(ln, this.m + 14, this.y, size, false, [0.13, 0.15, 0.2]); });
    }
    return this.space(4);
  }
  // rows: array of string arrays; first row is the header. widths: fractions summing to 1.
  table(rows, widths) {
    const size = 10; const pad = 5; const ws = widths.map((f) => f * this.width);
    rows.forEach((row, ri) => {
      const cells = row.map((c, ci) => this.wrap(c, size, ri === 0, ws[ci] - 2 * pad));
      const h = Math.max(...cells.map((c) => c.length)) * size * 1.35 + 2 * pad;
      this.ensure(h);
      const top = this.y; const bottom = top - h;
      if (ri === 0) this.rect(this.m, bottom, this.width, h, [0.93, 0.94, 0.99]);
      this.ops.push(`0.85 0.86 0.9 RG 0.6 w ${f2(this.m)} ${f2(bottom)} m ${f2(this.m + this.width)} ${f2(bottom)} l S`);
      let x = this.m;
      cells.forEach((lines, ci) => { lines.forEach((ln, li) => { if (ln) this.line(ln, x + pad, top - pad - size * 1.1 - li * size * 1.35, size, ri === 0, [0.13, 0.15, 0.2]); }); x += ws[ci]; });
      this.y = bottom;
    });
    return this.space(8);
  }
  build() {
    const n = this.pages.length;
    const objs = []; // 1-indexed ids; strings
    const pageIds = []; const contentIds = [];
    objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    let id = 5;
    this.pages.forEach((ops, i) => {
      const foot = [`${this.footer}`.trim(), `Page ${i + 1} of ${n}`].filter(Boolean).join('   |   ');
      const stream = [...ops, `BT /F1 8 Tf 0.5 0.52 0.58 rg ${f2(this.m)} 28 Td (${esc(foot)}) Tj ET`].join('\n');
      const cid = id++; const pid = id++;
      objs[cid] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
      objs[pid] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cid} 0 R >>`;
      pageIds.push(pid); contentIds.push(cid);
    });
    objs[2] = `<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${n} >>`;
    const info = id++; objs[info] = `<< /Title (${esc(this.title)}) /Producer (Reachwise) >>`;
    let out = '%PDF-1.4\n'; const offsets = [];
    for (let i = 1; i < objs.length; i++) { offsets[i] = Buffer.byteLength(out, 'latin1'); out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Buffer.from(out, 'latin1');
  }
}
module.exports = { Pdf, clean, tw };
