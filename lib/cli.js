// The command line program. This file and bin/guardrail.js are the only ones
// that touch the file system. Everything else is pure logic.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const csv = require("./csv.js");
const cells = require("./cells.js");
const rulesFile = require("./rules.js");
const planFile = require("./plan.js");
const check = require("./check.js");
const receiptFile = require("./receipt.js");
const ledgerFile = require("./ledger.js");
const render = require("./render.js");
const hash = require("./hash.js");
const { show, safeJson, count, plural } = require("./text.js");
const { version } = require("../package.json");

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_ROWS = 500000;
const TOO_BIG = "is over 50 MB. Split it and run each part.";
// The lock file of a receipts folder. The receipt reader skips names that
// start with a dot and names that do not end in .json. This is both.
const LOCK_NAME = ".guardrail.lock";
// The name apply gives a receipt in a receipts folder, and any name like it.
const RECEIPT_NAME = /^receipt-.*\.json$/i;

const HELP = `guardrail ${version}
A plan, limits, approval, a receipt and an undo between an agent and your CRM records.
Works on CSV files on this machine. It never connects to a CRM or to anything else.

Usage
  guardrail check <plan.csv> --rules <rules.json> --data <export.csv>
  guardrail preview <plan.csv> --data <export.csv> [--rules <rules.json> | --id <column>]
  guardrail approve <plan.csv> --out <approved.csv> (--all | --fields a,b | --records id1,id2) [--approver <name>]
  guardrail approve <approved.csv> --out <approved-twice.csv> --second-approver <name>
  guardrail apply <plan.csv> --rules <rules.json> --data <export.csv> --out <new.csv> --receipt <receipt.json>
  guardrail apply <plan.csv> --rules <rules.json> --data <export.csv> --out <new.csv> --receipts-folder <folder>
  guardrail verify-chain <folder> [--head <hash>]
  guardrail undo <receipt.json> --data <new.csv> --out <restored.csv>
  guardrail init [--id <column>] [--out <rules.json>] [--plan-out <plan.csv>]

Commands
  check     Verify every row of a plan against the data and the rules. Writes nothing.
  preview   Show the proposed changes grouped by record, for a person to read. Writes nothing.
  approve   Save a copy of the plan with the approved column set and the time. Never edits the plan.
  apply     Check the approved rows, then write a changed copy of the data and a receipt.
            Refuses an approval older than max_plan_age_hours in the rules, 24 hours by default.
  verify-chain  Walk a receipts folder and report the first receipt that no longer fits
            the one before it. Writes nothing.
  undo      Reverse a run from its receipt, into a new file.
  init      Print a starter rules file and an empty plan.

Options
  --rules <file>        The rules file (JSON).
  --data <file>         The CRM export (CSV). It is only ever read.
  --out <file>          Where to save. Never a file being read.
  --receipt <file>      Where apply saves the receipt (JSON).
  --receipts-folder <folder>
                        apply: save the receipt in this folder, under a name the tool picks, with
                        the SHA-256 of the receipt before it. The folder's receipts are read to
                        count max_records_per_day. check: read them to count the same.
                        This holds only while the receipts stay in the folder.
  --head <hash>         verify-chain: also check that the receipt with this SHA-256 is still there.
  --format markdown     Print check or preview as Markdown.
  --json                Print the result as JSON.
  --approved-only       check: look only at rows marked approved, as apply does.
  --id <column>         preview and init: the ID column, when no rules file is given.
  --label <column>      preview: a column to show next to each record ID.
  --all                 approve: every row.
  --fields <a,b>        approve: rows that change these fields.
  --records <id1,id2>   approve: rows that change these records.
  --approver <name>     approve: record who approves, in the approved_by column.
  --second-approver <name>
                        approve: add a second approval to a file that is already approved.
                        Needed when the plan touches more records than
                        second_approver_over_records in the rules. A different name only.
  --plan-sha256 <hash>  apply: refuse unless the plan file has this SHA-256. approve prints it.
  --dry-run             apply: say what would be written and write nothing.
  --allow-changed       undo: go on when the data file changed since the run, cell by cell.
  --plan-out <file>     init: save an empty plan.
  --force               Replace an output file that already exists.
  --help, --version

Exit codes
  0  Clean, or the work was done.
  1  The plan has violations, or a run was refused. Nothing unsafe was written.
  2  A mistake in the command, or a file that cannot be read.`;

const VALUE_OPTIONS = {
  "--rules": "rules",
  "--data": "data",
  "--out": "out",
  "--receipt": "receipt",
  "--format": "format",
  "--fields": "fields",
  "--records": "records",
  "--id": "id",
  "--label": "label",
  "--plan-out": "planOut",
  "--plan-sha256": "planSha",
  "--approver": "approver",
  "--second-approver": "secondApprover",
  "--receipts-folder": "receiptsFolder",
  "--head": "head",
};
const FLAG_OPTIONS = {
  "--json": "json",
  "--all": "all",
  "--dry-run": "dryRun",
  "--force": "force",
  "--allow-changed": "allowChanged",
  "--approved-only": "approvedOnly",
  "--help": "help",
  "-h": "help",
  "--version": "version",
  "-v": "version",
};
// The options each command takes. Any other option is refused, so an option
// can never be silently ignored.
const TAKES = {
  check: ["rules", "data", "json", "format", "approvedOnly", "receiptsFolder"],
  preview: ["rules", "data", "id", "label", "json", "format"],
  approve: ["out", "all", "fields", "records", "rules", "data", "force", "approver", "secondApprover"],
  apply: ["rules", "data", "out", "receipt", "receiptsFolder", "planSha", "dryRun", "force", "json"],
  "verify-chain": ["head", "json"],
  undo: ["data", "out", "allowChanged", "force", "json"],
  init: ["id", "out", "planOut", "force"],
};

// What apply says in --json when it refuses an approval, by its state.
const APPROVAL_REFUSALS = {
  expired: "plan_expired",
  data_changed: "data_changed_since_approval",
  missing: "approval_time_missing",
  data_missing: "approval_data_missing",
  malformed: "approval_malformed",
  future: "approval_in_future",
  approver_missing: "approver_missing",
  second_missing: "second_approver_missing",
  second_same: "second_approver_same",
  approvers_malformed: "approvers_malformed",
};

// An error whose message is meant for the person at the keyboard.
class UsageError extends Error {}

function isOption(text) {
  const name = text.startsWith("--") && text.includes("=") ? text.slice(0, text.indexOf("=")) : text;
  return Object.hasOwn(VALUE_OPTIONS, name) || Object.hasOwn(FLAG_OPTIONS, name);
}

function flagFor(key) {
  const all = Object.assign({}, VALUE_OPTIONS, FLAG_OPTIONS);
  return Object.keys(all).find((flag) => all[flag] === key);
}

function parseArgs(argv) {
  const options = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline = null;
    if (arg.startsWith("--") && arg.includes("=")) {
      inline = arg.slice(arg.indexOf("=") + 1);
      arg = arg.slice(0, arg.indexOf("="));
    }
    if (Object.hasOwn(VALUE_OPTIONS, arg)) {
      const value = inline !== null ? inline : argv[++i];
      if (value === undefined) throw new UsageError(`${arg} needs a value.`);
      // "--out --force" is a forgotten value, not a file called --force.
      if (inline === null && isOption(value)) {
        throw new UsageError(`${arg} needs a value, and ${value.split("=")[0]} is another option. For a value that starts with dashes, write ${arg}=<value>.`);
      }
      if (Object.hasOwn(options, VALUE_OPTIONS[arg])) throw new UsageError(`${arg} was given twice.`);
      options[VALUE_OPTIONS[arg]] = value;
    } else if (Object.hasOwn(FLAG_OPTIONS, arg)) {
      if (inline !== null) throw new UsageError(`${arg} does not take a value.`);
      options[FLAG_OPTIONS[arg]] = true;
    } else if (arg.startsWith("-") && arg.length > 1) {
      throw new UsageError(`Unknown option ${show(arg, 40)}. Run "guardrail --help" to see the options.`);
    } else {
      positional.push(arg);
    }
  }
  return { options, positional };
}

// Reads a named file into memory after checking it is a file of a sane size.
// Every file the program reads is remembered, so nothing can be saved over it.
function readInput(file, session, maxBytes, tooBig) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new UsageError(`Cannot find ${show(file, 200)}.`);
  }
  if (!stat.isFile()) throw new UsageError(`${show(file, 200)} is not a file.`);
  if (stat.size > maxBytes) throw new UsageError(`${show(file, 200)} ${tooBig}`);
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (error) {
    throw new UsageError(`Could not read ${show(file, 200)}: ${error.code || "unknown error"}.`);
  }
  if (bytes.length > maxBytes) throw new UsageError(`${show(file, 200)} ${tooBig}`);
  session.inputs.push(file);
  return bytes;
}

// The file as text, with its SHA-256. The hash is of the bytes that were
// read, so what is checked and what is hashed are always the same thing.
// A file that is not valid UTF-8 text is refused: it could not be written
// back byte for byte.
function readText(file, session, maxBytes, tooBig) {
  const bytes = readInput(file, session, maxBytes, tooBig);
  const text = bytes.toString("utf8");
  if (text.indexOf("\u0000") !== -1 || !Buffer.from(text, "utf8").equals(bytes)) {
    throw new UsageError(`${show(file, 200)} is not plain UTF-8 text. Save it as CSV in UTF-8 and try again.`);
  }
  return { file, name: path.basename(file), text, sha256: hash.sha256(bytes) };
}

function loadData(file, session) {
  const read = readText(file, session, MAX_FILE_BYTES, TOO_BIG);
  const table = cells.parse(read.text, { maxRows: MAX_ROWS });
  if (!table.ok) throw new UsageError(`${show(file, 200)}: ${table.message}`);
  if (table.truncated) throw new UsageError(`${show(file, 200)} has more than ${count(MAX_ROWS)} records. Split it and run each part.`);
  return Object.assign(read, { table });
}

function loadPlan(file, session) {
  const read = readText(file, session, MAX_FILE_BYTES, TOO_BIG);
  // The same reader as for the data, so a plan with a quoted cell that is
  // never closed is refused and not read as one very long cell.
  const table = cells.parse(read.text, { maxRows: MAX_ROWS });
  if (!table.ok) throw new UsageError(`${show(file, 200)}: ${table.message}`);
  if (table.truncated) throw new UsageError(`${show(file, 200)} has more than ${count(MAX_ROWS)} rows. Split the plan and run each part.`);
  const plan = planFile.fromTable(table);
  if (!plan.ok) throw new UsageError(`${show(file, 200)}: ${show(plan.message, 400)}`);
  return Object.assign(read, { plan });
}

function loadRules(file, session) {
  const read = readText(file, session, rulesFile.MAX_RULES_BYTES, "is too large for a rules file. The limit is 64 KB.");
  const parsed = rulesFile.parse(read.text);
  if (!parsed.ok) throw new UsageError(`${show(file, 200)}: ${show(parsed.message, 600)}`);
  return Object.assign(read, { rules: parsed.rules });
}

function loadReceipt(file, session) {
  const read = readText(file, session, MAX_FILE_BYTES, "is over 50 MB, which is too large for a receipt.");
  const parsed = receiptFile.parse(read.text);
  if (!parsed.ok) throw new UsageError(`${show(file, 200)}: ${show(parsed.message, 400)}`);
  return Object.assign(read, { receipt: parsed.receipt });
}

// plan: the plan the rules are for. The agent it names decides which
// section of the rules is added on top of the rules for everyone.
function bindRules(rules, data, plan) {
  const bound = check.bind(rules, data.table.headers, planFile.agentOf(plan.plan.changes));
  if (!bound.ok) throw new UsageError(bound.message);
  return bound.bound;
}

// The receipts folder the person named has to be there, and be a folder.
function needFolder(folder) {
  let stat = null;
  try {
    stat = fs.statSync(folder);
  } catch {}
  if (!stat) throw new UsageError(`Cannot find the receipts folder ${show(folder, 200)}. Make the folder first: this tool does not create folders.`);
  if (!stat.isDirectory()) throw new UsageError(`${show(folder, 200)} is not a folder. --receipts-folder and verify-chain take the folder that holds the receipts.`);
}

// The most receipts a folder may hold. A caller of run may set its own, as
// the tests do. Anything but a whole number of 1 or more is not taken.
function maxReceiptsOf(session) {
  return Number.isSafeInteger(session.maxReceipts) && session.maxReceipts >= 1 ? session.maxReceipts : ledgerFile.MAX_RECEIPTS;
}

// Takes the receipts folder for one run of apply, so that no other run can
// count the receipts in it or add one until this run is done. The lock is an
// empty-handed file: made in one step that fails when the name is taken, and
// removed by the function this returns. Its name starts with a dot and does
// not end in .json, so it is never read as a receipt.
// Returns null when another run holds the folder.
// Besides saveFiles, this is the only function that writes to disk or removes
// a file, and the lock file is the only name it touches.
function lockFolder(folder, session) {
  const lock = path.join(folder, LOCK_NAME);
  // Anything under the lock's name is a lock: a file, a folder or a link.
  // Where creating a file follows a link that points at nothing, the write
  // below would go through it, so the name is looked at first.
  try {
    fs.lstatSync(lock);
    return null;
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new UsageError(`Could not lock the receipts folder ${show(folder, 200)} (${error.code || "unknown error"}): the folder cannot be read. Nothing was written.`);
    }
  }
  try {
    fs.writeFileSync(lock, `guardrail apply, process ${process.pid}, ${timeNow(session).toISOString()}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error instanceof UsageError) throw error;
    if (error.code === "EEXIST") return null;
    throw new UsageError(`Could not lock the receipts folder ${show(folder, 200)} (${error.code || "unknown error"}): the folder cannot be written to. Nothing was written.`);
  }
  return () => {
    try {
      fs.unlinkSync(lock);
    } catch {}
  };
}

// Whether a write to this name would land in the receipts folder, at any
// depth, by its name or through a symbolic link.
function insideFolder(target, folder, session) {
  const roots = [path.resolve(folder)];
  try {
    roots.push(fs.realpathSync(folder));
  } catch {}
  const places = [path.resolve(target), landingOf(target)];
  return roots.some((top) => {
    const start = nameKey(top.endsWith(path.sep) ? top : top + path.sep, session);
    return places.some((place) => nameKey(place, session).startsWith(start));
  });
}

// Whether a folder is a receipts folder by what it holds: the lock file of a
// run, or a file named as a receipt in a receipts folder is, receipt-*.json.
// A folder that cannot be listed holds nothing this tool can break.
function holdsReceipts(folder) {
  let names = [];
  try {
    names = fs.readdirSync(folder);
  } catch {}
  return names.some((name) => name === LOCK_NAME || RECEIPT_NAME.test(name));
}

// No command saves a file into a receipts folder, except apply when it adds
// the receipt itself: a file saved there under a name ending in .json is read
// as a broken receipt by every later run. The folder is the one the write
// would land in, through any symbolic link. extra: a folder that counts as a
// receipts folder whatever it holds, with everything under it.
function guardReceipts(target, session, extra) {
  const folder = path.dirname(landingOf(target));
  if (holdsReceipts(folder) || (extra !== undefined && insideFolder(target, extra, session))) {
    throw new UsageError(`${show(target, 200)} is inside a receipts folder. The folder holds receipts only, and a file saved there can break it. Save it outside the folder. Nothing was written.`);
  }
}

// Reads every receipt in the folder the person named. Only files directly in
// it whose names end in .json are read, and none is ever changed. A file that
// does not read as a receipt is kept as a break in the chain, not skipped.
function loadLedger(folder, session) {
  needFolder(folder);
  const most = maxReceiptsOf(session);
  let names;
  try {
    names = fs.readdirSync(folder);
  } catch (error) {
    throw new UsageError(`Could not read the folder ${show(folder, 200)}: ${error.code || "unknown error"}.`);
  }
  names = names.filter((name) => /\.json$/i.test(name) && !name.startsWith(".")).sort();
  if (names.length > most) {
    throw new UsageError(`${show(folder, 200)} holds more than ${count(most)} receipts. Start a new receipts folder and keep this one.`);
  }
  const found = names.map((name) => {
    try {
      const read = readText(path.join(folder, name), session, MAX_FILE_BYTES, "is over 50 MB, which is too large for a receipt.");
      return ledgerFile.entryOf(name, read.text, read.sha256);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      return { ok: false, name, sha256: null, message: "The file could not be read as text." };
    }
  });
  // files: how many files were read, receipts or not. full: no room for one more.
  return Object.assign(ledgerFile.inspect(found), { folder, files: names.length, full: names.length >= most });
}

// The first break in a receipts folder, in words.
function breakText(ledger) {
  const first = ledger.problems[0];
  const more = ledger.problems.length - 1;
  return `The receipts in ${show(ledger.folder, 200)} do not form a whole chain. ${show(first.file, 120)}: ${show(first.message, 500)}${more > 0 ? ` ${plural(more, "more problem", "more problems")} after it.` : ""} Run "guardrail verify-chain" on the folder.`;
}

// Whether the rules hold a limit that is counted across runs.
function needsLedger(bound) {
  return bound.maxRecordsPerDay !== null || Boolean(bound.agent.section && bound.agent.section.maxRecordsPerDay !== null);
}

// What the receipts of the last 24 hours already hold, for each limit across
// runs in the rules: the one for everyone, and the one for the plan's agent.
function dailyFor(bound, ledger, nowMs) {
  const limits = [];
  if (bound.maxRecordsPerDay !== null) limits.push(Object.assign({ limit: bound.maxRecordsPerDay, agent: null }, ledgerFile.usage(ledger.entries, nowMs, null)));
  const section = bound.agent.section;
  if (section && section.maxRecordsPerDay !== null) {
    const used = ledgerFile.usage(ledger.entries, nowMs, section.name);
    limits.push({ limit: section.maxRecordsPerDay, agent: section.name, records: used.records, runs: used.runs });
  }
  return { broken: null, limits: limits.map((entry) => ({ limit: entry.limit, agent: entry.agent, used: entry.records, runs: entry.runs })) };
}

// One line for each limit across runs, for a run that touches this many records.
function dailyLines(daily, records) {
  return daily.limits.map((entry) => {
    const who = entry.agent === null ? "" : ` for the agent "${show(entry.agent, 100)}"`;
    return `Last 24 hours: ${plural(entry.used, "record", "records")} in ${plural(entry.runs, "run", "runs")} before this one, ${count(entry.used + records)} with it. Limit: ${count(entry.limit)}${who}.`;
  });
}

function dailyModel(daily, records) {
  return daily.limits.map((entry) => ({ agent: entry.agent, limit: entry.limit, records_before: entry.used, runs_before: entry.runs, records_with_this_plan: entry.used + records }));
}

// What is said about the agent a plan names. "" when it names none.
function agentLine(bound) {
  const who = bound.agent;
  if (who.name === null) return "";
  const rules = who.section ? "Its section of the rules applies." : who.problem === "unknown" ? "The rules have no section for it." : "The rules have no sections for agents.";
  return `Agent: ${show(who.name, 100)}. ${rules} The name is text in the plan, not proof of which program wrote it.`;
}

// Where a write to this name would land. A symbolic link is followed by hand,
// so a link that points at a file not there yet gives that file's place.
function landingOf(target) {
  let current = path.resolve(target);
  for (let hop = 0; hop < 40; hop++) {
    let folder = path.dirname(current);
    try {
      folder = fs.realpathSync(folder);
    } catch {}
    current = path.join(folder, path.basename(current));
    let link;
    try {
      if (!fs.lstatSync(current).isSymbolicLink()) return current;
      link = fs.readlinkSync(current);
    } catch {
      return current;
    }
    current = path.resolve(folder, link);
  }
  throw new UsageError(`${show(target, 200)} is a symbolic link that leads to too many others.`);
}

// On Windows and macOS a file name usually ignores letter case, so there
// Result.csv and result.csv are taken as one file. Being wrong about that
// only refuses a pair of names. It never writes over anything.
function nameKey(file, session) {
  const platform = session.platform || process.platform;
  return platform === "win32" || platform === "darwin" ? file.normalize("NFC").toLowerCase() : file;
}

// An output can never be a file that was read, by its name, through a
// symbolic link, or through a hard link. Returns where the write would land.
function guardOutput(target, session, others) {
  const resolved = path.resolve(target);
  const landing = landingOf(target);
  const mine = [nameKey(resolved, session), nameKey(landing, session)];
  const sameFile = (other) => {
    if (mine.includes(nameKey(path.resolve(other), session)) || mine.includes(nameKey(landingOf(other), session))) return true;
    try {
      if (fs.realpathSync(other) === fs.realpathSync(resolved)) return true;
    } catch {}
    // A hard link is a second name for the same file. The file system tells
    // files apart by device and file number. Where it gives no file number
    // (0), the checks above stand.
    try {
      const a = fs.statSync(other, { bigint: true });
      const b = fs.statSync(resolved, { bigint: true });
      return a.ino !== 0n && a.ino === b.ino && a.dev === b.dev;
    } catch {
      return false;
    }
  };
  if (session.inputs.some(sameFile)) {
    throw new UsageError(`${show(target, 200)} is a file being read. Choose a different name for the output.`);
  }
  if (session.outputs.concat(others || []).some(sameFile)) {
    throw new UsageError(`${show(target, 200)} is named for two outputs. Give each output its own name.`);
  }
  return landing;
}

// Checks every output before the first one is written, so a run that cannot
// finish writes nothing at all: no output is a file being read or another
// output, none lands in a receipts folder, none is there already unless
// --force was given, and each one's folder is there and can be written to.
// receipt: the one output that may land in a receipts folder, the receipt
// apply adds to the folder it was given.
function checkOutputs(targets, session, options, receipt) {
  targets.forEach((target, index) => {
    const landing = guardOutput(target, session, targets.slice(0, index));
    if (target !== receipt) guardReceipts(target, session);
    const found = (file) => {
      try {
        return fs.lstatSync(file);
      } catch {
        return null;
      }
    };
    // A link that points nowhere is still a name that is taken.
    if (!options.force && (found(path.resolve(target)) || found(landing))) throw new UsageError(`${show(target, 200)} already exists. Use --force to replace it.`);
    const there = found(landing);
    if (there && there.isDirectory()) throw new UsageError(`${show(target, 200)} is a folder. Give the output a file name. Nothing was written.`);
    const folder = path.dirname(landing);
    let stat = null;
    try {
      stat = fs.statSync(folder);
    } catch {}
    if (!stat || !stat.isDirectory()) throw new UsageError(`The folder for ${show(target, 200)} does not exist. Nothing was written.`);
    try {
      fs.accessSync(folder, fs.constants.W_OK);
    } catch {
      throw new UsageError(`The folder for ${show(target, 200)} cannot be written to. Nothing was written.`);
    }
  });
}

// Saved files hold customer records, so only the owner can read them.
// This is the only place the program writes to disk.
// files: a list of { target, content }. They are saved together or not at
// all. Each one is first written whole under a temporary name in its own
// folder, and only when every one is on disk are they given their real names.
// If a step fails, the steps before it are taken back: a new file is removed
// and a file that --force replaced gets its old content again.
function saveFiles(files, session, options) {
  const stamp = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const jobs = [];
  const leftovers = [];
  const back = [];
  let current = null;
  try {
    files.forEach((file, index) => {
      current = file;
      const landing = guardOutput(file.target, session, files.slice(0, index).map((other) => other.target));
      const temporary = (kind) => path.join(path.dirname(landing), `.guardrail-${stamp}-${index}.${kind}`);
      jobs.push({ file, landing, temp: temporary("tmp"), old: temporary("old") });
    });
    for (const job of jobs) {
      current = job.file;
      fs.writeFileSync(job.temp, job.file.content, { flag: "wx", mode: 0o600 });
      leftovers.push(job.temp);
    }
    for (const job of jobs) {
      current = job.file;
      if (options.force) {
        let replaced = true;
        try {
          fs.renameSync(job.landing, job.old);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          replaced = false;
        }
        if (replaced) back.push(() => fs.renameSync(job.old, job.landing));
      } else {
        // Takes the name only if nothing has it, in one step.
        fs.writeFileSync(job.landing, "", { flag: "wx", mode: 0o600 });
        back.push(() => fs.unlinkSync(job.landing));
      }
      fs.renameSync(job.temp, job.landing);
      if (options.force) back.push(() => fs.unlinkSync(job.landing));
      if (options.force) leftovers.push(job.old);
    }
    // On a disk that ignores letter case where the system does not say so,
    // two names can still be one file. Then one output sits on the other.
    const numbers = jobs.map((job) => fs.statSync(job.landing, { bigint: true }));
    numbers.forEach((a, index) => {
      current = jobs[index].file;
      if (numbers.some((b, other) => other < index && a.ino !== 0n && a.ino === b.ino && a.dev === b.dev)) {
        throw new UsageError(`${show(current.target, 200)} is named for two outputs. Give each output its own name. Nothing was written.`);
      }
    });
  } catch (error) {
    back.reverse().forEach((step) => {
      try {
        step();
      } catch {}
    });
    jobs.forEach((job) => {
      try {
        fs.unlinkSync(job.temp);
      } catch {}
    });
    if (error instanceof UsageError) throw error;
    const name = show(current.target, 200);
    if (error.code === "EEXIST") throw new UsageError(`${name} already exists. Use --force to replace it. Nothing was written.`);
    throw new UsageError(`Could not write ${name}: ${error.code || "unknown error"}. Nothing was written.`);
  }
  // Every file has its real name now. What is left is the temporary names
  // and the old copies of replaced files.
  leftovers.forEach((file) => {
    try {
      fs.unlinkSync(file);
    } catch {}
  });
  files.forEach((file) => session.outputs.push(file.target));
}

// A whole CSV file built by this tool, as text. Every cell goes through the
// safe serializer, which puts a leading apostrophe on formula-like cells.
function csvText(rows) {
  return csv.serialize(rows) + "\r\n";
}

function need(options, key, command) {
  if (options[key] === undefined) throw new UsageError(`${command} needs ${flagFor(key)}. Run "guardrail --help" to see the usage.`);
  return options[key];
}

function oneFile(positional, command, what) {
  if (positional.length === 0) throw new UsageError(`${command} needs ${what}. Run "guardrail --help" to see the usage.`);
  if (positional.length > 1) throw new UsageError(`${command} takes one file, ${what}. The rest go after their options, such as --data.`);
  return positional[0];
}

function formatOf(options) {
  if (options.format === undefined) return "text";
  const format = String(options.format).toLowerCase();
  if (format === "md") return "markdown";
  if (format !== "markdown" && format !== "text") throw new UsageError("--format takes markdown or text.");
  if (options.json && format === "markdown") throw new UsageError("Use --json or --format markdown, not both.");
  return format;
}

// The time now, from the clock the caller gave or the machine's own.
function timeNow(session) {
  const now = session.now ? session.now() : new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new UsageError("The clock did not give a time.");
  return now;
}

// Whether the approval in the plan can still be used: its age against the
// limit in the rules, and the data file against the one it was approved on.
// records: how many records the approved rows touch. Over the limit in the
// rules, the plan also needs two approvers.
function approvalFor(plan, data, rules, session, records) {
  const changes = plan.plan.changes;
  const approval = planFile.approvalOf(changes, timeNow(session).getTime(), rules.maxPlanAgeHours, data.sha256, plan.plan.columns.get("approved_data_sha256") !== -1);
  const approvers = planFile.approversOf(changes, records, rules.secondApproverOverRecords);
  Object.assign(approval, {
    approvedBy: approvers.approvedBy,
    secondApprovedBy: approvers.secondApprovedBy,
    secondApprovedAt: approvers.secondApprovedAt,
    secondRequired: approvers.required,
    recordsTouched: records,
    secondApproverOverRecords: rules.secondApproverOverRecords,
  });
  // A time that is wrong or too old is said first. Then who approved.
  if (approval.ok && !approvers.ok) Object.assign(approval, { ok: false, state: approvers.state, message: approvers.message });
  return approval;
}

// How many records the approved rows of a plan touch, counted as the check
// counts them.
function approvedRecords(plan, table, bound) {
  const changes = plan.plan.changes;
  return changes.some((change) => change.approved) ? check.verify(changes, table, bound, (change) => change.approved).stats.recordsTouched : 0;
}

// A name given with --approver or --second-approver. It is saved in a cell
// of the approved plan, so it must be short plain text with a letter or a
// digit in it, and nothing a spreadsheet would run.
function approverName(value, flag) {
  const name = String(value).replace(/\s+/g, " ").trim();
  if (name === "") throw new UsageError(`${flag} needs a name. A blank name approves nothing.`);
  if (name.length > 100) throw new UsageError(`${flag} takes a name of up to 100 characters.`);
  if (show(name) !== name) throw new UsageError(`${flag} takes plain text. The name holds a character that cannot be printed.`);
  if (planFile.nameKey(name) === "") throw new UsageError(`${flag} needs a name with a letter or a digit in it.`);
  if (csv.safeCell(name) !== name) throw new UsageError(`${flag} takes a name that starts with a letter or a digit.`);
  return name;
}

// The approval as plain data, for --json.
function approvalModel(approval) {
  return {
    state: approval.state,
    ok: approval.ok,
    approved_at: approval.approvedAt,
    age_hours: approval.ageMs === null ? null : Math.round((approval.ageMs / 3600000) * 100) / 100,
    expires_at: approval.expiresAt,
    max_age_hours: approval.maxAgeHours,
    data_sha256: approval.dataSha256,
    data_bound: approval.dataBound,
    message: approval.message,
  };
}

// Who approved, as plain data, for --json. It sits next to "approval", which
// keeps the keys it had before names existed.
function approversModel(approval) {
  return {
    approved_by: approval.approvedBy,
    second_approved_by: approval.secondApprovedBy,
    second_approved_at: approval.secondApprovedAt,
    second_approver_required: approval.secondRequired,
    records_touched_by_approved_rows: approval.recordsTouched,
    second_approver_over_records: approval.secondApproverOverRecords,
  };
}

// The result of a check as plain data, for --json.
function modelOf(outcome, plan, data, rules, approval, bound) {
  const stats = outcome.stats;
  // Only a plan that names an agent gets the key, so the output for every
  // other plan has the keys it had before agents existed.
  const agent = bound && bound.agent.name !== null ? { agent: { name: bound.agent.name, has_section: bound.agent.section !== null } } : {};
  return {
    ...agent,
    ok: stats.violations === 0,
    plan: { file: plan.name, sha256: plan.sha256, rows: stats.planRows },
    data: { file: data.name, sha256: data.sha256, records: stats.records },
    rules: rules ? { file: rules.name, sha256: rules.sha256 } : null,
    summary: {
      rows_checked: stats.checked,
      pass: stats.passing,
      fail: stats.failing,
      violations: stats.violations,
      records_touched: stats.recordsTouched,
      percent_of_records: stats.percent,
      rows_approved: stats.approved,
    },
    approval: approvalModel(approval),
    approvers: approversModel(approval),
    changes_per_field: stats.perField,
    plan_violations: outcome.planViolations,
    rows: outcome.results.map((result) => ({
      plan_row: result.change.row,
      record_id: result.change.recordId,
      field: result.change.field,
      old_value: result.change.oldValue,
      new_value: result.change.newValue,
      written_value: result.written,
      reason: result.change.reason,
      approved: result.change.approved,
      checked: result.inScope,
      ok: result.violations.length === 0,
      violations: result.violations,
    })),
  };
}

function checkCommand(positional, options, io) {
  const planName = oneFile(positional, "check", "the plan file");
  const format = formatOf(options);
  const rulesName = need(options, "rules", "check");
  const dataName = need(options, "data", "check");
  const plan = loadPlan(planName, io);
  const rules = loadRules(rulesName, io);
  const data = loadData(dataName, io);
  const bound = bindRules(rules.rules, data, plan);
  // With a receipts folder, the limits across runs are counted as apply
  // counts them. Without one they are not checked, and the run says so.
  let ledger = null;
  if (options.receiptsFolder !== undefined) {
    ledger = loadLedger(options.receiptsFolder, io);
    bound.daily = ledger.problems.length > 0 ? { broken: breakText(ledger), limits: [] } : dailyFor(bound, ledger, timeNow(io).getTime());
  }
  const outcome = check.verify(plan.plan.changes, data.table, bound, options.approvedOnly ? (change) => change.approved : () => true);
  const stats = outcome.stats;
  const unchecked = ledger === null && needsLedger(bound);
  const approval = approvalFor(plan, data, rules.rules, io, options.approvedOnly ? stats.recordsTouched : approvedRecords(plan, data.table, bound));
  // With --approved-only the check answers what apply would, so an approval
  // that apply would refuse fails it. Without it, the age is only reported.
  const stopped = options.approvedOnly && !approval.ok;
  const code = stats.violations === 0 && !stopped ? 0 : 1;
  if (options.json) {
    const model = modelOf(outcome, plan, data, rules, approval, bound);
    if (ledger !== null || unchecked) model.records_per_day = { checked: ledger !== null, limits: ledger === null ? [] : dailyModel(bound.daily, stats.recordsTouched) };
    io.out(safeJson(Object.assign(model, { ok: model.ok && !stopped })));
    return code;
  }
  let note = "";
  if (options.approvedOnly) note = `Only the ${plural(stats.checked, "approved row was", "approved rows were")} checked, as apply does.`;
  else if (stats.approved > 0) note = `${plural(stats.approved, "row is", "rows are")} already marked approved in this file. This tool cannot tell who typed that.`;
  const names = { plan: planName, data: dataName, rules: rulesName, agent: agentLine(bound) };
  const approvalNote = render.approvalLine(approval);
  // What was counted across runs, or that it was not.
  const extra = ledger !== null ? dailyLines(bound.daily, stats.recordsTouched) : [];
  if (unchecked) extra.push("Not checked: max_records_per_day. It is counted from past receipts, so give --receipts-folder to check it. apply refuses to run without the folder.");
  (format === "markdown" ? render.checkMarkdown(outcome, names, note, approvalNote, extra) : render.checkText(outcome, names, note, approvalNote, extra)).forEach((line) => io.out(line));
  return code;
}

function preview(positional, options, io) {
  const planName = oneFile(positional, "preview", "the plan file");
  const format = formatOf(options);
  const dataName = need(options, "data", "preview");
  if (options.rules === undefined && options.id === undefined) throw new UsageError("preview needs --rules, or --id with the name of the ID column.");
  if (options.rules !== undefined && options.id !== undefined) throw new UsageError("Use --rules or --id, not both. A rules file already names the ID column.");
  const plan = loadPlan(planName, io);
  const rules = options.rules === undefined ? null : loadRules(options.rules, io);
  const data = loadData(dataName, io);
  const used = rules ? rules.rules : rulesFile.bare(String(options.id));
  const bound = bindRules(used, data, plan);
  let labelCol = -1;
  if (options.label !== undefined) {
    labelCol = check.findColumn(data.table.headers, options.label);
    if (labelCol === -1) throw new UsageError(`--label names the column ${show(options.label, 60)}, which is not in the data file.`);
  }
  const outcome = check.verify(plan.plan.changes, data.table, bound, () => true);
  const approval = approvalFor(plan, data, used, io, approvedRecords(plan, data.table, bound));
  if (options.json) {
    io.out(safeJson(modelOf(outcome, plan, data, rules, approval, bound)));
    return 0;
  }
  const label = (rowIndex) => (labelCol === -1 ? "" : data.table.rows[rowIndex][labelCol]);
  const names = { plan: planName, data: dataName, rules: options.rules, agent: agentLine(bound) };
  const approvalNote = render.approvalLine(approval);
  (format === "markdown" ? render.previewMarkdown(outcome, names, label, approvalNote) : render.previewText(outcome, names, label, approvalNote)).forEach((line) => io.out(line));
  return 0;
}

// A list typed as "a,b,c". Blank entries are dropped.
function listOf(value, flag) {
  const items = String(value)
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  if (items.length === 0) throw new UsageError(`${flag} needs at least one name.`);
  return items;
}

function approve(positional, options, io) {
  const planName = oneFile(positional, "approve", "the plan file");
  const outName = need(options, "out", "approve");
  if (!/\.csv$/i.test(outName)) throw new UsageError("The approved plan is a CSV file. Give --out a name that ends in .csv.");
  const picked = options.fields !== undefined || options.records !== undefined;
  if (options.secondApprover !== undefined) return approveSecond(planName, outName, options, io);
  const approver = options.approver === undefined ? "" : approverName(options.approver, "--approver");
  if (!options.all && !picked) throw new UsageError("Say what to approve: --all, --fields a,b or --records id1,id2.");
  if (options.all && picked) throw new UsageError("Use --all, or pick rows with --fields and --records, not both.");
  if ((options.rules === undefined) !== (options.data === undefined)) throw new UsageError("To check rows before approving them, give both --rules and --data.");

  const plan = loadPlan(planName, io);
  const changes = plan.plan.changes;
  const lower = (text) => text.toLowerCase();
  let selected = () => true;
  if (picked) {
    const fields = options.fields === undefined ? null : listOf(options.fields, "--fields");
    const records = options.records === undefined ? null : listOf(options.records, "--records");
    // A name that matches no row of the plan is a typing mistake, not a no-op.
    if (fields) {
      const known = new Set(changes.map((change) => lower(change.field)));
      const unknown = fields.find((field) => !known.has(lower(field)));
      if (unknown !== undefined) throw new UsageError(`--fields names ${show(unknown, 60)}, and no row of the plan changes that field.`);
    }
    if (records) {
      const known = new Set(changes.map((change) => change.recordId));
      const unknown = records.find((record) => !known.has(record));
      if (unknown !== undefined) throw new UsageError(`--records names ${show(unknown, 60)}, and no row of the plan changes that record.`);
    }
    const fieldSet = fields && new Set(fields.map(lower));
    const recordSet = records && new Set(records);
    selected = (change) => (!fieldSet || fieldSet.has(lower(change.field))) && (!recordSet || recordSet.has(change.recordId));
  }

  let failed = [];
  const blocked = new Set();
  // The approval is stamped with the time and, when the rows were checked
  // against a data file, with the SHA-256 of that file.
  const stamp = { at: timeNow(io).toISOString(), dataSha: "", by: approver };
  let maxAgeHours;
  // Set when the rows were checked and they touch more records than one
  // approver may approve.
  let twoNeeded = null;
  if (options.rules !== undefined) {
    const rules = loadRules(options.rules, io);
    const data = loadData(options.data, io);
    stamp.dataSha = data.sha256;
    maxAgeHours = rules.rules.maxPlanAgeHours;
    const outcome = check.verify(changes, data.table, bindRules(rules.rules, data, plan), selected);
    if (outcome.planViolations.length > 0) {
      outcome.planViolations.forEach((violation) => io.out(`Whole plan: ${violation.code}. ${show(violation.message, 400)}`));
      io.out("Nothing was approved and nothing was written.");
      return 1;
    }
    failed = outcome.results.filter((result) => result.inScope && result.violations.length > 0);
    failed.forEach((result) => blocked.add(result.change));
    const over = rules.rules.secondApproverOverRecords;
    const touched = new Set(outcome.results.filter((result) => result.inScope && result.violations.length === 0).map((result) => result.rowIndex)).size;
    if (over !== null && touched > over) twoNeeded = { touched, over };
  }

  const approved = changes.filter((change) => selected(change) && !blocked.has(change));
  if (approved.length === 0) {
    io.out(blocked.size > 0 ? "Every row that was picked fails the check, so nothing was approved and nothing was written." : "No row of the plan was picked, so nothing was written.");
    return 1;
  }
  checkOutputs([outName], io, options);
  const keep = new Set(approved);
  const text = csvText(planFile.withApproval(plan.plan, (change) => keep.has(change), stamp));
  const sha = hash.sha256(Buffer.from(text, "utf8"));
  saveFiles([{ target: outName, content: text }], io, options);

  io.out(`Approved: ${count(approved.length)} of ${plural(changes.length, "row", "rows")}`);
  if (failed.length > 0) {
    io.out(`Not approved because they fail the check: ${count(failed.length)}`);
    failed.forEach((result) => {
      io.out(`  Row ${result.change.row}  ${show(result.change.recordId, 40)}  ${show(result.change.field, 40)}  ${result.violations.map((violation) => violation.code).join(", ")}`);
    });
  }
  io.out(`Saved: ${show(outName, 200)}`);
  io.out(`SHA-256: ${sha}`);
  io.out(`Approved at: ${stamp.at}`);
  if (approver !== "") io.out(`Approved by: ${approver}`);
  const agent = planFile.agentOf(changes);
  if (agent.name !== null) io.out(`Agent named in the plan: ${show(agent.name, 100)}. That is text in the file, not proof of which program wrote it.`);
  if (stamp.dataSha !== "") io.out(`Approved against data SHA-256: ${stamp.dataSha}`);
  if (maxAgeHours === undefined) io.out(`apply refuses this file once the approval is older than "max_plan_age_hours" in the rules, ${planFile.hoursText(rulesFile.DEFAULT_MAX_AGE_HOURS)} unless the rules say otherwise.`);
  else if (maxAgeHours === null) io.out('The rules turn the age limit off, so this approval does not expire.');
  else io.out(`apply refuses this file after ${new Date(Date.parse(stamp.at) + maxAgeHours * 3600000).toISOString()}, ${planFile.hoursText(maxAgeHours)} from the approval.`);
  if (stamp.dataSha !== "") io.out("apply also refuses it if the data file is no longer the one it was approved against.");
  else {
    const was = changes.some((change) => change.approved && change.approvedDataSha !== "" && change.approvedDataSha !== planFile.NOT_BOUND);
    io.out(
      `Not bound to a data file: ${was ? "the plan named one before, and this approval does not" : "no --data was given"}. apply will take any data file that passes the check. To bind it, run approve with --rules and --data.`
    );
  }
  if (twoNeeded !== null) {
    io.out(
      `Two approvers needed: the approved rows touch ${plural(twoNeeded.touched, "record", "records")}, and the rules ask for a second approver above ${count(twoNeeded.over)}. ` +
        (approver === "" ? "This approval names no one, so run approve again with --approver first. Then a second person" : "apply refuses this file until a second person") +
        ` runs: guardrail approve ${show(outName, 200)} --second-approver <their name> --out <file>`
    );
    io.out("The plan file itself was not changed. The second approval saves a new file with a new hash, and that is the hash to pass to apply with --plan-sha256.");
  } else io.out("The plan file itself was not changed. To apply exactly this file, pass that hash to apply with --plan-sha256.");
  return failed.length > 0 ? 1 : 0;
}

// Adds a second approval to a plan that is already approved. It does not pick
// rows: the rows the first approver picked are the ones it signs.
function approveSecond(planName, outName, options, io) {
  ["all", "fields", "records", "approver"].forEach((key) => {
    if (options[key] !== undefined) throw new UsageError(`--second-approver adds to an approval that is already there, so it does not take ${flagFor(key)}.`);
  });
  if ((options.rules === undefined) !== (options.data === undefined)) throw new UsageError("To check rows before approving them, give both --rules and --data.");
  const name = approverName(options.secondApprover, "--second-approver");
  const plan = loadPlan(planName, io);
  const changes = plan.plan.changes;
  const approved = changes.filter((change) => change.approved);
  const refuse = (message) => {
    io.out(`Refused: ${show(message, 600)} Nothing was written.`);
    return 1;
  };
  if (approved.length === 0) return refuse('No row of this file is approved, so there is nothing to approve a second time. Run "guardrail approve" with --approver first, then give its output to --second-approver.');
  const unnamed = approved.find((change) => planFile.nameKey(change.approvedBy) === "" || planFile.readTime(change.approvedAt) === null);
  if (unnamed) return refuse(`Plan row ${unnamed.row} is approved but names no approver, or has no approval time as approve writes it. Run "guardrail approve" with --approver first.`);
  const firsts = new Set(approved.map((change) => planFile.nameKey(change.approvedBy)));
  if (firsts.size > 1) return refuse('The approved rows do not agree on who approved them. Run "guardrail approve" with --approver again.');
  if (firsts.has(planFile.nameKey(name))) return refuse(`The first approval already names "${approved[0].approvedBy.slice(0, 80)}". A second approver is a different person. One name twice is one approver.`);

  const stamp = { by: name, at: timeNow(io).toISOString() };
  let maxAgeHours;
  if (options.rules !== undefined) {
    const rules = loadRules(options.rules, io);
    const data = loadData(options.data, io);
    maxAgeHours = rules.rules.maxPlanAgeHours;
    const outcome = check.verify(changes, data.table, bindRules(rules.rules, data, plan), (change) => change.approved);
    // The first approval must still be good: not too old, and for this data file.
    const first = planFile.approvalOf(changes, Date.parse(stamp.at), maxAgeHours, data.sha256, plan.plan.columns.get("approved_data_sha256") !== -1);
    if (!first.ok) return refuse(first.message);
    if (outcome.stats.violations > 0) {
      render.checkText(outcome, { plan: planName, data: options.data, rules: options.rules }, `Only the ${plural(outcome.stats.checked, "approved row was", "approved rows were")} checked.`, "").forEach((line) => io.out(line));
      return refuse("An approved row fails the check, so the plan was not approved a second time.");
    }
  }
  checkOutputs([outName], io, options);
  const text = csvText(planFile.withSecondApproval(plan.plan, stamp));
  const sha = hash.sha256(Buffer.from(text, "utf8"));
  saveFiles([{ target: outName, content: text }], io, options);

  const firstAt = approved.map((change) => change.approvedAt).sort()[0];
  io.out(`Second approval: ${count(approved.length)} of ${plural(changes.length, "row", "rows")}, the rows ${show(approved[0].approvedBy, 100)} approved`);
  io.out(`Saved: ${show(outName, 200)}`);
  io.out(`SHA-256: ${sha}`);
  io.out(`First approval: ${show(approved[0].approvedBy, 100)} at ${firstAt}`);
  io.out(`Second approval: ${name} at ${stamp.at}`);
  if (maxAgeHours === undefined) io.out(`apply counts the age limit from the first approval: "max_plan_age_hours" in the rules, ${planFile.hoursText(rulesFile.DEFAULT_MAX_AGE_HOURS)} unless the rules say otherwise.`);
  else if (maxAgeHours === null) io.out("The rules turn the age limit off, so these approvals do not expire.");
  else io.out(`apply refuses this file after ${new Date(Date.parse(firstAt) + maxAgeHours * 3600000).toISOString()}, ${planFile.hoursText(maxAgeHours)} from the first approval.`);
  io.out("The names are text in the file. This tool cannot tell who typed them.");
  io.out("The file that was read was not changed. To apply exactly this file, pass that hash to apply with --plan-sha256.");
  return 0;
}

// Runs apply and gives the receipts folder back when it is done, however it ends.
function apply(positional, options, io) {
  const held = { release: null };
  try {
    return applyRun(positional, options, io, held);
  } finally {
    if (held.release !== null) held.release();
  }
}

// held: where the lock on the receipts folder is kept, for apply to release.
function applyRun(positional, options, io, held) {
  const planName = oneFile(positional, "apply", "the plan file");
  const rulesName = need(options, "rules", "apply");
  const dataName = need(options, "data", "apply");
  if (options.receipt !== undefined && options.receiptsFolder !== undefined) {
    throw new UsageError("Use --receipt or --receipts-folder, not both. With --receipts-folder the receipt is saved in that folder under a name the tool picks.");
  }
  if (!options.dryRun) {
    need(options, "out", "apply");
    if (options.receiptsFolder === undefined) need(options, "receipt", "apply");
  }
  if (options.planSha !== undefined && !hash.isSha256(String(options.planSha).toLowerCase())) {
    throw new UsageError("--plan-sha256 takes the 64 character SHA-256 that approve printed.");
  }
  const plan = loadPlan(planName, io);
  const rules = loadRules(rulesName, io);
  const data = loadData(dataName, io);
  const bound = bindRules(rules.rules, data, plan);
  const table = data.table;
  const say = options.json ? () => {} : io.out;
  const ranAt = timeNow(io);

  if (options.planSha !== undefined && String(options.planSha).toLowerCase() !== plan.sha256) {
    io.out(options.json ? safeJson({ ok: false, refused: "plan_changed", plan_sha256: plan.sha256 }) : `Refused: ${show(planName, 200)} is not the file that was approved. Its SHA-256 is ${plan.sha256}. Nothing was written.`);
    return 1;
  }

  // A limit across runs is counted from the receipts of past runs, so the
  // folder that holds them has to be named. A folder whose receipts do not
  // form a whole chain is refused: what it says about the past is in doubt.
  let ledger = null;
  if (options.receiptsFolder !== undefined) {
    needFolder(options.receiptsFolder);
    // The folder is locked from before the receipts are counted until the
    // new receipt is saved, so two runs at the same moment cannot both count
    // the same receipts and both fit under a limit. A dry run writes nothing
    // and takes no lock.
    if (!options.dryRun) {
      held.release = lockFolder(options.receiptsFolder, io);
      if (held.release === null) {
        const lockFile = path.join(options.receiptsFolder, LOCK_NAME);
        const message = `the receipts folder ${show(options.receiptsFolder, 200)} is locked by another run of apply. Wait for that run to end and run apply again. If no run is going, a run was stopped before it could remove its lock file: delete ${show(lockFile, 200)} and run apply again.`;
        io.out(options.json ? safeJson({ ok: false, refused: "receipts_folder_locked", message: message[0].toUpperCase() + message.slice(1), lock_file: lockFile }) : `Refused: ${message} Nothing was written.`);
        return 1;
      }
    }
    ledger = loadLedger(options.receiptsFolder, io);
    // A file saved into the receipts folder under a name ending in .json
    // would be read as a broken receipt by every later run.
    if (options.out !== undefined && insideFolder(options.out, options.receiptsFolder, io)) {
      // Onto a receipt that was just read: said as for any file being read.
      guardOutput(options.out, io);
      throw new UsageError(`${show(options.out, 200)} is inside the receipts folder. The folder holds receipts only, and a file saved there can break it. Give --out a place outside the folder. Nothing was written.`);
    }
    // One more receipt would take the folder past what any command reads.
    if (ledger.full) {
      throw new UsageError(`${show(options.receiptsFolder, 200)} holds ${plural(ledger.files, "receipt", "receipts")}, the most a receipts folder may hold. Start a new receipts folder and keep this one. Nothing was written.`);
    }
    if (ledger.problems.length > 0) {
      const message = breakText(ledger);
      io.out(options.json ? safeJson({ ok: false, refused: "receipts_chain_broken", message, problems: ledger.problems }) : `Refused: ${message} Nothing was written.`);
      return 1;
    }
    bound.daily = dailyFor(bound, ledger, ranAt.getTime());
  } else if (needsLedger(bound)) {
    throw new UsageError('The rules set "max_records_per_day", which is counted from the receipts of past runs. Name the folder that holds them with --receipts-folder. Nothing was written.');
  }

  const outcome = check.verify(plan.plan.changes, table, bound, (change) => change.approved);
  const stats = outcome.stats;
  if (stats.checked === 0) {
    io.out(options.json ? safeJson({ ok: false, refused: "nothing_approved" }) : 'Refused: no row of the plan is approved. Run "guardrail approve" first. Nothing was written.');
    return 1;
  }
  // An approval is good for a limited time, and only for the data file it was
  // given on. An old one is refused before anything else is looked at.
  const approval = approvalFor(plan, data, rules.rules, io, stats.recordsTouched);
  if (!approval.ok) {
    const code = APPROVAL_REFUSALS[approval.state];
    io.out(options.json ? safeJson(Object.assign({ ok: false, refused: code }, approvalModel(approval), { ok: false, approvers: approversModel(approval) })) : `Refused: ${show(approval.message, 600)} Nothing was written.`);
    return 1;
  }
  if (stats.violations > 0) {
    if (options.json) io.out(safeJson(Object.assign(modelOf(outcome, plan, data, rules, approval, bound), { refused: "violations" })));
    else {
      const note = `Only the ${plural(stats.checked, "approved row was", "approved rows were")} checked.`;
      render.checkText(outcome, { plan: planName, data: dataName, rules: rulesName, agent: agentLine(bound) }, note, "").forEach((line) => io.out(line));
      // The limits of one plan keep the line they always had.
      const acrossRuns = stats.failing === 0 && outcome.planViolations.every((violation) => !["too_many_changes", "too_many_records", "too_large_share"].includes(violation.code));
      io.out(acrossRuns ? "Refused: the plan as a whole fails the check. Nothing was written." : "Refused: an approved row fails the check. Nothing was written.");
    }
    return 1;
  }

  // In a receipts folder the tool picks the name: the time of the run and
  // the start of the plan's hash. A receipt there is never replaced.
  const receiptName = ledger === null ? options.receipt : path.join(options.receiptsFolder, `receipt-${ranAt.toISOString().replace(/[-:.]/g, "")}-${plan.sha256.slice(0, 8)}.json`);
  if (!options.dryRun && ledger !== null) {
    let taken = true;
    try {
      fs.lstatSync(receiptName);
    } catch {
      taken = false;
    }
    if (taken) throw new UsageError(`${show(receiptName, 200)} already exists. A receipt in a receipts folder is never replaced, with --force or without. Run apply again. Nothing was written.`);
  }
  if (!options.dryRun) checkOutputs([options.out, receiptName], io, options, ledger === null ? undefined : receiptName);
  // A dry run says what would be written, so it refuses what a real run would.
  else [options.out].concat(ledger === null ? [receiptName] : []).filter((target) => target !== undefined).forEach((target) => guardReceipts(target, io));
  const agentName = bound.agent.name;
  const daily = ledger === null ? null : bound.daily;

  // Only the cells the plan names are replaced. Every other byte of the file
  // is copied as it is, so undo can give back the original file exactly.
  const applied = outcome.results.filter((result) => result.inScope);
  const edits = applied.map((result) => {
    const span = cells.spanOf(table, result.rowIndex, result.col);
    const oldRaw = data.text.slice(span.start, span.end);
    return { result, start: span.start, end: span.end, oldRaw, raw: cells.encode(result.change.newValue, table.delimiter, oldRaw.startsWith('"')) };
  });
  const newText = cells.splice(data.text, edits);
  // Read the result back before saving it. If one cell does not hold what
  // was meant, or a row appeared or went missing, nothing is written.
  const after = newText === null ? { ok: false } : cells.parse(newText, { maxRows: MAX_ROWS });
  const sound =
    after.ok &&
    after.rows.length === table.rows.length &&
    after.headers.length === table.headers.length &&
    edits.every((edit) => after.rows[edit.result.rowIndex][edit.result.col] === edit.result.written);
  if (!sound) throw new UsageError("The changed file did not read back as planned. Nothing was written. Please report this with a small made-up file that shows it.");

  const changes = edits.map((edit) => ({
    plan_row: edit.result.change.row,
    record_id: table.rows[edit.result.rowIndex][bound.idCol].trim(),
    field: table.headers[edit.result.col],
    old_value: edit.result.current,
    old_raw: edit.oldRaw,
    new_value: edit.result.change.newValue,
    written_value: edit.result.written,
    reason: edit.result.change.reason,
  }));
  const skipped = outcome.results
    .filter((result) => !result.inScope)
    .map((result) => ({ plan_row: result.change.row, record_id: result.change.recordId, field: result.change.field, why: "not approved" }));
  const neutralized = applied.filter((result) => result.written !== result.change.newValue).length;
  const outBytes = Buffer.from(newText, "utf8");
  const outSha = hash.sha256(outBytes);

  if (options.dryRun) {
    if (options.json) {
      io.out(
        safeJson({
          ok: true,
          dry_run: true,
          changes,
          skipped,
          records_touched: stats.recordsTouched,
          output_sha256: outSha,
          approval: approvalModel(approval),
          approvers: approversModel(approval),
          ...(agentName !== null ? { agent: agentName } : {}),
          ...(daily !== null ? { records_per_day: dailyModel(daily, stats.recordsTouched) } : {}),
        })
      );
      return 0;
    }
    say(render.approvalLine(approval));
    if (agentName !== null) say(agentLine(bound));
    if (daily !== null) dailyLines(daily, stats.recordsTouched).forEach((line) => say(line));
    say(`Dry run. Would apply ${plural(changes.length, "change", "changes")} to ${plural(stats.recordsTouched, "record", "records")}:`);
    changes.forEach((change) => say(`  Row ${change.plan_row}  ${show(change.record_id, 40)}  ${show(change.field, 40)}: "${show(change.old_value, 60)}" -> "${show(change.written_value, 60)}"`));
    say(`Would skip ${plural(skipped.length, "row", "rows")} that ${skipped.length === 1 ? "is" : "are"} not approved.`);
    say("Nothing was written.");
    return 0;
  }

  const receipt = receiptFile.build({
    toolVersion: version,
    appliedAt: ranAt.toISOString(),
    approvedAt: approval.approvedAt,
    approvedBy: approval.approvedBy,
    secondApprovedBy: approval.secondApprovedBy,
    secondApprovedAt: approval.secondApprovedAt,
    agent: agentName,
    previousReceiptSha256: ledger === null ? null : ledger.next,
    idColumn: table.headers[bound.idCol],
    data: { file: data.name, sha256: data.sha256, records: table.rows.length },
    plan: { file: plan.name, sha256: plan.sha256, rows: plan.plan.changes.length },
    rules: { file: rules.name, sha256: rules.sha256 },
    output: { file: path.basename(options.out), sha256: outSha },
    changes,
    skipped,
  });
  const receiptBytes = Buffer.from(safeJson(receipt) + "\n", "utf8");
  const receiptSha = hash.sha256(receiptBytes);
  saveFiles(
    [
      { target: options.out, content: outBytes },
      { target: receiptName, content: receiptBytes },
    ],
    io,
    options
  );

  if (options.json) {
    io.out(
      safeJson({
        ok: true,
        applied: changes.length,
        skipped: skipped.length,
        records_touched: stats.recordsTouched,
        data_sha256: data.sha256,
        plan_sha256: plan.sha256,
        output_sha256: outSha,
        approval: approvalModel(approval),
        approvers: approversModel(approval),
        ...(agentName !== null ? { agent: agentName } : {}),
        ...(ledger !== null ? { receipt: { file: receiptName, sha256: receiptSha, previous_receipt_sha256: ledger.next } } : {}),
        ...(daily !== null ? { records_per_day: dailyModel(daily, stats.recordsTouched) } : {}),
      })
    );
    return 0;
  }
  say(render.approvalLine(approval));
  if (agentName !== null) say(agentLine(bound));
  say(`Applied: ${plural(changes.length, "change", "changes")} to ${plural(stats.recordsTouched, "record", "records")}`);
  say(`Skipped: ${plural(skipped.length, "row", "rows")} not approved`);
  if (neutralized > 0) say(`Made safe: ${plural(neutralized, "new value", "new values")} looked like a spreadsheet formula and got a leading '. The receipt holds both forms.`);
  say(`Saved: ${show(options.out, 200)}`);
  say(`Receipt: ${show(receiptName, 200)}`);
  if (ledger !== null) {
    say(`Receipt SHA-256: ${receiptSha}`);
    say(`Receipt before it: ${ledger.next === receiptFile.FIRST ? "none, this is the first in the folder" : ledger.next}`);
    dailyLines(daily, stats.recordsTouched).forEach((line) => say(line));
    say(`Note the receipt SHA-256 where an agent cannot write. "guardrail verify-chain ${show(options.receiptsFolder, 200)} --head <that hash>" then shows whether this receipt and the ones before it are still there, unchanged.`);
  }
  say(`Original data SHA-256: ${data.sha256}`);
  say(`Changed data SHA-256:  ${outSha}`);
  say(`The original file was not changed. To reverse this run: guardrail undo ${show(receiptName, 200)} --data ${show(options.out, 200)} --out <restored.csv>`);
  return 0;
}

function undo(positional, options, io) {
  const receiptName = oneFile(positional, "undo", "the receipt file");
  const dataName = need(options, "data", "undo");
  const outName = need(options, "out", "undo");
  const loaded = loadReceipt(receiptName, io);
  const receipt = loaded.receipt;
  // The folder of a receipt that names the one before it is a receipts
  // folder, whatever the two are called. Any other receipts folder is known
  // by what it holds, here and in checkOutputs.
  guardOutput(outName, io);
  guardReceipts(outName, io, Object.hasOwn(receipt, "previous_receipt_sha256") ? path.dirname(receiptName) : undefined);
  const data = loadData(dataName, io);
  const table = data.table;
  const refuse = (code, message) => {
    io.out(options.json ? safeJson({ ok: false, refused: code, message }) : `Refused: ${message} Nothing was written.`);
    return 1;
  };

  const unchanged = data.sha256 === receipt.output.sha256;
  if (!unchanged && !options.allowChanged) {
    return refuse(
      "data_changed",
      `${show(dataName, 200)} is not the file this receipt was written for. The receipt expects SHA-256 ${receipt.output.sha256} and the file has ${data.sha256}. If the file was edited after the run, --allow-changed restores the cells that still hold what the run wrote.`
    );
  }
  const idCol = check.findColumn(table.headers, receipt.id_column);
  if (idCol === -1) return refuse("no_id_column", `The data file has no column named "${show(receipt.id_column, 60)}", the ID column in the receipt.`);

  const ids = check.indexIds(table, idCol);
  const seen = new Set();
  const edits = [];
  const skipped = [];
  let reEncoded = 0;
  for (const change of receipt.changes) {
    const col = check.findColumn(table.headers, change.field);
    const at = ids.find(change.record_id.trim());
    let problem = "";
    if (at === undefined) problem = "the record is not in the data file";
    else if (at === -1) problem = "the record is on more than one row of the data file";
    else if (col === -1) problem = "the field is not in the data file";
    else if (col === idCol) problem = "the receipt names the ID column, which this tool never changes";
    else if (cells.spanOf(table, at, col) === null) problem = "that row ends before this column";
    else if (seen.has(at + ":" + col)) problem = "the receipt names this cell twice";
    else if (table.rows[at][col] !== change.written_value) problem = `the cell now holds "${show(table.rows[at][col], 60)}", not what the run wrote`;
    if (problem !== "") {
      skipped.push({ plan_row: change.plan_row, record_id: change.record_id, field: change.field, why: problem });
      continue;
    }
    seen.add(at + ":" + col);
    const span = cells.spanOf(table, at, col);
    // The original text of the cell goes back as it was, but only when it
    // really is one cell holding the old value and nothing a spreadsheet
    // would run. Anything else is written the safe way.
    const exact = cells.readSingle(change.old_raw, table.delimiter) === change.old_value && csv.safeCell(change.old_value) === change.old_value;
    const raw = exact ? change.old_raw : cells.encode(change.old_value, table.delimiter, change.old_raw.startsWith('"'));
    if (raw !== change.old_raw) reEncoded++;
    edits.push({ start: span.start, end: span.end, raw, at, col, value: exact ? change.old_value : csv.safeCell(change.old_value) });
  }

  // When the file is the one the run wrote, every change must fit it. One
  // that does not means the receipt is not the record of that run.
  if (unchanged && skipped.length > 0) {
    const first = skipped[0];
    return refuse("receipt_mismatch", `The receipt does not fit the data file. For record "${show(first.record_id, 40)}", field "${show(first.field, 40)}": ${first.why}.`);
  }
  if (edits.length === 0) return refuse("nothing_to_restore", "No change in the receipt can be reversed in this file.");

  const restored = cells.splice(data.text, edits);
  const after = restored === null ? { ok: false } : cells.parse(restored, { maxRows: MAX_ROWS });
  const sound = after.ok && after.rows.length === table.rows.length && edits.every((edit) => after.rows[edit.at][edit.col] === edit.value);
  if (!sound) throw new UsageError("The restored file did not read back as planned. Nothing was written. Please report this with a small made-up file that shows it.");

  checkOutputs([outName], io, options);
  const bytes = Buffer.from(restored, "utf8");
  const sha = hash.sha256(bytes);
  saveFiles([{ target: outName, content: bytes }], io, options);
  const identical = sha === receipt.data.sha256;
  const code = skipped.length > 0 ? 1 : 0;

  if (options.json) {
    io.out(safeJson({ ok: code === 0, restored: edits.length, skipped, made_safe: reEncoded, restored_sha256: sha, original_sha256: receipt.data.sha256, identical_to_original: identical }));
    return code;
  }
  io.out(`Restored: ${count(edits.length)} of ${plural(receipt.changes.length, "change", "changes")}`);
  if (skipped.length > 0) {
    io.out(`Left alone: ${count(skipped.length)}`);
    skipped.forEach((row) => io.out(`  Plan row ${row.plan_row}  ${show(row.record_id, 40)}  ${show(row.field, 40)}: ${row.why}`));
  }
  if (reEncoded > 0) io.out(`Made safe: ${plural(reEncoded, "restored value was", "restored values were")} not put back character for character, because the old value looked like a spreadsheet formula or the receipt's copy of the cell did not match it.`);
  io.out(`Saved: ${show(outName, 200)}`);
  io.out(`Restored SHA-256: ${sha}`);
  io.out(identical ? "This is byte for byte the original export named in the receipt." : `This is not byte for byte the original export. The receipt names SHA-256 ${receipt.data.sha256}.`);
  return code;
}

// Walks a receipts folder and reports the first receipt that does not fit
// the one before it. It reads the folder and writes nothing.
function verifyChain(positional, options, io) {
  const folder = oneFile(positional, "verify-chain", "the receipts folder");
  let wanted = null;
  if (options.head !== undefined) {
    wanted = String(options.head).trim().toLowerCase();
    if (!hash.isSha256(wanted)) throw new UsageError("--head takes the 64 character SHA-256 of a receipt, as apply printed it.");
  }
  const ledger = loadLedger(folder, io);
  const head = ledger.head;
  // Where the receipt with the wanted hash sits, counted back from the newest.
  let noted = null;
  if (wanted !== null && ledger.problems.length === 0) {
    const at = ledger.entries.findIndex((entry) => entry.sha256 === wanted);
    if (at !== -1) {
      const entry = ledger.entries[at];
      let behind = 0;
      // From the newest back to the noted receipt, one link at a time.
      for (let cursor = head; cursor && cursor !== entry; behind++) cursor = ledger.entries.find((other) => other.sha256 === cursor.previous);
      noted = { file: entry.name, chained: entry.chained, receipts_after_it: entry.chained ? behind : null };
    }
  }
  const missing = wanted !== null && ledger.problems.length === 0 && noted === null;
  const ok = ledger.problems.length === 0 && !missing;
  if (options.json) {
    io.out(
      safeJson({
        ok,
        folder,
        receipts: ledger.entries.length,
        chained: ledger.chained,
        not_chained: ledger.unchained,
        problems: ledger.problems,
        newest: head ? { file: head.name, sha256: head.sha256, applied_at: head.appliedAt } : null,
        ...(wanted !== null ? { head: { sha256: wanted, found: noted !== null, ...(noted || {}) } } : {}),
      })
    );
    return ok ? 0 : 1;
  }
  io.out(`Receipts folder: ${show(folder, 200)}`);
  io.out(`Receipts: ${count(ledger.entries.length)}`);
  io.out(`Chained: ${count(ledger.chained)}`);
  io.out(`Not chained: ${count(ledger.unchained)}${ledger.unchained > 0 ? " (written before version 0.4.0, or saved with --receipt and moved here). They count for limits and nothing checks them." : ""}`);
  if (ledger.problems.length > 0) {
    const first = ledger.problems[0];
    io.out("");
    io.out(`Result: broken. ${plural(ledger.problems.length, "problem", "problems")}. The first, in the order the receipts were written:`);
    io.out(`  ${show(first.file, 120)}: ${show(first.message, 500)}`);
    io.out("apply refuses this folder. Find out what happened to the receipt first. To go on after that, keep this folder as it is and start a new one.");
    return 1;
  }
  if (ledger.entries.length === 0) {
    io.out("");
    io.out("Result: no receipts in this folder yet, so there is nothing to check.");
    return missing ? notThere(io, wanted) : 0;
  }
  io.out("");
  if (head === null) io.out("Result: no chained receipt yet. The next apply with --receipts-folder starts the chain.");
  else {
    io.out("Result: intact. Each chained receipt names the one before it, back to the first.");
    io.out(`Newest: ${show(head.name, 120)}`);
    io.out(`Newest SHA-256: ${head.sha256}`);
  }
  if (missing) return notThere(io, wanted);
  if (noted !== null && !noted.chained) io.out(`--head: ${show(noted.file, 120)} has that SHA-256 and is unchanged. It is not a chained receipt, so this says nothing about the others.`);
  else if (noted !== null) {
    io.out(
      `--head: ${show(noted.file, 120)} has that SHA-256${noted.receipts_after_it === 0 ? " and is the newest" : `, with ${plural(noted.receipts_after_it, "receipt", "receipts")} written after it`}. It and every chained receipt before it are still here, unchanged since you noted the hash.`
    );
  }
  if (head !== null) {
    io.out(
      "What this shows: no chained receipt before the newest was changed or removed after the next one was written. What it cannot show: that the newest receipts are all still here, or that the newest one was not edited. Someone who can write to this folder can remove the last ones, edit the newest one in place, or write a whole new chain. Note the newest SHA-256 where they cannot write, and check it later with --head."
    );
  }
  return 0;
}

function notThere(io, wanted) {
  io.out(`--head: no receipt in the folder has the SHA-256 ${wanted}. The receipt you noted was removed or changed, or this is not the folder it was saved in.`);
  return 1;
}

function init(positional, options, io) {
  if (positional.length > 0) throw new UsageError("init takes no file. To save the starter files, use --out and --plan-out.");
  const idColumn = options.id === undefined ? "Account ID" : String(options.id).trim();
  if (idColumn === "" || idColumn.length > 500) throw new UsageError("--id needs the name of the ID column.");
  if (options.out !== undefined && !/\.json$/i.test(options.out)) throw new UsageError("The rules file is JSON. Give --out a name that ends in .json.");
  if (options.planOut !== undefined && !/\.csv$/i.test(options.planOut)) throw new UsageError("The plan is a CSV file. Give --plan-out a name that ends in .csv.");
  const starter = rulesFile.starter(idColumn);
  const targets = [options.out, options.planOut].filter((target) => target !== undefined);
  if (targets.length === 0) {
    io.out("Starter rules. Save as rules.json and edit:");
    io.out("");
    starter.trimEnd().split("\n").forEach((line) => io.out(line));
    io.out("");
    io.out("Empty plan. Save as plan.csv and add one row for each cell to change:");
    io.out("");
    io.out(planFile.HEADER);
    io.out("");
    io.out("To save these as files: guardrail init --out rules.json --plan-out plan.csv");
    return 0;
  }
  checkOutputs(targets, io, options);
  const saved = [];
  if (options.out !== undefined) saved.push({ target: options.out, content: starter });
  if (options.planOut !== undefined) saved.push({ target: options.planOut, content: csvText([planFile.COLUMNS]) });
  saveFiles(saved, io, options);
  saved.forEach((file) => io.out(`Saved: ${show(file.target, 200)}`));
  return 0;
}

const COMMANDS = { check: checkCommand, preview, approve, apply, "verify-chain": verifyChain, undo, init };

// argv: the arguments after the program name.
// io: { out(line), err(line), now(), platform }. now is optional and gives the
// time as a Date: for the approval, for its age and for the receipt. platform
// is optional and names the system, as process.platform does: it decides
// whether file names ignore letter case. maxReceipts is optional and gives
// the most receipts a folder may hold, 10,000 without it. Tests pass their own.
// Returns the exit code.
function run(argv, io) {
  const session = { out: io.out, err: io.err, now: io.now, platform: io.platform, maxReceipts: io.maxReceipts, inputs: [], outputs: [] };
  try {
    const { options, positional } = parseArgs(argv);
    if (options.version) {
      io.out(version);
      return 0;
    }
    if (options.help || positional.length === 0) {
      io.out(HELP);
      return options.help ? 0 : 2;
    }
    const command = positional.shift();
    if (!Object.hasOwn(COMMANDS, command)) {
      throw new UsageError(`Unknown command ${show(command, 40)}. The commands are ${Object.keys(COMMANDS).join(", ")}.`);
    }
    Object.keys(options).forEach((key) => {
      if (!TAKES[command].includes(key)) throw new UsageError(`${flagFor(key)} does not work with "${command}".`);
    });
    return COMMANDS[command](positional, options, session);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(error.message);
      return 2;
    }
    throw error;
  }
}

module.exports = { run, parseArgs, UsageError, MAX_FILE_BYTES, MAX_ROWS };
