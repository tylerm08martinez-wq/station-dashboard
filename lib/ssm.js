'use strict';

// SSM Finder logic core (docs/superpowers/specs/2026-12-09-ssm-finder-design.md).
//
// Two FedEx reports, joined on employee ID:
// - "Employees with No Attendance": who still owes a Structured Safety
//   Meeting (SSM). Header on row 0, then people, then a one-cell
//   "Applied filters:" footer. Last Hire Date is an Excel serial.
// - "On Premise": a time-clock export for today. Row 0 is a preamble, row 1
//   the header. `On Premises` is "X" for someone clocked in now; `Task` is
//   the belt or area they are working.
//
// Headers are found by CONTENT within the first rows, never by index, and a
// file whose header cannot be found throws SsmWrongReportError (naming the
// other report when that is what was dropped). A misread file must never
// render as "0 here".
//
// Saved state holds the SSM people only. The full On Premise roster is never
// stored: applyOnPremise keeps matches for SSM IDs only. Phone numbers are
// never kept (Tyler, 2026-12-10); stripPhones cleans out the ones the first
// release saved. `here`/`task`
// expire at the end of the local calendar day of the On Premise file's saved
// time (the drop time when the file has none) (readState drops them and sets onPremiseExpired).
//
// No I/O here: the page and the dashboard tile own localStorage.
//
// Dual-loadable with no build step:
// - Browser: window.SsmLib
// - Node:    require('./lib/ssm')

(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.SsmLib = api;
})(typeof window !== 'undefined' ? window : null, function () {
  const STORAGE_KEY = 'ssm:state';
  const VERSION = 1;
  const HEADER_SCAN_ROWS = 10;

  const ON_PREM_COLS = ['On Premises', 'ID', 'Task'];
  const SSM_COLS = ['Employee ID', 'First Name', 'Last Name'];

  function SsmWrongReportError(expected, looksLike) {
    const names = { onPremise: 'On Premise', ssmList: 'Employees with No Attendance' };
    let msg = 'This is not the ' + names[expected] + ' report.';
    if (looksLike) msg += ' It looks like the ' + names[looksLike] + ' report, so it may be in the wrong slot.';
    else msg += ' Its header row was not found.';
    this.name = 'SsmWrongReportError';
    this.message = msg;
    this.expected = expected;
    this.looksLike = looksLike || null;
    this.stack = new Error(msg).stack;
  }
  SsmWrongReportError.prototype = Object.create(Error.prototype);
  SsmWrongReportError.prototype.constructor = SsmWrongReportError;

  function cell(v) { return v == null ? '' : String(v).trim(); }

  // The CSV export writes a heading's line break as "|" ("On|Premises").
  function heading(v) { return cell(v).replace(/[|\s]+/g, ' ').trim(); }

  function findHeader(rows, required) {
    const n = Math.min((rows || []).length, HEADER_SCAN_ROWS);
    for (let i = 0; i < n; i++) {
      const row = (rows[i] || []).map(heading);
      if (required.every((c) => row.indexOf(c) !== -1)) {
        const idx = {};
        row.forEach((c, j) => { if (c && !(c in idx)) idx[c] = j; });
        return { index: i, idx: idx };
      }
    }
    return null;
  }

  function detect(rows) {
    if (findHeader(rows, ON_PREM_COLS)) return 'onPremise';
    if (findHeader(rows, SSM_COLS)) return 'ssmList';
    return null;
  }

  function normalizeId(v) {
    const s = cell(v).replace(/^0+(?=\d)/, '');
    return s;
  }

  function excelSerialToText(v) {
    const s = cell(v);
    if (!/^\d+(\.\d+)?$/.test(s)) return s;
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5);
    return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '/' + d.getUTCFullYear();
  }

  function parseOnPremise(rows) {
    const h = findHeader(rows, ON_PREM_COLS);
    if (!h) throw new SsmWrongReportError('onPremise', detect(rows));
    const col = (row, name) => (name in h.idx ? cell(row[h.idx[name]]) : '');
    const people = [];
    for (let i = h.index + 1; i < rows.length; i++) {
      const row = rows[i] || [];
      const id = normalizeId(col(row, 'ID'));
      if (!id) continue;
      people.push({
        id: id,
        name: col(row, 'Name'),
        task: col(row, 'Task'),
        here: col(row, 'On Premises').toUpperCase() === 'X',
      });
    }
    return { people: people, hereCount: people.filter((p) => p.here).length, total: people.length };
  }

  function parseSsmList(rows) {
    const h = findHeader(rows, SSM_COLS);
    if (!h) throw new SsmWrongReportError('ssmList', detect(rows));
    const col = (row, name) => (name in h.idx ? cell(row[h.idx[name]]) : '');
    const out = [];
    for (let i = h.index + 1; i < rows.length; i++) {
      const row = rows[i] || [];
      const id = normalizeId(col(row, 'Employee ID'));
      if (!id) continue;
      const first = col(row, 'First Name');
      const last = col(row, 'Last Name');
      out.push({
        id: id,
        first: first,
        last: last,
        name: last && first ? last + ', ' + first : (last || first),
        title: col(row, 'Job Title'),
        hireDate: excelSerialToText(col(row, 'Last Hire Date')),
      });
    }
    return out;
  }

  // The first release saved phone numbers with each SSM person. Returns the
  // saved text without them, or null when there is nothing to clean (including
  // a value this version cannot read, which only Clear may touch).
  function stripPhones(raw) {
    let s;
    try { s = JSON.parse(raw); } catch (e) { return null; }
    if (!s || s.version !== VERSION || !s.ssm || !Array.isArray(s.ssm.people)) return null;
    let found = false;
    s.ssm.people.forEach((p) => {
      if (!p) return;
      ['cell', 'home'].forEach((k) => { if (k in p) { delete p[k]; found = true; } });
    });
    return found ? JSON.stringify(s) : null;
  }

  function dayKey(date) {
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return date.getFullYear() + '-' + m + '-' + d;
  }

  // A file saved on an earlier local day is not today's pull. A file with no
  // time counts as today (nothing to judge it by).
  function isFromToday(meta, now) {
    return !meta || !meta.fileTime || dayKey(new Date(meta.fileTime)) === dayKey(now);
  }

  function emptyState() { return { version: VERSION, ssm: null, onPremise: null }; }

  function applySsmList(state, ssmPeople, meta) {
    return {
      version: VERSION,
      ssm: { people: ssmPeople, fileName: meta.fileName || '', fileTime: meta.fileTime || null },
      onPremise: state ? state.onPremise || null : null,
    };
  }

  function applyOnPremise(state, onPrem, meta, now) {
    const byId = {};
    onPrem.people.forEach((p) => { byId[p.id] = p; });
    const ssm = state && state.ssm;
    const matches = {};
    if (ssm) {
      ssm.people.forEach((p) => {
        const o = byId[p.id];
        if (o) matches[p.id] = { here: o.here, task: o.task };
      });
    }
    return {
      version: VERSION,
      ssm: ssm || null,
      onPremise: { dayKey: dayKey(meta.fileTime ? new Date(meta.fileTime) : now), fileName: meta.fileName || '', fileTime: meta.fileTime || null, matches: matches, total: onPrem.total, hereCount: onPrem.hereCount },
    };
  }

  // Missing ('' or null) is empty. A value that fails to parse or carries
  // another version is UNREADABLE, not empty: the page shows that and refuses
  // to write until the person presses Clear (docs/agents/known-traps.md).
  function readState(raw, now) {
    if (raw == null || raw === '') return emptyState();
    let s;
    try { s = JSON.parse(raw); } catch (e) { return Object.assign(emptyState(), { unreadable: true }); }
    if (!s || typeof s !== 'object' || s.version !== VERSION) return Object.assign(emptyState(), { unreadable: true });
    const out = { version: VERSION, ssm: s.ssm || null, onPremise: s.onPremise || null };
    if (out.onPremise && out.onPremise.dayKey !== dayKey(now)) {
      out.onPremise = null;
      out.onPremiseExpired = true;
    }
    return out;
  }

  function byName(a, b) { return a.name.localeCompare(b.name); }

  function buildView(state) {
    const people = (state && state.ssm && state.ssm.people) || [];
    const op = state && state.onPremise;
    const view = { hereByTask: [], notHere: [], notInOnPremise: [], hereCount: 0, owedCount: people.length, hasOnPremise: !!op };
    const groups = {};
    people.forEach((p) => {
      const m = op ? op.matches[p.id] : null;
      const vp = Object.assign({}, p, { task: m ? m.task : '' });
      if (!op) view.notHere.push(vp);
      else if (!m) view.notInOnPremise.push(vp);
      else if (m.here) {
        view.hereCount++;
        const t = m.task || 'No task';
        (groups[t] = groups[t] || []).push(vp);
      } else view.notHere.push(vp);
    });
    view.hereByTask = Object.keys(groups).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((t) => ({ task: t, people: groups[t].sort(byName) }));
    view.notHere.sort(byName);
    view.notInOnPremise.sort(byName);
    return view;
  }

  function summary(state) {
    if (!state || !state.ssm) return null;
    const v = buildView(state);
    // here is null (unknown), not 0, until today's On Premise is dropped.
    return { owed: v.owedCount, here: state.onPremise ? v.hereCount : null, onPremiseTime: state.onPremise ? state.onPremise.fileTime : null };
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    SsmWrongReportError: SsmWrongReportError,
    normalizeId: normalizeId,
    detect: detect,
    parseOnPremise: parseOnPremise,
    parseSsmList: parseSsmList,
    stripPhones: stripPhones,
    dayKey: dayKey,
    isFromToday: isFromToday,
    emptyState: emptyState,
    applySsmList: applySsmList,
    applyOnPremise: applyOnPremise,
    readState: readState,
    buildView: buildView,
    summary: summary,
  };
});
