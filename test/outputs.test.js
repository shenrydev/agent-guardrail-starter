// A run that cannot finish writes nothing: every output is checked before the
// first is written, and the files appear together or not at all.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { run } = require("../lib/cli.js");
const { guardrail, workspace, planText, DATA, RULES, FIXED_TIME } = require("../support/helpers.js");

const files = () => ({ "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
const applyAt = (at) => ["apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv")];
const listing = (at) => fs.readdirSync(path.dirname(at("x"))).sort();

// The program as it would run on another system.
function guardrailOn(platform, ...argv) {
  const out = [];
  const err = [];
  const code = run(argv, { out: (line) => out.push(line), err: (line) => err.push(line), now: () => FIXED_TIME, platform });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("apply writes no changed file when the receipt's folder does not exist", (t) => {
  const at = workspace(t, files());
  const before = listing(at);
  const result = guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", path.join(at("nodir"), "r.json"));
  assert.equal(result.code, 2);
  assert.match(result.err, /folder .*does not exist\. Nothing was written\./);
  assert.equal(fs.existsSync(at("new.csv")), false);
  assert.deepEqual(listing(at), before);

  // The same for the changed file's folder, and with --force.
  const other = guardrail(...applyAt(at), "--out", path.join(at("nodir"), "new.csv"), "--receipt", at("r.json"), "--force");
  assert.equal(other.code, 2);
  assert.deepEqual(listing(at), before);
});

test("apply with --force writes no changed file when the receipt is a dangling link to it", (t) => {
  const at = workspace(t, files());
  try {
    fs.symlinkSync(at("new.csv"), at("r.json"));
  } catch {
    return t.skip("this system does not let the test make a symbolic link");
  }
  const result = guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", at("r.json"), "--force");
  assert.equal(result.code, 2);
  assert.match(result.err, /named for two outputs/);
  assert.equal(fs.existsSync(at("new.csv")), false);

  // Without --force a link that points nowhere still counts as a file that is there.
  const plain = guardrail(...applyAt(at), "--out", at("other.csv"), "--receipt", at("r.json"));
  assert.equal(plain.code, 2);
  assert.match(plain.err, /already exists\. Use --force/);
  assert.equal(fs.existsSync(at("other.csv")), false);
  assert.equal(fs.existsSync(at("new.csv")), false);
});

test("with --force a link that points at a file not there yet is followed, and both files are written", (t) => {
  const at = workspace(t, files());
  try {
    fs.symlinkSync(at("real.json"), at("r.json"));
  } catch {
    return t.skip("this system does not let the test make a symbolic link");
  }
  const result = guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", at("r.json"), "--force");
  assert.equal(result.code, 0);
  assert.equal(fs.lstatSync(at("r.json")).isSymbolicLink(), true);
  assert.equal(JSON.parse(fs.readFileSync(at("real.json"), "utf8")).tool, "agent-guardrail-starter");
  assert.equal(guardrail("undo", at("r.json"), "--data", at("new.csv"), "--out", at("restored.csv")).code, 0);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), DATA);
});

test("an output that names a folder is refused before anything is written, with --force too", (t) => {
  const at = workspace(t, files());
  fs.mkdirSync(at("r.json"));
  [[], ["--force"]].forEach((force) => {
    const result = guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", at("r.json"), ...force);
    assert.equal(result.code, 2);
    assert.equal(fs.existsSync(at("new.csv")), false);
  });
  assert.match(guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", at("r.json"), "--force").err, /is a folder/);
});

test("a folder that cannot be written to is found before anything is written", { skip: process.platform === "win32" || (process.getuid && process.getuid() === 0) }, (t) => {
  const at = workspace(t, files());
  fs.mkdirSync(at("locked"));
  fs.chmodSync(at("locked"), 0o500);
  t.after(() => {
    if (fs.existsSync(at("locked"))) fs.chmodSync(at("locked"), 0o700);
  });
  const result = guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", path.join(at("locked"), "r.json"));
  assert.equal(result.code, 2);
  assert.match(result.err, /cannot be written to/);
  assert.equal(fs.existsSync(at("new.csv")), false);
});

test("when the second file cannot be saved, the first is taken back and a replaced file gets its old content again", (t) => {
  const at = workspace(t, files());
  // A name too long for a file. The folder is fine, so only the save itself can find this.
  const long = at("r".repeat(300) + ".json");
  const before = listing(at);
  const fresh = guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", long);
  assert.equal(fresh.code, 2);
  assert.match(fresh.err, /Nothing was written/);
  assert.deepEqual(listing(at), before);

  fs.writeFileSync(at("new.csv"), "keep me");
  const forced = guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", long, "--force");
  assert.equal(forced.code, 2);
  assert.equal(fs.readFileSync(at("new.csv"), "utf8"), "keep me");
  assert.deepEqual(listing(at), before.concat("new.csv").sort());
});

test("init saves both starter files or neither", (t) => {
  const at = workspace(t);
  const result = guardrail("init", "--out", at("rules.json"), "--plan-out", path.join(at("nodir"), "plan.csv"));
  assert.equal(result.code, 2);
  assert.deepEqual(listing(at), []);
  assert.equal(guardrail("init", "--out", at("rules.json"), "--plan-out", at("plan.csv")).code, 0);
  assert.deepEqual(listing(at), ["plan.csv", "rules.json"]);
});

test("a finished run leaves no temporary file behind, and --force replaces both outputs", (t) => {
  const at = workspace(t, files());
  assert.equal(guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", at("r.json")).code, 0);
  const first = fs.readFileSync(at("new.csv"), "utf8");
  fs.writeFileSync(at("new.csv"), "old");
  fs.writeFileSync(at("r.json"), "old");
  assert.equal(guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", at("r.json")).code, 2);
  assert.equal(fs.readFileSync(at("new.csv"), "utf8"), "old");
  assert.equal(guardrail(...applyAt(at), "--out", at("new.csv"), "--receipt", at("r.json"), "--force").code, 0);
  assert.equal(fs.readFileSync(at("new.csv"), "utf8"), first);
  assert.deepEqual(listing(at), ["data.csv", "new.csv", "plan.csv", "r.json", "rules.json"]);
});

test("where file names ignore letter case, two outputs that differ only in case are one name", (t) => {
  const at = workspace(t, files());
  ["win32", "darwin"].forEach((platform) => {
    const result = guardrailOn(platform, ...applyAt(at), "--out", at("Result.csv"), "--receipt", at("result.csv"));
    assert.equal(result.code, 2, platform);
    assert.match(result.err, /named for two outputs/);
    const asInput = guardrailOn(platform, ...applyAt(at), "--out", at("DATA.CSV"), "--receipt", at("r.json"));
    assert.equal(asInput.code, 2, platform);
    assert.match(asInput.err, /is a file being read/);
    const init = guardrailOn(platform, "init", "--out", at("Starter.JSON"), "--plan-out", at("starter.json"));
    assert.equal(init.code, 2, platform);
  });
  assert.deepEqual(listing(at), ["data.csv", "plan.csv", "rules.json"]);
});

test("where file names keep letter case, names that differ in case are two files", { skip: process.platform === "win32" || process.platform === "darwin" }, (t) => {
  const at = workspace(t, files());
  const result = guardrailOn("linux", ...applyAt(at), "--out", at("Result.csv"), "--receipt", at("result.csv"));
  assert.equal(result.code, 0);
  assert.deepEqual(listing(at), ["Result.csv", "data.csv", "plan.csv", "result.csv", "rules.json"]);
});
