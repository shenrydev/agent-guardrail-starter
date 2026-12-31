// Reads the receipts of one folder as a record of past runs: how much was
// changed lately, and whether each receipt still names the one before it.
// Pure logic: it takes the text of files and never opens one.
//
// What this can and cannot show. Each receipt saved into a receipts folder
// holds the SHA-256 of the receipt that was newest in the folder before it.
// So a receipt that was changed or removed leaves a later receipt naming a
// hash that no file has, and that is found. The newest receipt is named by
// nothing. Removing it, or the last few, leaves a shorter chain that reads as
// whole, and someone who can write to the folder can also build a new chain
// from the start. Only a copy of the newest hash, kept where that person
// cannot write, shows either.
"use strict";

const receiptFile = require("./receipt.js");
const { nameKey, readTime } = require("./plan.js");

const DAY_MS = 24 * 60 * 60 * 1000;
// The most receipts one folder may hold. A larger folder is refused, not cut short.
const MAX_RECEIPTS = 10000;

// One file of the folder as an entry.
// name: the file's name. text: its content. sha256: of its bytes.
// A file that does not read as a receipt gives { ok: false, message }.
function entryOf(name, text, sha256) {
  const parsed = receiptFile.parse(text);
  if (!parsed.ok) return { ok: false, name, sha256, message: parsed.message };
  const receipt = parsed.receipt;
  const appliedMs = readTime(receipt.applied_at);
  if (appliedMs === null) return { ok: false, name, sha256, message: "The receipt has a run time that is not as this tool writes it." };
  const previous = Object.hasOwn(receipt, "previous_receipt_sha256") ? receipt.previous_receipt_sha256 : null;
  return {
    ok: true,
    name,
    sha256,
    appliedAt: receipt.applied_at,
    appliedMs,
    agent: Object.hasOwn(receipt, "agent") ? receipt.agent : null,
    // A record changed in two runs counts once for each run.
    records: new Set(receipt.changes.map((change) => change.record_id.trim())).size,
    changes: receipt.changes.length,
    // null: a receipt from before version 0.4.0, or one saved with --receipt.
    previous,
    chained: previous !== null,
  };
}

// Looks at every entry of a folder together.
// Returns { entries, problems, head, chained, unchained, next }.
// entries: the receipts that read, in the order they were written.
// problems: every break, in that order, each { file, message }.
// head: the newest chained receipt, or null when there is none or the chain
// is broken. next: what a new receipt should name as the one before it.
function inspect(found) {
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const unread = found.filter((entry) => !entry.ok).sort(byName);
  const entries = found.filter((entry) => entry.ok).sort((a, b) => a.appliedMs - b.appliedMs || byName(a, b));
  // A file that cannot be read might be the receipt of a run, so it is a
  // break. It has no time, so these come first.
  const problems = unread.map((entry) => ({ at: -1, file: entry.name, message: entry.message }));

  const bySha = new Map();
  entries.forEach((entry) => {
    if (!bySha.has(entry.sha256)) bySha.set(entry.sha256, entry);
  });
  const namedBy = new Map();
  // Receipts that take a place in the chain another receipt already has.
  const extra = new Set();
  let first = null;
  entries.forEach((entry, at) => {
    if (!entry.chained) return;
    const add = (message) => problems.push({ at, file: entry.name, message });
    if (entry.previous === receiptFile.FIRST) {
      if (first !== null) extra.add(entry);
      if (first !== null) add(`It says it was the first receipt in the folder, and so does ${first.name}. Only one receipt can be the first, so receipts were removed before this one was written, or it comes from another folder.`);
      else first = entry;
      return;
    }
    const before = bySha.get(entry.previous);
    if (before === undefined || before === entry) {
      add(`It names the receipt before it by the SHA-256 ${entry.previous}, and no file in the folder has that hash. That receipt was removed, or changed after this one was written.`);
      return;
    }
    if (namedBy.has(before.sha256)) extra.add(entry);
    if (namedBy.has(before.sha256)) add(`It names ${before.name} as the receipt before it, and so does ${namedBy.get(before.sha256).name}. A chain has one receipt after each, so two runs wrote at the same moment, or a receipt was copied in.`);
    else namedBy.set(before.sha256, entry);
  });
  // Every chained receipt but the newest is named by the one after it.
  const chained = entries.filter((entry) => entry.chained);
  const heads = chained.filter((entry) => !namedBy.has(entry.sha256) && !extra.has(entry));
  heads.slice(0, -1).forEach((entry) => {
    problems.push({
      at: entries.indexOf(entry),
      file: entry.name,
      message: "No later receipt names it, and it is not the newest. It was changed after the receipt that follows it was written, or that receipt was removed.",
    });
  });
  problems.sort((a, b) => a.at - b.at);
  const sound = problems.length === 0;
  const head = sound && heads.length === 1 ? heads[0] : null;
  const newest = entries.length > 0 ? entries[entries.length - 1] : null;
  return {
    entries,
    problems: problems.map((problem) => ({ file: problem.file, message: problem.message })),
    head,
    chained: chained.length,
    unchained: entries.length - chained.length,
    // The first chained receipt of a folder that held older receipts names
    // the newest of those, so they cannot be swapped out later unseen.
    next: !sound ? null : head ? head.sha256 : newest ? newest.sha256 : receiptFile.FIRST,
  };
}

// How many records the receipts say were changed in the 24 hours up to now.
// agent: a name, to count only the runs that name that agent, or null for
// every run. A receipt exactly 24 hours old no longer counts. One with a time
// ahead of the clock does: a limit is never loosened by a time in a file.
function usage(entries, nowMs, agent) {
  const key = agent === null ? null : nameKey(agent);
  let records = 0;
  let runs = 0;
  entries.forEach((entry) => {
    if (entry.appliedMs <= nowMs - DAY_MS) return;
    if (key !== null && (entry.agent === null || nameKey(entry.agent) !== key)) return;
    records += entry.records;
    runs += 1;
  });
  return { records, runs };
}

module.exports = { entryOf, inspect, usage, DAY_MS, MAX_RECEIPTS };
