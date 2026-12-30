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
const render = require("./render.js");
const hash = require("./hash.js");
const { show, safeJson, count, plural } = require("./text.js");
const { version } = require("../package.json");

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_ROWS = 500000;
const TOO_BIG = "is over 50 MB. Split it and run each part.";

const HELP = `guardrail ${version}
A plan, limits, approval, a receipt and an undo between an agent and your CRM records.
Works on CSV files on this machine. It never connects to a CRM or to anything else.

Usage
  guardrail check <plan.csv> --rules <rules.json> --data <export.csv>
  guardrail preview <plan.csv> --data <export.csv> [--rules <rules.json> | --id <column>]
  guardrail approve <plan.csv> --out <approved.csv> (--all | --fields a,b | --records id1,id2) [--approver <name>]
  guardrail approve <approved.csv> --out <approved-twice.csv> --second-approver <name>
  guardrail apply <plan.csv> --rules <rules.json> --data <export.csv> --out <new.csv> --receipt <receipt.json>
  guardrail undo <receipt.json> --data <new.csv> --out <restored.csv>
  guardrail init [--id <column>] [--out <rules.json>] [--plan-out <plan.csv>]

Commands
  check     Verify every row of a plan against the data and the rules. Writes nothing.
  preview   Show the proposed changes grouped by record, for a person to read. Writes nothing.
  approve   Save a copy of the plan with the approved column set and the time. Never edits the plan.
  apply     Check the approved rows, then write a changed copy of the data and a receipt.
            Refuses an approval older than max_plan_age_hours in the rules, 24 hours by default.
  undo      Reverse a run from its receipt, into a new file.
  init      Print a starter rules file and an empty plan.

Options
  --rules <file>        The rules file (JSON).
  --data <file>         The CRM export (CSV). It is only ever read.
  --out <file>          Where to save. Never a file being read.
  --receipt <file>      Where apply saves the receipt (JSON).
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
  check: ["rules", "data", "json", "format", "approvedOnly"],
  preview: ["rules", "data", "id", "label", "json", "format"],
  approve: ["out", "all", "fields", "records", "rules", "data", "force", "approver", "secondApprover"],
  apply: ["rules", "data", "out", "receipt", "planSha", "dryRun", "force", "json"],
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

function bindRules(rules, data) {
  const bound = check.bind(rules, data.table.headers);
  if (!bound.ok) throw new UsageError(bound.message);
  return bound.bound;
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
// output, none is there already unless --force was given, and each one's
// folder is there and can be written to.
function checkOutputs(targets, session, options) {
  targets.forEach((target, index) => {
    const landing = guardOutput(target, session, targets.slice(0, index));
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
function modelOf(outcome, plan, data, rules, approval) {
  const stats = outcome.stats;
  return {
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
  const bound = bindRules(rules.rules, data);
  const outcome = check.verify(plan.plan.changes, data.table, bound, options.approvedOnly ? (change) => change.approved : () => true);
  const stats = outcome.stats;
  const approval = approvalFor(plan, data, rules.rules, io, options.approvedOnly ? stats.recordsTouched : approvedRecords(plan, data.table, bound));
  // With --approved-only the check answers what apply would, so an approval
  // that apply would refuse fails it. Without it, the age is only reported.
  const stopped = options.approvedOnly && !approval.ok;
  const code = stats.violations === 0 && !stopped ? 0 : 1;
  if (options.json) {
    const model = modelOf(outcome, plan, data, rules, approval);
    io.out(safeJson(Object.assign(model, { ok: model.ok && !stopped })));
    return code;
  }
  let note = "";
  if (options.approvedOnly) note = `Only the ${plural(stats.checked, "approved row was", "approved rows were")} checked, as apply does.`;
  else if (stats.approved > 0) note = `${plural(stats.approved, "row is", "rows are")} already marked approved in this file. This tool cannot tell who typed that.`;
  const names = { plan: planName, data: dataName, rules: rulesName };
  const approvalNote = render.approvalLine(approval);
  (format === "markdown" ? render.checkMarkdown(outcome, names, note, approvalNote) : render.checkText(outcome, names, note, approvalNote)).forEach((line) => io.out(line));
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
  const bound = bindRules(used, data);
  let labelCol = -1;
  if (options.label !== undefined) {
    labelCol = check.findColumn(data.table.headers, options.label);
    if (labelCol === -1) throw new UsageError(`--label names the column ${show(options.label, 60)}, which is not in the data file.`);
  }
  const outcome = check.verify(plan.plan.changes, data.table, bound, () => true);
  const approval = approvalFor(plan, data, used, io, approvedRecords(plan, data.table, bound));
  if (options.json) {
    io.out(safeJson(modelOf(outcome, plan, data, rules, approval)));
    return 0;
  }
  const label = (rowIndex) => (labelCol === -1 ? "" : data.table.rows[rowIndex][labelCol]);
  const names = { plan: planName, data: dataName, rules: options.rules };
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
    const outcome = check.verify(changes, data.table, bindRules(rules.rules, data), selected);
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
    const outcome = check.verify(changes, data.table, bindRules(rules.rules, data), (change) => change.approved);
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

function apply(positional, options, io) {
  const planName = oneFile(positional, "apply", "the plan file");
  const rulesName = need(options, "rules", "apply");
  const dataName = need(options, "data", "apply");
  if (!options.dryRun) {
    need(options, "out", "apply");
    need(options, "receipt", "apply");
  }
  if (options.planSha !== undefined && !hash.isSha256(String(options.planSha).toLowerCase())) {
    throw new UsageError("--plan-sha256 takes the 64 character SHA-256 that approve printed.");
  }
  const plan = loadPlan(planName, io);
  const rules = loadRules(rulesName, io);
  const data = loadData(dataName, io);
  const bound = bindRules(rules.rules, data);
  const table = data.table;
  const say = options.json ? () => {} : io.out;

  if (options.planSha !== undefined && String(options.planSha).toLowerCase() !== plan.sha256) {
    io.out(options.json ? safeJson({ ok: false, refused: "plan_changed", plan_sha256: plan.sha256 }) : `Refused: ${show(planName, 200)} is not the file that was approved. Its SHA-256 is ${plan.sha256}. Nothing was written.`);
    return 1;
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
    if (options.json) io.out(safeJson(Object.assign(modelOf(outcome, plan, data, rules, approval), { refused: "violations" })));
    else {
      const note = `Only the ${plural(stats.checked, "approved row was", "approved rows were")} checked.`;
      render.checkText(outcome, { plan: planName, data: dataName, rules: rulesName }, note, "").forEach((line) => io.out(line));
      io.out("Refused: an approved row fails the check. Nothing was written.");
    }
    return 1;
  }

  if (!options.dryRun) checkOutputs([options.out, options.receipt], io, options);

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
      io.out(safeJson({ ok: true, dry_run: true, changes, skipped, records_touched: stats.recordsTouched, output_sha256: outSha, approval: approvalModel(approval), approvers: approversModel(approval) }));
      return 0;
    }
    say(render.approvalLine(approval));
    say(`Dry run. Would apply ${plural(changes.length, "change", "changes")} to ${plural(stats.recordsTouched, "record", "records")}:`);
    changes.forEach((change) => say(`  Row ${change.plan_row}  ${show(change.record_id, 40)}  ${show(change.field, 40)}: "${show(change.old_value, 60)}" -> "${show(change.written_value, 60)}"`));
    say(`Would skip ${plural(skipped.length, "row", "rows")} that ${skipped.length === 1 ? "is" : "are"} not approved.`);
    say("Nothing was written.");
    return 0;
  }

  const receipt = receiptFile.build({
    toolVersion: version,
    appliedAt: timeNow(io).toISOString(),
    approvedAt: approval.approvedAt,
    approvedBy: approval.approvedBy,
    secondApprovedBy: approval.secondApprovedBy,
    secondApprovedAt: approval.secondApprovedAt,
    idColumn: table.headers[bound.idCol],
    data: { file: data.name, sha256: data.sha256, records: table.rows.length },
    plan: { file: plan.name, sha256: plan.sha256, rows: plan.plan.changes.length },
    rules: { file: rules.name, sha256: rules.sha256 },
    output: { file: path.basename(options.out), sha256: outSha },
    changes,
    skipped,
  });
  saveFiles(
    [
      { target: options.out, content: outBytes },
      { target: options.receipt, content: safeJson(receipt) + "\n" },
    ],
    io,
    options
  );

  if (options.json) {
    io.out(safeJson({ ok: true, applied: changes.length, skipped: skipped.length, records_touched: stats.recordsTouched, data_sha256: data.sha256, plan_sha256: plan.sha256, output_sha256: outSha, approval: approvalModel(approval), approvers: approversModel(approval) }));
    return 0;
  }
  say(render.approvalLine(approval));
  say(`Applied: ${plural(changes.length, "change", "changes")} to ${plural(stats.recordsTouched, "record", "records")}`);
  say(`Skipped: ${plural(skipped.length, "row", "rows")} not approved`);
  if (neutralized > 0) say(`Made safe: ${plural(neutralized, "new value", "new values")} looked like a spreadsheet formula and got a leading '. The receipt holds both forms.`);
  say(`Saved: ${show(options.out, 200)}`);
  say(`Receipt: ${show(options.receipt, 200)}`);
  say(`Original data SHA-256: ${data.sha256}`);
  say(`Changed data SHA-256:  ${outSha}`);
  say(`The original file was not changed. To reverse this run: guardrail undo ${show(options.receipt, 200)} --data ${show(options.out, 200)} --out <restored.csv>`);
  return 0;
}

function undo(positional, options, io) {
  const receiptName = oneFile(positional, "undo", "the receipt file");
  const dataName = need(options, "data", "undo");
  const outName = need(options, "out", "undo");
  const loaded = loadReceipt(receiptName, io);
  const receipt = loaded.receipt;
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

const COMMANDS = { check: checkCommand, preview, approve, apply, undo, init };

// argv: the arguments after the program name.
// io: { out(line), err(line), now(), platform }. now is optional and gives the
// time as a Date: for the approval, for its age and for the receipt. platform
// is optional and names the system, as process.platform does: it decides
// whether file names ignore letter case. Tests pass their own.
// Returns the exit code.
function run(argv, io) {
  const session = { out: io.out, err: io.err, now: io.now, platform: io.platform, inputs: [], outputs: [] };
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
