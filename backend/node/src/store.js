'use strict';
/** Small append-only JSONL persistence (events, audit trail, traffic history) + CSV export. */
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 5 * 1024 * 1024; // rotate a file once it passes 5 MB (keeps one .1 backup)

function createStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (name) => path.join(dir, name);

  function append(name, obj) {
    const f = file(name);
    try {
      if (fs.existsSync(f) && fs.statSync(f).size > MAX_BYTES) fs.renameSync(f, `${f}.1`);
      fs.appendFileSync(f, JSON.stringify(obj) + '\n');
      return true;
    } catch (err) {
      console.error(`Store write failed (${name}):`, err.message);
      return false;
    }
  }

  /** Last `n` records of a JSONL file (reads at most the final 1 MB). Corrupt lines are skipped. */
  function tail(name, n) {
    const f = file(name);
    try {
      if (!fs.existsSync(f)) return [];
      const size = fs.statSync(f).size;
      const len = Math.min(size, 1024 * 1024);
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(f, 'r');
      try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
      let lines = buf.toString('utf8').split('\n');
      if (size > len) lines = lines.slice(1); // first line may be cut in half
      const out = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        try { out.push(JSON.parse(line)); } catch { /* skip corrupt line */ }
      }
      return out.slice(-n);
    } catch (err) {
      console.error(`Store read failed (${name}):`, err.message);
      return [];
    }
  }

  return { dir, file, append, tail };
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** columns: [{ key, label, get?(row) }] */
function toCsv(rows, columns) {
  const head = columns.map((c) => csvCell(c.label)).join(',');
  const body = rows.map((r) => columns.map((c) => csvCell(c.get ? c.get(r) : r[c.key])).join(','));
  return [head, ...body].join('\n') + '\n';
}

module.exports = { createStore, toCsv, csvCell };
