// The lock on a receipts folder, the most receipts a folder may hold, and
// outputs that may not land inside the folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const ledger = require("../lib/ledger.js");
const { run: runCli } = require("../lib/cli.js");
const { root, guardrail, guardrailAt, workspace, planText, PLAN_HEADER, listing } = require("../support/helpers.js");

const LOCK = ".guardrail.lock";
const T0 = Date.parse("2026-05-04T09:00:00.000Z");
const MINUTE = 60 * 1000;
const BASE = { id_column: "ID", max_plan_age_hours: false };
const dataOf = (records) => ["ID,Name,Owner"].concat(Array.from({ length: records }, (unused, index) => `${index + 1},Account ${index + 1},Dana`)).join("\n") + "\n";
const receiptsIn = (folder) => listing(folder).filter((name) => /\.json$/.test(name));

function setup(t, rulesObject, records) {
  const at = workspace(t, { "data.csv": dataOf(records || 12), "rules.json": JSON.stringify(Object.assign({}, BASE, rulesObject)) });
  fs.mkdirSync(at("receipts"));
  return at;
}

function planFor(at, id) {
  const plan = at(`plan-${id}.csv`);
  fs.writeFileSync(plan, planText([[String(id), "Owner", "Dana", "Tom", "why", "yes"]]));
  return plan;
}

// One run in this process: record `id` gets a new owner, `minutes` after T0.
function run(at, id, minutes, ...extra) {
  const result = guardrailAt(T0 + minutes * MINUTE, "apply", planFor(at, id), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at(`new-${id}.csv`), "--receipts-folder", at("receipts"), ...extra);
  return Object.assign(result, { wrote: fs.existsSync(at(`new-${id}.csv`)) });
}

// The real program in a process of its own, with the machine's clock.
function child(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(root, "bin", "guardrail.js"), ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    proc.stdout.on("data", (chunk) => (out += chunk));
    proc.stderr.on("data", (chunk) => (err += chunk));
    proc.on("error", reject);
    proc.on("close", (code) => resolve({ code, out, err }));
  });
}

// Starts one run for each record at the same moment and waits for them all.
async function together(at, ids) {
  const plans = ids.map((id) => planFor(at, id));
  return Promise.all(ids.map((id, index) => child(["apply", plans[index], "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at(`new-${id}.csv`), "--receipts-folder", at("receipts")])));
}

const recordsIn = (folder) => receiptsIn(folder).reduce((sum, name) => sum + JSON.parse(fs.readFileSync(path.join(folder, name), "utf8")).changes.length, 0);

test("runs started at the same moment against one receipts folder never go over max_records_per_day, and the chain stays whole", async (t) => {
  for (let round = 0; round < 4; round++) {
    // A large data file makes each run take long enough to overlap the others.
    const at = setup(t, { max_records_per_day: 1 }, 20000);
    const ids = [1, 2, 3, 4, 5, 6];
    const results = await together(at, ids);
    results.forEach((result) => assert.ok(result.code === 0 || result.code === 1, `exit code ${result.code}: ${result.err}`));
    const applied = results.filter((result) => result.code === 0).length;
    assert.equal(applied, 1, "exactly one run applies");
    assert.equal(receiptsIn(at("receipts")).length, 1);
    assert.equal(recordsIn(at("receipts")), 1);
    assert.equal(ids.filter((id) => fs.existsSync(at(`new-${id}.csv`))).length, 1);
    // Every other run was refused, by the lock or by the limit, and said so.
    results.filter((result) => result.code === 1).forEach((result) => assert.match(result.out, /is locked by another run|too_many_records_per_day/));
    // No lock and no temporary file is left behind.
    assert.deepEqual(listing(at("receipts")), receiptsIn(at("receipts")));
    const verified = guardrail("verify-chain", at("receipts"));
    assert.equal(verified.code, 0, verified.out);
  }
});

test("runs started at the same moment under a larger limit stay at or under it, and the chain verifies", async (t) => {
  const at = setup(t, { max_records_per_day: 3 }, 20000);
  const all = [1, 2, 3, 4, 5, 6, 7, 8];
  // A run that finds the folder locked is run again, as a person would.
  let waiting = all;
  for (let pass = 0; pass < 20 && waiting.length > 0; pass++) {
    const results = await together(at, waiting);
    results.forEach((result) => assert.ok(result.code === 0 || result.code === 1, `exit code ${result.code}: ${result.err}`));
    assert.ok(recordsIn(at("receipts")) <= 3, "the limit is never exceeded");
    assert.equal(guardrail("verify-chain", at("receipts")).code, 0);
    waiting = waiting.filter((id, index) => /is locked by another run/.test(results[index].out));
  }
  assert.deepEqual(waiting, []);
  assert.equal(recordsIn(at("receipts")), 3);
  assert.equal(all.filter((id) => fs.existsSync(at(`new-${id}.csv`))).length, 3);
  assert.deepEqual(listing(at("receipts")), receiptsIn(at("receipts")));
});

test("a run that finds the lock file refuses with exit code 1, says how to clear it, and leaves it alone", (t) => {
  const at = setup(t, { max_records_per_day: 5 });
  const lock = path.join(at("receipts"), LOCK);
  fs.writeFileSync(lock, "left by a run that was stopped\n");
  const refused = run(at, 1, 0);
  assert.equal(refused.code, 1);
  assert.equal(refused.wrote, false);
  assert.equal(refused.err, "");
  assert.ok(refused.out.startsWith("Refused: the receipts folder "), refused.out);
  assert.match(refused.out, /is locked by another run of apply\./);
  assert.match(refused.out, /Wait for that run to end and run apply again\./);
  assert.match(refused.out, /If no run is going, a run was stopped before it could remove its lock file: delete /);
  assert.ok(refused.out.includes(lock), "the message names the lock file");
  assert.match(refused.out, /Nothing was written\.$/);
  assert.deepEqual(listing(at("receipts")), [LOCK]);
  assert.equal(fs.readFileSync(lock, "utf8"), "left by a run that was stopped\n");

  const asJson = JSON.parse(run(at, 1, 0, "--json").out);
  assert.equal(asJson.ok, false);
  assert.equal(asJson.refused, "receipts_folder_locked");
  assert.equal(asJson.lock_file, lock);
  assert.deepEqual(listing(at("receipts")), [LOCK]);

  // Reading commands and a dry run take no lock and are not stopped by one.
  assert.equal(guardrail("verify-chain", at("receipts")).code, 0);
  assert.equal(guardrailAt(T0, "check", at("plan-1.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--receipts-folder", at("receipts")).code, 0);
  const dry = run(at, 1, 0, "--dry-run");
  assert.equal(dry.code, 0);
  assert.equal(dry.wrote, false);
  assert.deepEqual(listing(at("receipts")), [LOCK]);

  // With the stale lock deleted, the run goes through and leaves no lock.
  fs.unlinkSync(lock);
  const applied = run(at, 1, 0);
  assert.equal(applied.code, 0);
  assert.equal(receiptsIn(at("receipts")).length, 1);
  assert.deepEqual(listing(at("receipts")), receiptsIn(at("receipts")));
});

test("the lock file is never read as a receipt and never left behind, whatever way a run ends", (t) => {
  const at = setup(t, { max_records_per_day: 2 });
  const seen = [];
  // The lock is there while the run works: the clock is read after it is taken.
  const out = [];
  const code = runCli(["apply", planFor(at, 1), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new-1.csv"), "--receipts-folder", at("receipts")], {
    out: (line) => {
      seen.push(listing(at("receipts")));
      out.push(line);
    },
    err: () => {},
    now: () => new Date(T0),
  });
  assert.equal(code, 0);
  // The run reports after the receipt is saved, and still holds the lock then.
  assert.ok(seen.length > 0);
  seen.forEach((names) => assert.ok(names.includes(LOCK) && names.some((name) => /^receipt-.*\.json$/.test(name)), names.join(" ")));
  assert.deepEqual(listing(at("receipts")), receiptsIn(at("receipts")));
  assert.equal(receiptsIn(at("receipts")).length, 1);
  assert.equal(/\.json$/i.test(LOCK), false);
  assert.ok(LOCK.startsWith("."));

  // A dry run, a mistake in the command, applied, refused by the limit, refused for a bad row.
  assert.equal(run(at, 4, 1, "--dry-run").code, 0);
  fs.writeFileSync(at("taken.csv"), "keep");
  const taken = guardrailAt(T0, "apply", planFor(at, 5), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("taken.csv"), "--receipts-folder", at("receipts"));
  assert.equal(taken.code, 2);
  assert.equal(fs.readFileSync(at("taken.csv"), "utf8"), "keep");
  assert.equal(run(at, 2, 1).code, 0);
  assert.equal(run(at, 3, 2).code, 1);
  fs.writeFileSync(at("bad.csv"), planText([["99", "Owner", "Dana", "Tom", "why", "yes"]]));
  assert.equal(guardrailAt(T0, "apply", at("bad.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("bad-out.csv"), "--receipts-folder", at("receipts")).code, 1);
  assert.deepEqual(listing(at("receipts")), receiptsIn(at("receipts")));
  assert.equal(receiptsIn(at("receipts")).length, 2);
  assert.equal(guardrail("verify-chain", at("receipts")).code, 0);
});

test("a lock that is a folder or a symbolic link is still a lock", (t) => {
  const at = setup(t, {});
  const lock = path.join(at("receipts"), LOCK);
  fs.mkdirSync(lock);
  assert.equal(run(at, 1, 0).code, 1);
  assert.equal(fs.existsSync(at("new-1.csv")), false);
  fs.rmdirSync(lock);
  let linked = true;
  try {
    fs.symlinkSync(at("elsewhere.txt"), lock);
  } catch {
    // Windows without the right to make links.
    linked = false;
  }
  if (linked) {
    assert.equal(run(at, 1, 0).code, 1);
    assert.equal(fs.existsSync(at("elsewhere.txt")), false, "nothing was written through the link");
    fs.unlinkSync(lock);
  }
  assert.equal(run(at, 1, 0).code, 0);
});

// A receipt with no link to the one before it, as --receipt writes it.
function looseReceipt(t) {
  const at = workspace(t, { "data.csv": dataOf(3), "rules.json": JSON.stringify(BASE) });
  fs.writeFileSync(at("plan.csv"), [PLAN_HEADER, "1,Owner,Dana,Tom,why,yes"].join("\n") + "\n");
  const made = guardrailAt(T0 - 60 * MINUTE, "apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(made.code, 0);
  return fs.readFileSync(at("receipt.json"));
}

test("apply refuses to add a receipt to a folder that holds the most it may, so the folder stays readable", (t) => {
  assert.equal(ledger.MAX_RECEIPTS, 10000);
  const at = setup(t, {});
  const bytes = looseReceipt(t);
  for (let index = 0; index < ledger.MAX_RECEIPTS - 1; index++) fs.writeFileSync(path.join(at("receipts"), `old-${String(index).padStart(5, "0")}.json`), bytes);
  // One under the most: the run goes through and fills the folder.
  const last = run(at, 1, 0);
  assert.equal(last.code, 0, last.err);
  assert.equal(receiptsIn(at("receipts")).length, ledger.MAX_RECEIPTS);
  const before = listing(at("receipts"));
  const refused = run(at, 2, 1);
  assert.equal(refused.code, 2);
  assert.equal(refused.wrote, false);
  assert.match(refused.err, /holds 10,000 receipts, the most a receipts folder may hold\. Start a new receipts folder and keep this one\. Nothing was written\.$/);
  assert.deepEqual(listing(at("receipts")), before);
  // A dry run says the same, so it never promises a run that would be refused.
  const dry = run(at, 2, 1, "--dry-run");
  assert.equal(dry.code, 2);
  assert.match(dry.err, /holds 10,000 receipts, the most a receipts folder may hold\./);
  // The full folder still reads: every other command works on it.
  const verified = guardrail("verify-chain", at("receipts"));
  assert.equal(verified.code, 0, verified.err);
  assert.equal(guardrailAt(T0, "check", at("plan-2.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--receipts-folder", at("receipts")).code, 0);
});

test("the most receipts a folder may hold can be set by the caller of run, and apply stops one short of breaking the folder", (t) => {
  const at = setup(t, {});
  const io = (lines, minutes) => ({ out: (line) => lines.push(line), err: (line) => lines.push(line), now: () => new Date(T0 + minutes * MINUTE), maxReceipts: 2 });
  const apply = (id, minutes) => {
    const lines = [];
    const code = runCli(["apply", planFor(at, id), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at(`new-${id}.csv`), "--receipts-folder", at("receipts")], io(lines, minutes));
    return { code, text: lines.join("\n") };
  };
  assert.equal(apply(1, 0).code, 0);
  assert.equal(apply(2, 1).code, 0);
  const third = apply(3, 2);
  assert.equal(third.code, 2);
  assert.match(third.text, /holds 2 receipts, the most a receipts folder may hold\./);
  assert.equal(fs.existsSync(at("new-3.csv")), false);
  assert.equal(receiptsIn(at("receipts")).length, 2);
  const lines = [];
  assert.equal(runCli(["verify-chain", at("receipts")], io(lines, 3)), 0, lines.join("\n"));
  // A value that is not a whole number of 1 or more is not taken.
  [0, -1, 1.5, "2", null, Infinity].forEach((value) => {
    const heard = [];
    const code = runCli(["verify-chain", at("receipts")], { out: (line) => heard.push(line), err: (line) => heard.push(line), maxReceipts: value });
    assert.equal(code, 0, String(value));
  });
});

test("apply refuses an output that would land inside the receipts folder", (t) => {
  const at = setup(t, {});
  fs.mkdirSync(path.join(at("receipts"), "inner"));
  const plan = planFor(at, 1);
  const tryOut = (out, io) => {
    const lines = [];
    const code = runCli(["apply", plan, "--rules", at("rules.json"), "--data", at("data.csv"), "--out", out, "--receipts-folder", at("receipts")], Object.assign({ out: (line) => lines.push(line), err: (line) => lines.push(line), now: () => new Date(T0) }, io || {}));
    return { code, text: lines.join("\n") };
  };
  const inside = [path.join(at("receipts"), "zz.json"), path.join(at("receipts"), "new.csv"), path.join(at("receipts"), "inner", "new.csv"), path.join(at("receipts"), "missing", "new.csv"), path.join(at("receipts"), "..", "receipts", "zz.json")];
  inside.forEach((out) => {
    const refused = tryOut(out);
    assert.equal(refused.code, 2, out);
    assert.match(refused.text, /is inside the receipts folder\. The folder holds receipts only, and a file saved there can break it\. Give --out a place outside the folder\. Nothing was written\.$/, out);
    assert.equal(fs.existsSync(out), false, out);
  });
  // A dry run that names such an output is refused as well.
  const lines = [];
  assert.equal(runCli(["apply", plan, "--rules", at("rules.json"), "--data", at("data.csv"), "--out", inside[0], "--receipts-folder", at("receipts"), "--dry-run"], { out: (line) => lines.push(line), err: (line) => lines.push(line), now: () => new Date(T0) }), 2);
  // Through a symbolic link that points into the folder.
  let linked = true;
  try {
    fs.symlinkSync(path.join(at("receipts"), "zz.json"), at("link.csv"));
    fs.symlinkSync(at("receipts"), at("alias"));
  } catch {
    linked = false;
  }
  if (linked) {
    assert.equal(tryOut(at("link.csv")).code, 2);
    assert.equal(tryOut(path.join(at("alias"), "zz.json")).code, 2);
  }
  // Where file names ignore letter case, another spelling of the folder is the folder.
  const spelled = path.join(path.dirname(at("receipts")), "RECEIPTS", "zz.json");
  assert.equal(tryOut(spelled, { platform: "win32" }).code, 2);
  assert.deepEqual(listing(at("receipts")), ["inner"]);
  assert.equal(guardrail("verify-chain", at("receipts")).code, 0);

  // Next to the folder, and in a folder whose name only starts the same way, is fine.
  fs.mkdirSync(at("receipts-out"));
  const fine = tryOut(path.join(at("receipts-out"), "new.csv"));
  assert.equal(fine.code, 0, fine.text);
  assert.equal(receiptsIn(at("receipts")).length, 1);
});

test("the documents say what the lock does, how to clear a stale one, and what a full folder and an output inside it get", () => {
  const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
  const readme = read("README.md");
  const security = read("SECURITY.md");
  [readme, security, read("CHANGELOG.md"), read("skills/safe-crm-changes/SKILL.md")].forEach((text) => assert.ok(text.includes("`" + LOCK + "`")));
  assert.ok(readme.includes("`receipts_folder_locked`"));
  assert.match(readme, /every later run is refused until you delete `\.guardrail\.lock` from the folder yourself/);
  assert.match(readme, /`apply` refuses to add one to a folder that already holds 10,000, with exit code 2/);
  assert.match(readme, /`--out` can never be a place inside the receipts folder/);
  assert.match(security, /exactly two functions that write\. One is `saveFiles`\./);
  assert.match(security, /The other is `lockFolder`, which holds one write and one delete/);
  assert.match(security, /someone who can delete files in the folder can remove it while a run is going/);
  assert.doesNotMatch(readme + security, /Nothing locks the folder|Run them one after the other/);
  // The table of rules is one table: no empty line between two of its rows.
  const rows = readme.split("\n");
  const at = rows.findIndex((line) => line.startsWith("| `max_records_per_day` |"));
  assert.ok(at > 0 && rows[at - 1].startsWith("| `second_approver_over_records` |"));
  assert.ok(readme.includes("Each one is free, has no signup, and runs on your machine. Three of them can optionally send text you pick to a model provider, with your own key, and only when you turn that on.\n\n| Tool |"));
  // The count of source files in the documents is the real one.
  const sources = 1 + fs.readdirSync(path.join(root, "lib")).length;
  assert.equal(sources, 12);
  assert.ok(readme.includes("It is twelve small files you can read in one sitting."));
  assert.ok(security.includes("It is twelve small files:"));
});
