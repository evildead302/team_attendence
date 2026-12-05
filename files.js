// files.js - Excel (.xlsx) read/write and PDF writing, no outside libraries
const enc = new TextEncoder();
const dec = new TextDecoder();

const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(b) {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function join(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function bytes(fields) {
  const out = new Uint8Array(fields.reduce((n, f) => n + f[0], 0));
  const v = new DataView(out.buffer);
  let o = 0;
  for (const [size, val] of fields) {
    if (size === 2) v.setUint16(o, val, true); else v.setUint32(o, val, true);
    o += size;
  }
  return out;
}
function zip(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), crc = crc32(d);
    const head = bytes([[4, 0x04034b50], [2, 20], [2, 0x800], [2, 0], [2, 0], [2, 33], [4, crc], [4, d.length], [4, d.length], [2, n.length], [2, 0]]);
    local.push(head, n, d);
    central.push(bytes([[4, 0x02014b50], [2, 20], [2, 20], [2, 0x800], [2, 0], [2, 0], [2, 33], [4, crc], [4, d.length], [4, d.length], [2, n.length], [2, 0], [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), n);
    offset += head.length + n.length + d.length;
  }
  const dir = join(central);
  return join([...local, dir, bytes([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, dir.length], [4, offset], [2, 0]])]);
}

const xml = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function colName(i) {
  let s = '';
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

// sheets: [{ name, rows: [[cell]], widths: [n], bold: [rowNumbers] }]
export function makeXlsx(sheets) {
  const NS = 'http://schemas.openxmlformats.org';
  const sheetXml = s => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}/spreadsheetml/2006/main">`
    + (s.widths ? `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '')
    + '<sheetData>' + s.rows.map((row, r) => `<row r="${r + 1}">` + row.map((v, c) => {
      const ref = `${colName(c)}${r + 1}`, st = s.bold?.includes(r) ? ' s="1"' : '';
      if (typeof v === 'number') return `<c r="${ref}"${st}><v>${v}</v></c>`;
      return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xml(v ?? '')}</t></is></c>`;
    }).join('') + '</row>').join('') + '</sheetData></worksheet>';
  const head = '<?xml version="1.0" encoding="UTF-8"?>';
  return zip([
    ['[Content_Types].xml', `${head}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${head}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${head}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="${NS}/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `${head}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/></cellXfs></styleSheet>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)])
  ]);
}

async function unzip(buf) {
  const v = new DataView(buf), all = new Uint8Array(buf);
  let end = all.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This is not an .xlsx file');
  let p = v.getUint32(end + 16, true);
  const files = {};
  for (let i = 0, n = v.getUint16(end + 10, true); i < n; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), comment = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(all.subarray(p + 46, p + 46 + nameLen));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = all.subarray(start, start + size);
    files[name] = async () => method === 0 ? dec.decode(data)
      : new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    p += 46 + nameLen + extra + comment;
  }
  return files;
}

// Read the first sheet of an .xlsx file as rows of text
export async function readXlsx(buf) {
  const files = await unzip(buf);
  const doc = async n => new DOMParser().parseFromString(await files[n](), 'application/xml');
  const tags = (el, n) => [...el.getElementsByTagNameNS('*', n)];
  const text = el => tags(el, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('');
  const shared = files['xl/sharedStrings.xml'] ? tags(await doc('xl/sharedStrings.xml'), 'si').map(text) : [];

  let path = 'xl/worksheets/sheet1.xml';
  const first = tags(await doc('xl/workbook.xml'), 'sheet')[0];
  const rid = first?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
  const rel = tags(await doc('xl/_rels/workbook.xml.rels'), 'Relationship').find(r => r.getAttribute('Id') === rid);
  if (rel) {
    const t = rel.getAttribute('Target');
    path = t.startsWith('/') ? t.slice(1) : `xl/${t}`;
  }
  return tags(await doc(path), 'row').map(row => {
    const cells = [];
    tags(row, 'c').forEach((c, i) => {
      const letters = (c.getAttribute('r') || '').replace(/\d+/g, '');
      const col = letters ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : i;
      const type = c.getAttribute('t');
      const v = tags(c, 'v')[0]?.textContent ?? '';
      cells[col] = type === 's' ? shared[Number(v)] : type === 'inlineStr' ? text(c) : v;
    });
    return Array.from(cells, x => x ?? '');
  });
}

// ---- PDF (A4 tables, Helvetica) ----
// letter widths of Helvetica for characters 32-126, in thousandths of the font size
const WIDTHS = ('278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 '
  + '1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 '
  + '333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584').split(' ').map(Number);
const measure = (s, bold) => [...s].reduce((n, c) => n + (WIDTHS[c.charCodeAt(0) - 32] || 600), 0) / 1000 * (bold ? 1.07 : 1);

// tables: [{ title, head: [..], widths: [relative], rows: [[..]] }]
// Few columns: portrait page. Many columns (monthly sheet): landscape. The font is as large as fits.
export function makePdf(title, notes, tables) {
  const wide = tables.some(t => t.head.length > 10);
  const W = wide ? 842 : 595, H = wide ? 595 : 842, M = wide ? 18 : 24;
  const MAX = 12, MIN = 6, pad = wide ? 3 : 5;
  const clean = s => String(s ?? '').replace(/→/g, '->').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
  const esc = s => s.replace(/[\\()]/g, '\\$&');

  // widest text of each column (the last row is the total, printed normal)
  // the day columns of a monthly sheet are all equal; a rare long value like P+10.5 is shrunk to fit
  const isDay = (t, h) => t.head.length > 10 && /^\d+$/.test(h);
  const need = tables.map(t => t.head.map((h, i) => isDay(t, h) ? measure('P+2')
    : Math.max(measure(clean(h), true), ...t.rows.map(r => measure(clean(r[i]), false)), 0.6)));
  const fit = need.map(n => (W - 2 * M - n.length * pad) / n.reduce((a, b) => a + b, 0));
  const size = Math.max(MIN, Math.min(MAX, ...fit));
  const rowH = size * 1.9, noteSize = Math.min(11, size);

  const pages = [];
  let ops, y;
  const text = (x, yy, s, fs, bold) => ops.push(`BT /F${bold ? 2 : 1} ${fs.toFixed(2)} Tf ${x.toFixed(1)} ${yy.toFixed(1)} Td (${esc(s)}) Tj ET`);
  const paragraph = s => {
    let row = '';
    for (const word of clean(s).split(' ')) {
      const next = row ? `${row} ${word}` : word;
      if (row && measure(next) * noteSize > W - 2 * M) { text(M, y, row, noteSize); y -= noteSize * 1.4; row = word; }
      else row = next;
    }
    text(M, y, row, noteSize);
    y -= noteSize * 1.4;
  };
  const page = () => {
    ops = []; pages.push(ops);
    y = H - M - 16;
    text(M, y, clean(title), 16, true);
    y -= 19;
    for (const n of notes) paragraph(n);
    y -= 6;
  };
  page();
  tables.forEach((t, k) => {
    // columns follow their content, then stretch to the full page width
    const natural = need[k].map(n => n * size + pad);
    const scale = (W - 2 * M) / natural.reduce((a, b) => a + b, 0);
    const widths = natural.map(w => w * scale);
    const line = (cells, bold) => {
      let x = M;
      cells.forEach((c, i) => {
        let s = clean(c), fs = size;
        const room = widths[i] - pad * 0.8;
        if (measure(s, bold) * fs > room) {
          // short values are shrunk, long text is cut
          if (s.length <= 7) fs = Math.max(3.5, room / measure(s, bold));
          else {
            while (s.length > 1 && measure(`${s}.`, bold) * fs > room) s = s.slice(0, -1);
            s += '.';
          }
        }
        ops.push(`0.6 G 0.4 w ${x.toFixed(1)} ${(y - rowH).toFixed(1)} ${widths[i].toFixed(1)} ${rowH.toFixed(1)} re S 0 G`);
        text(x + pad * 0.4, y - rowH + (rowH - fs * 0.72) / 2, s, fs, bold);
        x += widths[i];
      });
      y -= rowH;
    };
    const heading = () => {
      if (t.title) { text(M, y - size - 2, clean(t.title), size + 2, true); y -= size + 10; }
      line(t.head, true);
    };
    if (y < M + 4 * rowH + 20) page();
    heading();
    for (const row of t.rows) {
      if (y - rowH < M + 8) { page(); heading(); }
      line(row, false);
    }
    y -= 14;
  });
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'];
  const kids = [];
  pages.forEach((p, i) => {
    const body = [...p, `BT /F1 7 Tf ${W - M - 50} 12 Td (Page ${i + 1} of ${pages.length}) Tj ET`].join('\n');
    const id = objs.length + 1;
    kids.push(`${id} 0 R`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${id + 1} 0 R >>`);
    objs.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  });
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offs = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Uint8Array.from(out, c => c.charCodeAt(0));
}

export function download(data, filename, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
