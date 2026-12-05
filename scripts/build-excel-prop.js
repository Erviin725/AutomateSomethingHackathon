// Generates demo/manual-calendar-before.xlsx: the "before" picture for demo step 1.
// It imitates the hand-kept Excel room plan receptionists use today: coloured cells, typed guest
// names, weekly sections, and the problems that come with it (a double-booked balcony room, an
// unconfirmed hold, a cancelled booking still blocking a room, inconsistent colours and spellings).
// It is a static prop, connected to nothing. All names are fictional.
//
//   npm run build:excel-prop                     uses DEMO_CHECK_IN / DEMO_CHECK_OUT, or today+14 → today+16
//   $env:DEMO_CHECK_IN="2026-12-18"; $env:DEMO_CHECK_OUT="2026-12-20"; npm run build:excel-prop
//
// No dependencies: the .xlsx (a zip of XML files) is written by hand.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { addDays, diffDays, isValidISO, mondayOf, todayISO } from '../server/dates.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'demo', 'manual-calendar-before.xlsx');

// ---------------------------------------------------------------- dates
const envIn = (process.env.DEMO_CHECK_IN || '').trim();
const envOut = (process.env.DEMO_CHECK_OUT || '').trim();
const A = isValidISO(envIn) ? envIn : addDays(todayISO(), 14);
const B = isValidISO(envOut) && envOut > A ? envOut : addDays(A, 2);
const W = mondayOf(A); // the sheet shows the demo week and the week after
const DAYS = 14;
const a = diffDays(W, A); // column index (0-13) of the demo check-in night
const b = diffDays(W, B); // index of the demo check-out day

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayOf = (iso) => Number(iso.slice(8, 10));
const monthOf = (iso) => Number(iso.slice(5, 7)) - 1;
const weekday = (iso) => WEEKDAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()];
function isoWeek(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d - yearStart) / 86_400_000 + 1) / 7);
}

// ---------------------------------------------------------------- styles
const COLORS = {
  yellow: 'FFFFF2A8', green: 'FFC9EFC2', blue: 'FFBFDDF7', orange: 'FFFFD3A3', pink: 'FFF9C6DA', grey: 'FFE7E6E6',
  header: 'FF1F3864', weekend: 'FFF2F2F2', red: 'FFC00000', ink: 'FF262626', soft: 'FF7F7F7F', white: 'FFFFFFFF',
};
const fonts = [];
const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
const xfs = [];
const cache = new Map();
function pushUnique(list, xml) {
  const i = list.indexOf(xml);
  if (i >= 0) return i;
  list.push(xml);
  return list.length - 1;
}
function style({ bold = false, italic = false, strike = false, size = 10, color = COLORS.ink, fill = null, border = true, h = 'center', wrap = true } = {}) {
  const key = JSON.stringify(arguments[0] || {});
  if (cache.has(key)) return cache.get(key);
  const fontId = pushUnique(fonts, `<font>${bold ? '<b/>' : ''}${italic ? '<i/>' : ''}${strike ? '<strike/>' : ''}<sz val="${size}"/><color rgb="${color}"/><name val="Calibri"/><family val="2"/></font>`);
  const fillId = fill ? pushUnique(fills, `<fill><patternFill patternType="solid"><fgColor rgb="${fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
  const side = (s) => `<${s} style="thin"><color rgb="FFBFBFBF"/></${s}>`;
  const borderId = border ? pushUnique(borders, `<border>${side('left')}${side('right')}${side('top')}${side('bottom')}<diagonal/></border>`) : 0;
  xfs.push(`<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${h}" vertical="center"${wrap ? ' wrapText="1"' : ''}/></xf>`);
  const id = xfs.length - 1;
  cache.set(key, id);
  return id;
}
style({ border: false }); // xf 0: default

// ---------------------------------------------------------------- grid model
const COL_ROOM = 1;
const COL_TYPE = 2;
const firstDayCol = (week) => 3 + week * 8; // week 0: C..I, gap J, week 1: K..Q
const COL_GAP = 10;
const COL_NOTES = 18;
const dayCol = (i) => firstDayCol(Math.floor(i / 7)) + (i % 7);
const colName = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

const cells = new Map(); // "r,c" -> { v, s }
const merges = [];
const set = (r, c, v, s) => cells.set(`${r},${c}`, { v, s });

const ROOMS = [
  ['101', 'DBL BALC'], ['102', 'DBL BALC'], ['103', 'DBL BALC'], ['104', 'DBL'], ['105', 'DBL'], ['106', 'DBL'],
  ['201', 'DBL BUS'], ['202', 'DBL BUS'], ['203', 'DBL BUS'], ['204', 'SGL'], ['205', 'SGL'], ['206', 'SGL'],
];
const FIRST_ROOM_ROW = 5;
const rowOf = (room) => FIRST_ROOM_ROW + ROOMS.findIndex(([n]) => n === room);

// Title rows
const lastCol = COL_NOTES;
set(1, 1, 'HOTEL PREMIUM – ROOM PLAN', style({ bold: true, size: 16, color: COLORS.header, border: false, h: 'left', wrap: false }));
merges.push(`A1:${colName(lastCol)}1`);
set(2, 1, `${MONTHS_LONG[monthOf(A)]} ${A.slice(0, 4)} · reception copy · last edit: Maja 18:40 · DON'T SORT THE ROWS!!  (other copy on the desk PC?)`,
  style({ italic: true, size: 10, color: COLORS.soft, border: false, h: 'left', wrap: false }));
merges.push(`A2:${colName(lastCol)}2`);

// Week headers and day headers
const headStyle = style({ bold: true, color: COLORS.white, fill: COLORS.header });
for (let w = 0; w < 2; w++) {
  const from = addDays(W, w * 7);
  const to = addDays(from, 6);
  const c0 = firstDayCol(w);
  set(3, c0, `WEEK ${isoWeek(from)}   (${dayOf(from)} ${MONTHS[monthOf(from)]} – ${dayOf(to)} ${MONTHS[monthOf(to)]})`, headStyle);
  for (let i = 1; i < 7; i++) set(3, c0 + i, '', headStyle);
  merges.push(`${colName(c0)}3:${colName(c0 + 6)}3`);
}
set(4, COL_ROOM, 'Room', style({ bold: true, fill: COLORS.grey }));
set(4, COL_TYPE, 'Type', style({ bold: true, fill: COLORS.grey }));
set(4, COL_NOTES, 'Notes', style({ bold: true, fill: COLORS.grey, h: 'left' }));
for (let i = 0; i < DAYS; i++) {
  const iso = addDays(W, i);
  const wkend = ['Sat', 'Sun'].includes(weekday(iso));
  set(4, dayCol(i), `${weekday(iso)} ${dayOf(iso)}`, style({ bold: true, fill: wkend ? 'FFD9D9D9' : COLORS.grey }));
}

// Empty room grid
const emptyCell = style({});
const emptyWeekend = style({ fill: COLORS.weekend });
for (const [n, type] of ROOMS) {
  const r = rowOf(n);
  set(r, COL_ROOM, n, style({ bold: true }));
  set(r, COL_TYPE, type, style({ size: 9, color: COLORS.soft }));
  set(r, COL_NOTES, '', style({ h: 'left', size: 9, italic: true, color: 'FF595959' }));
  for (let i = 0; i < DAYS; i++) {
    const wkend = ['Sat', 'Sun'].includes(weekday(addDays(W, i)));
    set(r, dayCol(i), '', wkend ? emptyWeekend : emptyCell);
  }
}

// Bookings: typed by hand, coloured by whoever typed them.
function stay(room, from, to, text, opts = {}) {
  const r = rowOf(room);
  const s = Math.max(0, from);
  const e = Math.min(DAYS, to);
  if (e <= s) return;
  const st = style({ fill: COLORS[opts.fill || 'yellow'], bold: opts.bold, italic: opts.italic, strike: opts.strike, color: opts.color || COLORS.ink, size: opts.size || 10 });
  // Some receptionists merge the nights, others type the name into every cell.
  for (let week = Math.floor(s / 7); week <= Math.floor((e - 1) / 7); week++) {
    const ws = Math.max(s, week * 7);
    const we = Math.min(e, week * 7 + 7);
    for (let i = ws; i < we; i++) set(r, dayCol(i), opts.repeat || i === ws ? text : '', st);
    if (!opts.repeat && we - ws > 1) merges.push(`${colName(dayCol(ws))}${r}:${colName(dayCol(we - 1))}${r}`);
  }
}
const note = (room, text) => { const r = rowOf(room); cells.get(`${r},${COL_NOTES}`).v = text; };

stay('101', a - 2, b, 'M. Nikolovski');
stay('101', b, b + 1, 'Nikolovski (ext?)', { fill: 'green', italic: true });
note('101', 'extension 1 night? confirm with guest');
stay('102', a, b + 2, 'Elena Stojanova', { fill: 'green' });
stay('103', a - 3, a, 'Lukas Becker', { fill: 'blue' });
stay('103', a, b, 'Becker?? / ANA (phone)', { fill: 'pink', bold: true, color: COLORS.red, repeat: true });
stay('103', b, b + 2, 'Sara Jovanovska');
note('103', `DOUBLE BOOKED?? Ana called 15:20 for the balcony – does Lukas leave ${weekday(A)} ${dayOf(A)}? ask Maja`);
stay('104', a - 1, b + 1, 'Ivan Petrov', { fill: 'orange' });
stay('105', a - 6, a - 3, 'Weber', { fill: 'green', repeat: true });
stay('105', a, b, 'HOLD – Ana? call back', { fill: 'pink', italic: true });
note('105', 'hold for Ana until Friday, no email yet – release??');
stay('106', a + 3, a + 6, 'Rossi', { fill: 'yellow', strike: true });
note('106', 'Rossi cancelled by phone (still blocked?)');
stay('201', a, b, 'Tomas Novak');
stay('202', a - 5, a - 2, 'Katerina S.', { fill: 'orange' });
stay('202', b + 4, b + 7, 'Spasovska K.', { fill: 'blue' });
note('202', 'same guest twice?');
set(rowOf('203'), dayCol(Math.min(DAYS - 1, b + 1)), '?', style({ bold: true, color: COLORS.red }));
stay('204', a - 1, b, 'Jana Kostova', { fill: 'blue' });
note('204', 'late arrival ~23h');
stay('205', a, b + 1, 'Daniel R.', { fill: 'green', repeat: true });
stay('206', b + 3, b + 5, 'Fischer x2', { fill: 'pink' });
note('206', '2 people in a single??');

// Legend (inconsistent on purpose)
const LEGEND_ROW = FIRST_ROOM_ROW + ROOMS.length + 2;
set(LEGEND_ROW, COL_ROOM, 'Colours:', style({ bold: true, border: false, h: 'left', wrap: false }));
const legend = [
  ['yellow', 'Booking.com'], ['green', 'phone – confirmed'], ['blue', 'email (deposit?)'], ['orange', 'walk-in / ask Maja'],
  ['pink', 'not sure – CHECK'],
];
legend.forEach(([fill, text], i) => {
  const r = LEGEND_ROW + 1 + i;
  set(r, COL_ROOM, '', style({ fill: COLORS[fill] }));
  set(r, COL_TYPE, text, style({ border: false, h: 'left', wrap: false, size: 9 }));
  merges.push(`${colName(COL_TYPE)}${r}:${colName(COL_TYPE + 3)}${r}`);
});
set(LEGEND_ROW + 7, COL_ROOM, 'strikethrough = cancelled (unless still coloured, then ask)', style({ italic: true, border: false, h: 'left', wrap: false, size: 9, color: COLORS.soft }));

// ---------------------------------------------------------------- sheet XML
const xmlEscape = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const rows = new Map();
for (const [key, cell] of cells) {
  const [r, c] = key.split(',').map(Number);
  if (!rows.has(r)) rows.set(r, []);
  rows.get(r).push({ c, ...cell });
}
const rowHeights = { 1: 26, 2: 16, 3: 20, 4: 20 };
for (const [n] of ROOMS) rowHeights[rowOf(n)] = 34;
const sheetRows = [...rows.keys()].sort((x, y) => x - y).map((r) => {
  const cs = rows.get(r).sort((x, y) => x.c - y.c).map(({ c, v, s }) => {
    const ref = `${colName(c)}${r}`;
    if (v === '' || v === undefined) return `<c r="${ref}" s="${s}"/>`;
    if (typeof v === 'number') return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
    return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(v)}</t></is></c>`;
  }).join('');
  const ht = rowHeights[r] ? ` ht="${rowHeights[r]}" customHeight="1"` : '';
  return `<row r="${r}"${ht}>${cs}</row>`;
}).join('');

const colWidths = [[COL_ROOM, 7], [COL_TYPE, 10]];
for (let i = 0; i < DAYS; i++) colWidths.push([dayCol(i), 12.5]);
colWidths.push([COL_GAP, 2], [COL_NOTES, 46]);
colWidths.sort((x, y) => x[0] - y[0]);
const cols = colWidths.map(([c, w]) => `<col min="${c}" max="${c}" width="${w}" customWidth="1"/>`).join('');
const maxRow = Math.max(...rows.keys());

const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:${colName(lastCol)}${maxRow}"/>
<sheetViews><sheetView workbookViewId="0" zoomScale="100" showGridLines="0"><pane xSplit="2" ySplit="4" topLeftCell="C5" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="${colName(dayCol(a))}${rowOf('103')}" sqref="${colName(dayCol(a))}${rowOf('103')}"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${cols}</cols>
<sheetData>${sheetRows}</sheetData>
<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;

const sheetName = `${MONTHS[monthOf(A)]} ${A.slice(0, 4)}`;
const files = {
  '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`,
  '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`,
  'docProps/core.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>Hotel Premium room plan (demo prop)</dc:title><dc:creator>Reception</dc:creator>
</cp:coreProperties>`,
  'docProps/app.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Excel</Application></Properties>`,
  'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<bookViews><workbookView/></bookViews>
<sheets><sheet name="${xmlEscape(sheetName)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
  'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="${fonts.length}">${fonts.join('')}</fonts>
<fills count="${fills.length}">${fills.join('')}</fills>
<borders count="${borders.length}">${borders.join('')}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`,
  'xl/worksheets/sheet1.xml': sheetXml,
};

// ---------------------------------------------------------------- minimal zip writer (deflate)
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const DOS_TIME = 0; // 00:00:00
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // fixed date, so rebuilds are byte-identical
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(text, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, deflated);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + deflated.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, zip(files));
console.log(`wrote ${path.relative(root, OUT)} (demo stay ${A} → ${B}, sheet "${sheetName}", weeks from ${W})`);
