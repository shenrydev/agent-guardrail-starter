// Receipts saved into one folder, each naming the one before it by hash, and
// the command that walks them.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const hash = require("../lib/hash.js");
const ledger = require("../lib/ledger.js");
const { guardrail, guardrailAt, workspace, planText, DATA, RULES, listing } = require("../support/helpers.js");

const ESC = "\u001b";
const UNSAFE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const T0 = Date.parse("2026-05-04T09:00:00.000Z");
const MINUTE = 60 * 1000;
const OWNERS = { 1: "Dana", 2: "Marcus", 3: "Priya", 4: "Dana" };
const sha = (file) => hash.sha256(fs.readFileSync(file));

// A folder of files with an empty receipts folder in it.
function setup(t, extra) {
  const at = workspace(t, Object.assign({ "data.csv": DATA, "rules.json": RULES }, extra || {}));
  fs.mkdirSync(at("receipts"));
  return at;
}

// One run into the receipts folder: record `id` gets a new owner, `minutes`
// after T0. Returns the result and the receipt's file name.
function run(at, id, minutes, ...extra) {
  const plan = at(`plan-${id}-${minutes}.csv`);
  fs.writeFileSync(plan, planText([[String(id), "Owner", OWNERS[id], "Tom", "why", "yes"]]));
  const before = listing(at("receipts"));
  const result = guardrailAt(T0 + minutes * MINUTE, "apply", plan, "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at(`new-${id}-${minutes}.csv`), "--receipts-folder", at("receipts"), ...extra);
  const made = listing(at("receipts")).filter((name) => !before.includes(name));
  return { result, name: made[0], file: made[0] ? path.join(at("receipts"), made[0]) : null };
}
const receiptOf = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const verify = (at, ...extra) => guardrail("verify-chain", at("receipts"), ...extra);

test("each receipt saved into a receipts folder names the SHA-256 of the one before it", (t) => {
  const at = setup(t);
  const first = run(at, 1, 0);
  assert.equal(first.result.code, 0);
  assert.match(first.name, /^receipt-20260504T090000000Z-[0-9a-f]{8}\.json$/);
  assert.equal(first.name.slice(-13, -5), sha(at("plan-1-0.csv")).slice(0, 8));
  assert.equal(receiptOf(first.file).previous_receipt_sha256, "none");
  assert.match(first.result.out, new RegExp(`^Receipt SHA-256: ${sha(first.file)}$`, "m"));
  assert.match(first.result.out, /^Receipt before it: none, this is the first in the folder$/m);
  const second = run(at, 2, 1);
  const third = run(at, 3, 2);
  assert.equal(receiptOf(second.file).previous_receipt_sha256, sha(first.file));
  assert.equal(receiptOf(third.file).previous_receipt_sha256, sha(second.file));
  assert.match(third.result.out, new RegExp(`^Receipt before it: ${sha(second.file)}$`, "m"));
  assert.deepEqual(Object.keys(receiptOf(third.file)), ["tool", "tool_version", "receipt_version", "applied_at", "previous_receipt_sha256", "id_column", "data", "plan", "rules", "output", "changes", "skipped"]);
  const model = JSON.parse(run(at, 4, 3, "--json").result.out);
  assert.equal(model.receipt.previous_receipt_sha256, sha(third.file));
  assert.equal(model.receipt.sha256, sha(model.receipt.file));

  const walked = verify(at);
  assert.equal(walked.code, 0);
  assert.match(walked.out, /^Receipts: 4\nChained: 4\nNot chained: 0\n\nResult: intact\. Each chained receipt names the one before it, back to the first\.$/m);
  assert.match(walked.out, new RegExp(`^Newest SHA-256: ${model.receipt.sha256}$`, "m"));
  // It says what it cannot show.
  assert.match(walked.out, /What it cannot show: that the newest receipts are all still here, or that the newest one was not edited\. Someone who can write to this folder can remove the last ones, edit the newest one in place, or write a whole new chain\./);
});

test("a receipt from the folder still reverses its run, byte for byte", (t) => {
  const at = setup(t);
  const made = run(at, 1, 0);
  const undone = guardrail("undo", made.file, "--data", at("new-1-0.csv"), "--out", at("restored.csv"));
  assert.equal(undone.code, 0);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), DATA);
});

test("verify-chain reports a receipt that was changed, and names that file first", (t) => {
  const at = setup(t);
  const made = [run(at, 1, 0), run(at, 2, 1), run(at, 3, 2)];
  // One reason is reworded in the middle receipt. It still reads as a receipt.
  const edited = receiptOf(made[1].file);
  edited.changes[0].reason = "another reason";
  fs.writeFileSync(made[1].file, JSON.stringify(edited, null, 2) + "\n");
  const walked = verify(at);
  assert.equal(walked.code, 1);
  assert.match(walked.out, /^Result: broken\. 2 problems\. The first, in the order the receipts were written:$/m);
  assert.ok(walked.out.includes(`  ${made[1].name}: No later receipt names it, and it is not the newest. It was changed after the receipt that follows it was written, or that receipt was removed.`));
  const model = JSON.parse(verify(at, "--json").out);
  assert.equal(model.ok, false);
  assert.deepEqual(model.problems.map((problem) => problem.file), [made[1].name, made[2].name]);
  assert.match(model.problems[1].message, /^It names the receipt before it by the SHA-256 [0-9a-f]{64}, and no file in the folder has that hash\./);
  assert.equal(model.newest, null);
});

test("verify-chain reports a receipt that was removed from the middle or from the start", (t) => {
  const at = setup(t);
  const made = [run(at, 1, 0), run(at, 2, 1), run(at, 3, 2)];
  const kept = fs.readFileSync(made[1].file);
  fs.unlinkSync(made[1].file);
  let model = JSON.parse(verify(at, "--json").out);
  assert.deepEqual(model.problems.map((problem) => problem.file), [made[0].name, made[2].name]);
  assert.match(model.problems[0].message, /^No later receipt names it, and it is not the newest\./);
  // Put back exactly, the chain is whole again.
  fs.writeFileSync(made[1].file, kept);
  assert.equal(verify(at).code, 0);
  fs.unlinkSync(made[0].file);
  model = JSON.parse(verify(at, "--json").out);
  assert.deepEqual(model.problems.map((problem) => problem.file), [made[1].name]);
  assert.match(model.problems[0].message, /no file in the folder has that hash\. That receipt was removed, or changed after this one was written\.$/);
});

test("removing the newest receipt is not seen by the chain alone, and is seen with the hash that was noted", (t) => {
  const at = setup(t);
  const made = [run(at, 1, 0), run(at, 2, 1), run(at, 3, 2)];
  const noted = [sha(made[0].file), sha(made[1].file), sha(made[2].file)];
  const whole = verify(at, "--head", noted[2]);
  assert.equal(whole.code, 0);
  assert.ok(whole.out.includes(`--head: ${made[2].name} has that SHA-256 and is the newest. It and every chained receipt before it are still here, unchanged since you noted the hash.`));
  // An older hash that was noted is still good after later runs.
  const older = verify(at, "--head", noted[0].toUpperCase());
  assert.equal(older.code, 0);
  assert.ok(older.out.includes(`--head: ${made[0].name} has that SHA-256, with 2 receipts written after it.`));
  assert.deepEqual(JSON.parse(verify(at, "--head", noted[1], "--json").out).head, { sha256: noted[1], found: true, file: made[1].name, chained: true, receipts_after_it: 1 });

  fs.unlinkSync(made[2].file);
  // This is the limit SECURITY.md states: the shorter chain reads as whole.
  const short = verify(at);
  assert.equal(short.code, 0);
  assert.match(short.out, /^Receipts: 2\nChained: 2/m);
  const caught = verify(at, "--head", noted[2]);
  assert.equal(caught.code, 1);
  assert.ok(caught.out.includes(`--head: no receipt in the folder has the SHA-256 ${noted[2]}. The receipt you noted was removed or changed, or this is not the folder it was saved in.`));
  assert.equal(JSON.parse(verify(at, "--head", noted[2], "--json").out).ok, false);
  ["abc", "z".repeat(64), ""].forEach((bad) => assert.equal(verify(at, `--head=${bad}`).code, 2));
});

test("apply refuses a receipts folder whose chain is broken, and writes nothing", (t) => {
  const at = setup(t);
  const made = [run(at, 1, 0), run(at, 2, 1), run(at, 3, 2)];
  fs.unlinkSync(made[1].file);
  const before = listing(at("receipts"));
  const refused = run(at, 4, 3);
  assert.equal(refused.result.code, 1);
  assert.match(refused.result.out, /^Refused: The receipts in .* do not form a whole chain\. receipt-\S+\.json: No later receipt names it.* 1 more problem after it\. Run "guardrail verify-chain" on the folder\. Nothing was written\.$/);
  assert.deepEqual(listing(at("receipts")), before);
  assert.equal(fs.existsSync(at("new-4-3.csv")), false);
  const model = JSON.parse(run(at, 4, 4, "--json").result.out);
  assert.deepEqual([model.ok, model.refused, model.problems.length], [false, "receipts_chain_broken", 2]);
  // A dry run answers what apply would.
  assert.equal(run(at, 4, 5, "--dry-run").result.code, 1);
  // check says the same as a violation of the whole plan.
  const checked = guardrail("check", at("plan-4-3.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--receipts-folder", at("receipts"), "--json");
  assert.equal(checked.code, 1);
  assert.deepEqual(JSON.parse(checked.out).plan_violations.map((violation) => violation.code), ["receipts_chain_broken"]);
});

test("a file in the folder that is not a receipt breaks the chain, and other kinds of file are left alone", (t) => {
  const at = setup(t);
  run(at, 1, 0);
  fs.writeFileSync(path.join(at("receipts"), "notes.txt"), "not a receipt");
  fs.writeFileSync(path.join(at("receipts"), ".hidden.json"), "{}");
  assert.equal(verify(at).code, 0);
  fs.writeFileSync(path.join(at("receipts"), "stray.JSON"), `{"tool":"x${ESC}[2J"}`);
  fs.writeFileSync(path.join(at("receipts"), "bytes.json"), Buffer.from([0xff, 0xfe, 0x00, 0x41]));
  const walked = verify(at);
  assert.equal(walked.code, 1);
  assert.doesNotMatch(walked.out, UNSAFE);
  assert.match(walked.out, /^Result: broken\. 2 problems\./m);
  assert.match(walked.out, /^ {2}bytes\.json: The file could not be read as text\.$/m);
  assert.equal(JSON.parse(verify(at, "--json").out).problems[1].file, "stray.JSON");
  assert.equal(run(at, 2, 1).result.code, 1);
});

test("receipts from before chaining stay readable: they count as not chained and the first chained receipt names the newest of them", (t) => {
  const at = setup(t, { "plan.csv": planText([["1", "Owner", "Dana", "Tom", "why", "yes"]]) });
  // A receipt saved with --receipt, as every version before this one saved it.
  const old = path.join(at("receipts"), "older.json");
  assert.equal(guardrailAt(T0 - 60 * MINUTE, "apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("old.csv"), "--receipt", old).code, 0);
  assert.equal(Object.hasOwn(receiptOf(old), "previous_receipt_sha256"), false);
  let walked = verify(at);
  assert.equal(walked.code, 0);
  assert.match(walked.out, /^Chained: 0\nNot chained: 1 \(written before version 0\.4\.0, or saved with --receipt and moved here\)\. They count for limits and nothing checks them\.$/m);
  assert.match(walked.out, /^Result: no chained receipt yet\. The next apply with --receipts-folder starts the chain\.$/m);
  const first = run(at, 2, 0);
  assert.equal(receiptOf(first.file).previous_receipt_sha256, sha(old));
  run(at, 3, 1);
  walked = verify(at);
  assert.equal(walked.code, 0);
  assert.match(walked.out, /^Receipts: 3\nChained: 2\nNot chained: 1 /m);
  // The old receipt is now held by the chain: changing it is seen.
  const edited = receiptOf(old);
  edited.changes[0].reason = "changed";
  fs.writeFileSync(old, JSON.stringify(edited, null, 2) + "\n");
  assert.equal(verify(at).code, 1);
  // And it still reverses its own run.
  assert.equal(guardrail("undo", old, "--data", at("old.csv"), "--out", at("restored.csv")).code, 0);
});

test("two receipts that name the same one before them are reported", (t) => {
  const at = setup(t);
  const made = [run(at, 1, 0), run(at, 2, 1)];
  // A second run that saw the same folder: the same link, another time.
  const twin = receiptOf(made[1].file);
  twin.applied_at = "2026-05-04T09:01:30.000Z";
  fs.writeFileSync(path.join(at("receipts"), "twin.json"), JSON.stringify(twin, null, 2) + "\n");
  const model = JSON.parse(verify(at, "--json").out);
  assert.equal(model.ok, false);
  assert.equal(model.problems[0].file, "twin.json");
  assert.ok(model.problems[0].message.startsWith(`It names ${made[0].name} as the receipt before it, and so does ${made[1].name}.`));
  // Two receipts that both say they were the first.
  const at2 = setup(t);
  const one = run(at2, 1, 0);
  const again = receiptOf(one.file);
  again.applied_at = "2026-05-04T09:07:00.000Z";
  fs.writeFileSync(path.join(at2("receipts"), "again.json"), JSON.stringify(again, null, 2) + "\n");
  assert.match(JSON.parse(verify(at2, "--json").out).problems[0].message, /^It says it was the first receipt in the folder, and so does receipt-/);
});

test("the ledger orders receipts by the time they were written and names what the next one should point at", () => {
  const entry = (name, minute, previous, sha256) => ({ ok: true, name, sha256, appliedMs: T0 + minute * MINUTE, appliedAt: "", agent: null, records: 1, changes: 1, previous, chained: previous !== null });
  const a = "a".repeat(64);
  const b = "b".repeat(64);
  const c = "c".repeat(64);
  assert.deepEqual(ledger.inspect([]), { entries: [], problems: [], head: null, chained: 0, unchained: 0, next: "none" });
  const whole = ledger.inspect([entry("3.json", 2, b, c), entry("1.json", 0, "none", a), entry("2.json", 1, a, b)]);
  assert.deepEqual([whole.entries.map((item) => item.name), whole.problems, whole.head.name, whole.next], [["1.json", "2.json", "3.json"], [], "3.json", c]);
  assert.equal(ledger.inspect([entry("old.json", 0, null, a)]).next, a);
  assert.equal(ledger.inspect([entry("1.json", 0, "none", a), entry("3.json", 2, b, c)]).next, null);
  assert.equal(ledger.MAX_RECEIPTS, 10000);
});

test("the receipts folder must be a folder that is there, and a receipt in it is never replaced", (t) => {
  const at = setup(t, { "plan.csv": planText([["1", "Owner", "Dana", "Tom", "why", "yes"]]) });
  const base = ["apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv")];
  const missing = guardrail(...base, "--receipts-folder", at("nowhere"));
  assert.equal(missing.code, 2);
  assert.match(missing.err, /Cannot find the receipts folder .*nowhere\. Make the folder first: this tool does not create folders\./);
  assert.equal(fs.existsSync(at("nowhere")), false);
  const aFile = guardrail(...base, "--receipts-folder", at("data.csv"));
  assert.equal(aFile.code, 2);
  assert.match(aFile.err, /is not a folder/);
  const both = guardrail(...base, "--receipts-folder", at("receipts"), "--receipt", at("r.json"));
  assert.equal(both.code, 2);
  assert.match(both.err, /Use --receipt or --receipts-folder, not both/);
  const neither = guardrail(...base);
  assert.equal(neither.code, 2);
  assert.match(neither.err, /apply needs --receipt\./);
  assert.equal(fs.existsSync(at("new.csv")), false);
  assert.equal(guardrail("verify-chain", at("nowhere")).code, 2);
  assert.equal(guardrail("verify-chain").code, 2);
  assert.equal(guardrail("verify-chain", at("receipts"), "--force").code, 2);
  assert.equal(guardrail("undo", "x.json", "--data", at("data.csv"), "--out", at("o.csv"), "--receipts-folder", at("receipts")).code, 2);

  // The same plan at the same instant would get the same name. It is refused,
  // with --force too, and the first receipt is as it was.
  assert.equal(guardrail(...base, "--receipts-folder", at("receipts")).code, 0);
  const kept = listing(at("receipts")).map((name) => sha(path.join(at("receipts"), name)));
  [[], ["--force"]].forEach((force) => {
    const again = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new2.csv"), "--receipts-folder", at("receipts"), ...force);
    assert.equal(again.code, 2);
    assert.match(again.err, /already exists\. A receipt in a receipts folder is never replaced, with --force or without\./);
    assert.equal(fs.existsSync(at("new2.csv")), false);
  });
  assert.deepEqual(listing(at("receipts")).map((name) => sha(path.join(at("receipts"), name))), kept);
  // An output can never be a receipt that was read from the folder.
  const onto = guardrailAt(T0, "apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", path.join(at("receipts"), listing(at("receipts"))[0]), "--receipts-folder", at("receipts"), "--force");
  assert.equal(onto.code, 2);
  assert.match(onto.err, /is a file being read/);
  assert.deepEqual(listing(at("receipts")).map((name) => sha(path.join(at("receipts"), name))), kept);
});

test("verify-chain and check read the folder and write nothing", (t) => {
  const at = setup(t);
  run(at, 1, 0);
  run(at, 2, 1);
  const snapshot = () => listing(at("receipts")).map((name) => name + ":" + sha(path.join(at("receipts"), name)));
  const before = snapshot();
  const top = listing(path.dirname(at("x")));
  verify(at);
  verify(at, "--json");
  guardrail("check", at("plan-1-0.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--receipts-folder", at("receipts"));
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(listing(path.dirname(at("x"))), top);
  const empty = workspace(t);
  fs.mkdirSync(empty("receipts"));
  const none = guardrail("verify-chain", empty("receipts"));
  assert.equal(none.code, 0);
  assert.match(none.out, /^Result: no receipts in this folder yet, so there is nothing to check\.$/m);
  assert.equal(guardrail("verify-chain", empty("receipts"), "--head", "a".repeat(64)).code, 1);
});

// Where a folder can be closed to writing. Not on Windows, and not for root,
// who may write anywhere.
const canLock = process.platform !== "win32" && !(process.getuid && process.getuid() === 0);

test("a receipts folder that cannot be written to is found before anything is written", { skip: !canLock }, (t) => {
  const at = setup(t);
  run(at, 1, 0);
  const before = listing(at("receipts"));
  fs.chmodSync(at("receipts"), 0o500);
  let refused;
  try {
    refused = run(at, 2, 1);
  } finally {
    // Opened again here, while the folder is surely still there, so the
    // cleanup of the temp folder that runs later can remove it.
    fs.chmodSync(at("receipts"), 0o700);
  }
  assert.equal(refused.result.code, 2);
  assert.match(refused.result.err, /cannot be written to\. Nothing was written\./);
  assert.equal(fs.existsSync(at("new-2-1.csv")), false);
  assert.deepEqual(listing(at("receipts")), before);
});
