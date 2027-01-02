// No command saves a file into a receipts folder, a closed pipe does not turn
// a failed check into exit code 0, the lock's own name is looked at before
// the lock is written, and the documents say the newest receipt can be edited.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { root, guardrail, guardrailAt, workspace, planText, listing } = require("../support/helpers.js");

const LOCK = ".guardrail.lock";
const T0 = Date.parse("2026-05-04T09:00:00.000Z");
const MINUTE = 60 * 1000;
const RULES = JSON.stringify({ id_column: "ID", max_plan_age_hours: false });
const DATA = "ID,Name,Owner\n1,Acme,Dana\n2,Bolt,Dana\n3,Crane,Dana\n";
const INSIDE = /is inside a receipts folder\. The folder holds receipts only, and a file saved there can break it\. Save it outside the folder\. Nothing was written\.$/;

// A receipts folder, "rec", with one receipt in it, and the file that run wrote.
function setup(t) {
  const at = workspace(t, { "data.csv": DATA, "rules.json": RULES, "plan.csv": planText([["1", "Owner", "Dana", "Tom", "why", "yes"]]) });
  fs.mkdirSync(at("rec"));
  const made = guardrailAt(T0, "apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipts-folder", at("rec"));
  assert.equal(made.code, 0, made.out + made.err);
  const name = listing(at("rec"))[0];
  assert.match(name, /^receipt-.*\.json$/);
  return Object.assign(at, { rec: (file) => path.join(at("rec"), file), receipt: path.join(at("rec"), name), file: name });
}

const whole = (at) => guardrail("verify-chain", at("rec")).code === 0;
// The next apply into the folder still goes through.
function nextApply(at) {
  fs.writeFileSync(at("plan-2.csv"), planText([["2", "Owner", "Dana", "Tom", "why", "yes"]]));
  return guardrailAt(T0 + MINUTE, "apply", at("plan-2.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new-2.csv"), "--receipts-folder", at("rec"));
}

test("undo refuses an output inside the receipts folder of the receipt it is given, and the folder stays whole", (t) => {
  const at = setup(t);
  fs.mkdirSync(at("out"));
  [at.rec("undo.json"), at.rec("restored.csv"), path.join(at("rec"), "..", "rec", "undo.json")].forEach((out) => {
    [[], ["--force"], ["--json"]].forEach((extra) => {
      const refused = guardrail("undo", at.receipt, "--data", at("new.csv"), "--out", out, ...extra);
      assert.equal(refused.code, 2, out);
      assert.match(refused.err, INSIDE, out);
      assert.equal(refused.out, "");
    });
  });
  assert.deepEqual(listing(at("rec")), [at.file]);
  assert.ok(whole(at));
  // Through a symbolic link into the folder, and through another name for the folder.
  let linked = true;
  try {
    fs.symlinkSync(at.rec("undo.json"), at("link.csv"));
    fs.symlinkSync(at("rec"), at("alias"));
  } catch {
    linked = false;
  }
  if (linked) {
    [at("link.csv"), path.join(at("alias"), "undo.json")].forEach((out) => {
      const refused = guardrail("undo", at.receipt, "--data", at("new.csv"), "--out", out, "--force");
      assert.equal(refused.code, 2, out);
      assert.match(refused.err, INSIDE, out);
    });
    // The receipt named through the other name of its folder.
    assert.equal(guardrail("undo", path.join(at("alias"), at.file), "--data", at("new.csv"), "--out", at.rec("undo.json")).code, 2);
  }
  assert.deepEqual(listing(at("rec")), [at.file]);
  // Outside the folder the undo goes through, and apply still takes the folder.
  const fine = guardrail("undo", at.receipt, "--data", at("new.csv"), "--out", path.join(at("out"), "restored.csv"));
  assert.equal(fine.code, 0, fine.out + fine.err);
  assert.equal(fs.readFileSync(path.join(at("out"), "restored.csv"), "utf8"), DATA);
  assert.ok(whole(at));
  assert.equal(nextApply(at).code, 0);
});

test("undo refuses to save next to a chained receipt, whatever the receipt and its folder are named", (t) => {
  const at = setup(t);
  fs.mkdirSync(at("kept"));
  fs.mkdirSync(at("out"));
  fs.copyFileSync(at.receipt, path.join(at("kept"), "january.json"));
  const refused = guardrail("undo", path.join(at("kept"), "january.json"), "--data", at("new.csv"), "--out", path.join(at("kept"), "restored.json"));
  assert.equal(refused.code, 2);
  assert.match(refused.err, INSIDE);
  assert.deepEqual(listing(at("kept")), ["january.json"]);
  assert.equal(guardrail("undo", path.join(at("kept"), "january.json"), "--data", at("new.csv"), "--out", path.join(at("out"), "restored.csv")).code, 0);
});

test("a receipt saved with --receipt still reverses its run into the folder it sits in", (t) => {
  const at = workspace(t, { "data.csv": DATA, "rules.json": RULES, "plan.csv": planText([["1", "Owner", "Dana", "Tom", "why", "yes"]]) });
  assert.equal(guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json")).code, 0);
  const undone = guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv"));
  assert.equal(undone.code, 0, undone.err);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), DATA);
});

test("init, approve and apply refuse an output inside a receipts folder, and nothing is written", (t) => {
  const at = setup(t);
  const before = listing(path.dirname(at("x")));
  const tries = [
    ["init", "--out", at.rec("rules.json")],
    ["init", "--plan-out", at.rec("plan.csv")],
    ["init", "--out", at("starter.json"), "--plan-out", at.rec("plan.csv")],
    ["init", "--out", at.rec("rules.json"), "--plan-out", at("starter.csv")],
    ["init", "--out", at.rec("rules.json"), "--force"],
    ["approve", at("plan.csv"), "--out", at.rec("approved.csv"), "--all"],
    ["approve", at("plan.csv"), "--out", at.rec("approved.csv"), "--all", "--force"],
    ["apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at.rec("changed.csv"), "--receipt", at("r.json")],
    ["apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("changed.csv"), "--receipt", at.rec("r.json")],
    ["apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at.rec("changed.csv"), "--receipt", at("r.json"), "--dry-run"],
    ["apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("changed.csv"), "--receipt", at.rec("r.json"), "--dry-run"],
  ];
  tries.forEach((argv) => {
    const refused = guardrail(...argv);
    assert.equal(refused.code, 2, argv.join(" "));
    assert.match(refused.err, INSIDE, argv.join(" "));
    assert.deepEqual(listing(at("rec")), [at.file], argv.join(" "));
    assert.deepEqual(listing(path.dirname(at("x"))), before, argv.join(" "));
  });
  assert.ok(whole(at));
  assert.equal(nextApply(at).code, 0);
});

test("a folder is a receipts folder when it holds the lock file or a file named receipt-*.json, and no other folder is", (t) => {
  const at = workspace(t, {});
  ["locked", "named", "plain", "near"].forEach((name) => fs.mkdirSync(at(name)));
  fs.writeFileSync(path.join(at("locked"), LOCK), "");
  fs.writeFileSync(path.join(at("named"), "receipt-20260504T090000000Z-0123abcd.json"), "{}");
  // Names that only look alike are not receipts: the folder is an ordinary one.
  ["receipt.json", "receipts.json", "my-receipt-1.json", "receipt-notes.txt", "guardrail.lock"].forEach((name) => fs.writeFileSync(path.join(at("near"), name), ""));
  ["locked", "named"].forEach((name) => {
    const refused = guardrail("init", "--out", path.join(at(name), "rules.json"));
    assert.equal(refused.code, 2, name);
    assert.match(refused.err, INSIDE, name);
    assert.equal(fs.existsSync(path.join(at(name), "rules.json")), false);
    // A folder inside it is not read by any command, so a file may be saved there.
    fs.mkdirSync(path.join(at(name), "inner"));
    assert.equal(guardrail("init", "--out", path.join(at(name), "inner", "rules.json")).code, 0, name);
  });
  ["plain", "near"].forEach((name) => {
    const fine = guardrail("init", "--out", path.join(at(name), "rules.json"), "--plan-out", path.join(at(name), "plan.csv"));
    assert.equal(fine.code, 0, fine.err);
  });
  // The name counts in any letter case, since some disks ignore it.
  fs.mkdirSync(at("upper"));
  fs.writeFileSync(path.join(at("upper"), "RECEIPT-1.JSON"), "{}");
  assert.equal(guardrail("init", "--out", path.join(at("upper"), "rules.json")).code, 2);
});

// The real program in a process of its own, with its output closed before it writes.
function closedPipe(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(root, "bin", "guardrail.js"), ...args], { stdio: ["ignore", "pipe", "pipe"] });
    proc.stdout.destroy();
    let err = "";
    proc.stderr.on("data", (chunk) => (err += chunk));
    proc.on("error", reject);
    proc.on("close", (code, signal) => resolve({ code, signal, err }));
  });
}
function open(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(root, "bin", "guardrail.js"), ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    proc.stdout.on("data", (chunk) => (out += chunk));
    proc.on("error", reject);
    proc.on("close", (code) => resolve({ code, out }));
  });
}

test("a closed pipe does not turn a failed check into exit code 0", async (t) => {
  const at = workspace(t, {
    "data.csv": DATA,
    "rules.json": JSON.stringify({ id_column: "ID", protected_fields: ["Name"], max_plan_age_hours: false }),
    "bad.csv": planText([["1", "Name", "Acme", "Apex", "why", "yes"]]),
    "good.csv": planText([["1", "Owner", "Dana", "Tom", "why", "yes"]]),
  });
  const check = (plan) => ["check", at(plan), "--rules", at("rules.json"), "--data", at("data.csv")];
  // With the output read to the end: 1 for the plan with a violation, 0 for the clean one.
  const read = await open(check("bad.csv"));
  assert.equal(read.code, 1);
  assert.ok(read.out.length > 0);
  assert.equal((await open(check("good.csv"))).code, 0);
  // With the output closed early, as "| head -c 0" does: the same codes, and no crash.
  for (let round = 0; round < 5; round++) {
    const failed = await closedPipe(check("bad.csv"));
    assert.deepEqual([failed.code, failed.signal, failed.err], [1, null, ""]);
    const usage = await closedPipe(["check"]);
    assert.equal(usage.code, 2);
    const clean = await closedPipe(check("good.csv"));
    assert.deepEqual([clean.code, clean.signal, clean.err], [0, null, ""]);
    const help = await closedPipe(["--help"]);
    assert.deepEqual([help.code, help.err], [0, ""]);
  }
  // A run that was refused keeps its code as well.
  const refused = await closedPipe(["apply", at("bad.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("r.json")]);
  assert.equal(refused.code, 1);
  assert.equal(fs.existsSync(at("new.csv")), false);
});

test("the lock's name is looked at before the lock is written, so a write that would go through a link never happens", (t) => {
  const at = workspace(t, { "data.csv": DATA, "rules.json": RULES, "plan.csv": planText([["1", "Owner", "Dana", "Tom", "why", "yes"]]) });
  fs.mkdirSync(at("rec"));
  const lock = path.join(at("rec"), LOCK);
  const apply = () => guardrailAt(T0, "apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipts-folder", at("rec"));
  // A system where making a file "only if it is not there" follows a link that
  // points at nothing: the write succeeds and lands on the link's target.
  const real = fs.writeFileSync;
  const lockWrites = [];
  fs.writeFileSync = function (file, ...rest) {
    if (String(file) === lock) {
      lockWrites.push(file);
      return undefined;
    }
    return real.call(fs, file, ...rest);
  };
  t.after(() => {
    fs.writeFileSync = real;
  });
  try {
    // Something sits at the lock's name: a file, a folder, or a link to nowhere.
    const kinds = [() => real.call(fs, lock, "held"), () => fs.mkdirSync(lock)];
    kinds.push(() => fs.symlinkSync(at("elsewhere.txt"), lock));
    kinds.forEach((make, index) => {
      try {
        make();
      } catch (error) {
        if (index === 2) return; // No right to make links here.
        throw error;
      }
      const refused = apply();
      assert.equal(refused.code, 1, `kind ${index}`);
      assert.match(refused.out, /is locked by another run of apply/);
      assert.deepEqual(lockWrites, [], "the write was never reached");
      assert.equal(fs.existsSync(at("new.csv")), false);
      assert.equal(fs.existsSync(at("elsewhere.txt")), false);
      assert.deepEqual(listing(at("rec")), [LOCK]);
      // The thing at the lock's name was not removed by the refused run.
      assert.ok(fs.lstatSync(lock));
      fs.rmSync(lock, { recursive: true, force: true });
    });
    // With nothing at the name the stubbed write is reached once and the run goes on.
    const fine = apply();
    assert.equal(fine.code, 0, fine.out + fine.err);
    assert.equal(lockWrites.length, 1);
  } finally {
    fs.writeFileSync = real;
  }
});

test("the newest receipt can be edited in place without the chain seeing it, --head sees it, and the documents say so", (t) => {
  const at = setup(t);
  assert.equal(nextApply(at).code, 0);
  const names = listing(at("rec")).filter((name) => /\.json$/.test(name));
  const newest = path.join(at("rec"), names[names.length - 1]);
  const intact = guardrail("verify-chain", at("rec"));
  assert.equal(intact.code, 0);
  const noted = intact.out.match(/^Newest SHA-256: ([0-9a-f]{64})$/m)[1];
  const says = "What it cannot show: that the newest receipts are all still here, or that the newest one was not edited. Someone who can write to this folder can remove the last ones, edit the newest one in place, or write a whole new chain. Note the newest SHA-256 where they cannot write, and check it later with --head.";
  assert.ok(intact.out.includes(says));
  // Move the time of the newest run back by two days, so it no longer counts for a day's limit.
  const receipt = JSON.parse(fs.readFileSync(newest, "utf8"));
  receipt.applied_at = new Date(Date.parse(receipt.applied_at) - 48 * 60 * MINUTE).toISOString();
  fs.writeFileSync(newest, JSON.stringify(receipt, null, 2) + "\n");
  const edited = guardrail("verify-chain", at("rec"));
  assert.equal(edited.code, 0, "the chain alone does not see the edit");
  assert.match(edited.out, /Result: intact/);
  assert.equal(guardrail("verify-chain", at("rec"), "--head", noted).code, 1, "--head sees it");

  const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
  const readme = read("README.md");
  const security = read("SECURITY.md");
  assert.ok(readme.includes(says));
  assert.ok(readme.includes("so removing the last one or the last few, or editing the newest one in place, leaves a chain that reads as whole"));
  assert.ok(readme.includes("What it does not show: that the newest receipts are all still there, that the newest one was not edited,"));
  assert.ok(readme.includes("Removing the newest receipts, editing the newest one in place, or writing the whole folder anew, leaves a chain that reads as whole."));
  assert.ok(security.includes("so removing it, or the last few, or editing it in place, leaves a chain that reads as whole"));
  assert.ok(security.includes("its `applied_at` moved back"));
  assert.doesNotMatch(readme + security, /can remove the last ones, or write a whole new chain/);

  // The documents claim the folder guard for every command that writes.
  assert.ok(security.includes("Every command that writes, `approve`, `apply`, `undo` and `init`, refuses an output that would land inside a receipts folder"));
  assert.ok(readme.includes("No command saves a file into a receipts folder"));
  assert.ok(read("CHANGELOG.md").includes("`undo --out` and `init --out` could name a file inside a receipts folder"));
  // A closed pipe, in the list of exit codes.
  assert.ok(readme.includes("keeps the exit code of the command"));
});
