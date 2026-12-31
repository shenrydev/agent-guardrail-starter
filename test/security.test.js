// Guards the promises in SECURITY.md so a later change cannot quietly break them.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cli = require("../lib/cli.js");
const csv = require("../lib/csv.js");
const cells = require("../lib/cells.js");
const hash = require("../lib/hash.js");
const { root, sample, guardrail, guardrailAt, tempDir, workspace, planText, DATA, RULES, FIXED_TIME, everyFile } = require("../support/helpers.js");

const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const sources = ["bin/guardrail.js"].concat(fs.readdirSync(path.join(root, "lib")).map((name) => "lib/" + name));
const UNSAFE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const ESC = "\u001b";

test("there are no dependencies and no install scripts", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
  assert.equal(pkg.peerDependencies, undefined);
  assert.equal(pkg.bundledDependencies, undefined);
  // The tests, and the same tests again before the maintainer publishes.
  // npm runs neither when the package is installed.
  assert.deepEqual(pkg.scripts, { test: "node --test", prepublishOnly: "node --test" });
  assert.equal(fs.existsSync(path.join(root, "package-lock.json")), false);
  assert.equal(fs.existsSync(path.join(root, "node_modules")), false);
});

test("the published package holds only the program, the samples, the skill and the documents", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.deepEqual(pkg.files, ["bin", "lib", "sample", "skills", "SECURITY.md", "CHANGELOG.md"]);
  assert.deepEqual(pkg.bin, { guardrail: "bin/guardrail.js" });
  assert.equal(pkg.engines.node, ">=20");
  assert.equal(pkg.version, "0.4.0");
  assert.match(pkg.repository.url, /^git\+https:\/\/github\.com\/shenrydev\/agent-guardrail-starter\.git$/);
  const security = read("SECURITY.md");
  sources.forEach((file) => assert.ok(security.includes("`" + file + "`"), `SECURITY.md does not list ${file}`));
});

test("the code loads only the file system, path and hashing modules, and its own files", () => {
  sources.forEach((file) => {
    const code = read(file);
    for (const found of code.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)) {
      const name = found[1];
      const own = name.startsWith("./") || name.startsWith("../");
      // Only the command line file may load the file system and path modules,
      // and only the hashing file may load node:crypto.
      const fine = own || (file === "lib/cli.js" && (name === "node:fs" || name === "node:path")) || (file === "lib/hash.js" && name === "node:crypto");
      assert.ok(fine, `${file} loads ${name}`);
    }
    assert.doesNotMatch(code, /require\(\s*[^"'\s]/, `${file} loads a module by a computed name`);
    assert.doesNotMatch(code, /\bimport\s*\(/, `${file} uses dynamic import`);
    assert.doesNotMatch(code, /^\s*import\s/m, `${file} uses import`);
  });
});

test("node:crypto is used for SHA-256 hashing and nothing else", () => {
  const code = read("lib/hash.js");
  const uses = code.match(/crypto\.\w+/g);
  assert.deepEqual(uses, ["crypto.createHash"]);
  assert.match(code, /createHash\("sha256"\)/);
  assert.equal(hash.sha256(Buffer.from("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("the code cannot reach the network, run programs, or run text as code", () => {
  const banned = [
    /\bfetch\s*\(/,
    /XMLHttpRequest|WebSocket/,
    /node:(http|https|http2|net|tls|dgram|dns|child_process|worker_threads|vm|cluster|inspector|repl)/,
    /["'](http|https|http2|net|tls|dgram|dns|child_process|worker_threads|vm|cluster|inspector|repl)["']/,
    /\beval\s*\(/,
    /new\s+Function\b/,
    /process\.env/,
    /process\.binding|process\.dlopen/,
    /https?:\/\//,
  ];
  sources.forEach((file) => {
    const code = read(file);
    banned.forEach((pattern) => assert.doesNotMatch(code, pattern, `${file} matches ${pattern}`));
  });
});

test("only the command line file touches the file system, and it has exactly one function that writes outputs and one that takes and removes the lock of a receipts folder", () => {
  sources.forEach((file) => {
    const code = read(file);
    const writes = code.match(/fs\.(writeFile|appendFile|rm|unlink|rename|copyFile|cp|mkdir|mkdtemp|chmod|chown|symlink|link|truncate|utimes|open|write|createWriteStream)\w*/g) || [];
    // The one writer saves each file under a temporary name, gives it its real
    // name, and takes its own steps back when a later one fails.
    if (file === "lib/cli.js") assert.deepEqual(Array.from(new Set(writes)).sort(), ["fs.renameSync", "fs.unlinkSync", "fs.writeFileSync"]);
    else {
      assert.deepEqual(writes, [], `${file} writes to disk`);
      assert.doesNotMatch(code, /\bfs\./, `${file} touches the file system`);
    }
  });
  const code = read("lib/cli.js");
  const functions = code.split(/\n(?=function |class |const \w+ = )/).filter((block) => /fs\.(writeFileSync|renameSync|unlinkSync)/.test(block));
  assert.equal(functions.length, 2);
  // The lock of a receipts folder: one write that fails when the name is
  // taken, and one delete, both of the lock file's own name and nothing else.
  const locker = functions.filter((block) => /^function lockFolder\(/.test(block));
  assert.equal(locker.length, 1);
  assert.deepEqual(locker[0].match(/fs\.\w+\([^,)]+/g), ["fs.lstatSync(lock", "fs.writeFileSync(lock", "fs.unlinkSync(lock"]);
  assert.match(locker[0], /const lock = path\.join\(folder, LOCK_NAME\);/);
  assert.equal((locker[0].match(/\block = /g) || []).length, 1);
  assert.match(locker[0], /fs\.writeFileSync\(lock, [^\n]*\{ flag: "wx", mode: 0o600 \}\);/);
  assert.match(code, /\nconst LOCK_NAME = "\.guardrail\.lock";\n/);
  // The lock is released in a finally, so it goes however the run ends.
  assert.match(code, /\} finally \{\n\s+if \(held\.release !== null\) held\.release\(\);\n\s+\}/);
  functions.splice(functions.indexOf(locker[0]), 1);
  assert.match(functions[0], /^function saveFiles\(/);
  // The one writer always checks its targets first, and only ever writes to,
  // renames or removes a name it made itself or the checked place of an output.
  assert.match(functions[0], /guardOutput\(file\.target, session, /);
  (functions[0].match(/fs\.\w+\(([^,)]+)/g) || []).forEach((call) => assert.match(call, /\((job\.(temp|old|landing)|file)$/, call));
});

test("files over 50 MB are refused, whichever file it is", (t) => {
  assert.equal(cli.MAX_FILE_BYTES, 50 * 1024 * 1024);
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
  const big = at("big.csv");
  fs.writeFileSync(big, "ID,Name\n1,x\n");
  fs.truncateSync(big, cli.MAX_FILE_BYTES + 1);
  const asData = guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", big);
  assert.equal(asData.code, 2);
  assert.match(asData.err, /is over 50 MB/);
  const asPlan = guardrail("check", big, "--rules", at("rules.json"), "--data", at("data.csv"));
  assert.equal(asPlan.code, 2);
  assert.match(asPlan.err, /is over 50 MB/);
  const asReceipt = guardrail("undo", big, "--data", at("data.csv"), "--out", at("o.csv"));
  assert.equal(asReceipt.code, 2);
  assert.match(asReceipt.err, /is over 50 MB/);
  fs.writeFileSync(at("bigrules.json"), JSON.stringify({ id_column: "ID", protected_fields: ["x".repeat(70000)] }));
  assert.match(guardrail("check", at("plan.csv"), "--rules", at("bigrules.json"), "--data", at("data.csv")).err, /64 KB/);
});

test("a data file or a plan with more than 500,000 rows is refused, not cut short", (t) => {
  assert.equal(cli.MAX_ROWS, 500000);
  const lines = ["ID,Owner"];
  for (let i = 1; i <= cli.MAX_ROWS + 1; i++) lines.push(i + ",x");
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "x", "y", "why", "yes"]]), "rules.json": JSON.stringify({ id_column: "ID" }), "big.csv": lines.join("\n") + "\n" });
  const result = guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("big.csv"));
  assert.equal(result.code, 2);
  assert.match(result.err, /has more than 500,000 records/);
  lines.pop();
  fs.writeFileSync(at("fits.csv"), lines.join("\n") + "\n");
  assert.equal(guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("fits.csv")).code, 0);
  const plan = ["record_id,field,old_value,new_value,reason,approved"];
  for (let i = 1; i <= cli.MAX_ROWS + 1; i++) plan.push(i + ",Owner,x,y,why,");
  fs.writeFileSync(at("bigplan.csv"), plan.join("\n") + "\n");
  const asPlan = guardrail("check", at("bigplan.csv"), "--rules", at("rules.json"), "--data", at("fits.csv"));
  assert.equal(asPlan.code, 2);
  assert.match(asPlan.err, /has more than 500,000 rows/);
});

test("files that are not text are refused", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
  fs.writeFileSync(at("binary.csv"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0xff, 0xfe]));
  ["binary.csv"].forEach((name) => {
    assert.equal(guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at(name)).code, 2);
    assert.equal(guardrail("check", at(name), "--rules", at("rules.json"), "--data", at("data.csv")).code, 2);
    assert.equal(guardrail("check", at("plan.csv"), "--rules", at(name), "--data", at("data.csv")).code, 2);
    assert.equal(guardrail("undo", at(name), "--data", at("data.csv"), "--out", at("o.csv")).code, 2);
  });
});

test("an output never replaces a file being read or an existing file by accident", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
  const base = ["apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv")];
  const before = ["plan.csv", "data.csv", "rules.json"].map((name) => fs.readFileSync(at(name), "utf8"));
  const unchanged = () => ["plan.csv", "data.csv", "rules.json"].forEach((name, index) => assert.equal(fs.readFileSync(at(name), "utf8"), before[index]));

  ["data.csv", "plan.csv", "rules.json"].forEach((name) => {
    const asOut = guardrail(...base, "--out", at(name), "--receipt", at("r.json"), "--force");
    assert.equal(asOut.code, 2);
    assert.match(asOut.err, /is a file being read/);
    const asReceipt = guardrail(...base, "--out", at("n.csv"), "--receipt", at(name), "--force");
    assert.equal(asReceipt.code, 2);
    assert.match(asReceipt.err, /is a file being read/);
  });
  // Nothing is written when the second output is refused.
  assert.equal(fs.existsSync(at("n.csv")), false);
  unchanged();

  const same = guardrail(...base, "--out", at("same.csv"), "--receipt", at("same.csv"));
  assert.equal(same.code, 2);
  assert.match(same.err, /named for two outputs/);
  assert.equal(fs.existsSync(at("same.csv")), false);

  fs.writeFileSync(at("taken.json"), "keep me");
  const blocked = guardrail(...base, "--out", at("n.csv"), "--receipt", at("taken.json"));
  assert.equal(blocked.code, 2);
  assert.match(blocked.err, /already exists\. Use --force/);
  assert.equal(fs.readFileSync(at("taken.json"), "utf8"), "keep me");
  assert.equal(fs.existsSync(at("n.csv")), false);
  assert.equal(guardrail(...base, "--out", at("n.csv"), "--receipt", at("taken.json"), "--force").code, 0);
  unchanged();
});

test("an output cannot reach a file being read through a symbolic link", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
  try {
    fs.symlinkSync(at("data.csv"), at("link.csv"));
  } catch {
    return t.skip("this system does not let the test make a symbolic link");
  }
  const result = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("link.csv"), "--receipt", at("r.json"), "--force");
  assert.equal(result.code, 2);
  assert.match(result.err, /is a file being read/);
  assert.equal(fs.readFileSync(at("data.csv"), "utf8"), DATA);
});

test("an output cannot reach a file being read through a hard link", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
  try {
    fs.linkSync(at("data.csv"), at("hard.csv"));
    fs.linkSync(at("plan.csv"), at("hardplan.csv"));
  } catch {
    return t.skip("this file system does not let the test make a hard link");
  }
  if (fs.statSync(at("data.csv"), { bigint: true }).ino === 0n) return t.skip("this file system gives files no number");
  const base = ["apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv")];
  const asOut = guardrail(...base, "--out", at("hard.csv"), "--receipt", at("r.json"), "--force");
  assert.equal(asOut.code, 2);
  assert.match(asOut.err, /is a file being read/);
  const asReceipt = guardrail(...base, "--out", at("n.csv"), "--receipt", at("hardplan.csv"), "--force");
  assert.equal(asReceipt.code, 2);
  assert.equal(fs.readFileSync(at("data.csv"), "utf8"), DATA);
  assert.equal(fs.existsSync(at("n.csv")), false);
  const approve = guardrail("approve", at("plan.csv"), "--all", "--out", at("hardplan.csv"), "--force");
  assert.equal(approve.code, 2);
});

test("saved files can be read only by their owner", { skip: process.platform === "win32" }, (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", ""]]), "data.csv": DATA, "rules.json": RULES });
  guardrail("approve", at("plan.csv"), "--all", "--out", at("approved.csv"));
  guardrail("apply", at("approved.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv"));
  guardrail("init", "--out", at("starter.json"), "--plan-out", at("starter.csv"));
  ["approved.csv", "new.csv", "receipt.json", "restored.csv", "starter.json", "starter.csv"].forEach((name) => {
    assert.equal(fs.statSync(at(name)).mode & 0o777, 0o600, name);
  });
});

// A plan, a data file and a rules file full of things a terminal would act on.
function hostileFiles(t) {
  const bad = `${ESC}[2J${ESC}[31m\u0007\u202e\u2066${ESC}]0;owned\u0007\u009b31m\u0085`;
  const data = `ID,Na${ESC}[1mme,Owner\n1,Acme${bad},Dana${bad}\n2,Bolt,Marcus\n3${bad},Crane,Priya\n`;
  const plan = planText([
    ["1", "Owner", `Dana${bad}`, `Priya${bad}`, `why${bad}`, "yes"],
    ["2", `Own${bad}er`, "Marcus", "x", `r${bad}`, ""],
    [`9${bad}`, "Owner", `a${bad}`, `b${bad}`, "", `may${bad}be`],
    [`3${bad}`, "Owner", "Priya", `Dana${bad}`, "ok", "yes"],
  ]);
  const rules = JSON.stringify({ id_column: "ID", allowed_values: { Owner: ["Dana", `Priya${bad}`, `Dana${bad}`] }, require_reason: true, max_plan_age_hours: false });
  return workspace(t, { "plan.csv": plan, "data.csv": data, "rules.json": rules });
}

test("terminal control characters in any file are never printed, by any command or format", (t) => {
  const at = hostileFiles(t);
  const files = ["--rules", at("rules.json"), "--data", at("data.csv")];
  const runs = [
    guardrail("check", at("plan.csv"), ...files),
    guardrail("check", at("plan.csv"), ...files, "--format", "markdown"),
    guardrail("check", at("plan.csv"), ...files, "--json"),
    guardrail("check", at("plan.csv"), ...files, "--approved-only"),
    guardrail("preview", at("plan.csv"), ...files, "--label", `Na${ESC}[1mme`),
    guardrail("preview", at("plan.csv"), ...files, "--format", "markdown", "--label", "Owner"),
    guardrail("preview", at("plan.csv"), ...files, "--json"),
    guardrail("preview", at("plan.csv"), "--id", "ID", "--data", at("data.csv")),
    guardrail("approve", at("plan.csv"), "--all", ...files, "--out", at("approved.csv")),
    guardrail("apply", at("plan.csv"), ...files, "--dry-run"),
    guardrail("apply", at("plan.csv"), ...files, "--dry-run", "--json"),
    guardrail("apply", at("plan.csv"), ...files, "--out", at("new.csv"), "--receipt", at("receipt.json")),
    guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv")),
    guardrail("undo", at("receipt.json"), "--data", at("data.csv"), "--out", at("r2.csv"), "--allow-changed"),
    guardrail("undo", at("receipt.json"), "--data", at("data.csv"), "--out", at("r3.csv"), "--allow-changed", "--json"),
    guardrail("undo", at("receipt.json"), "--data", at("data.csv"), "--out", at("r4.csv")),
    guardrail("check", at(`pl${ESC}[31man.csv`), ...files),
    guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), `--bo${ESC}[31mgus`),
    guardrail(`che${ESC}[31mck`, at("plan.csv")),
    guardrail("init", "--id", `ID${ESC}[31m\u202e`),
    guardrail("preview", at("plan.csv"), "--id", `No${ESC}[31mpe`, "--data", at("data.csv")),
    guardrail("approve", at("plan.csv"), "--fields", `No${ESC}[31mpe`, "--out", at("a2.csv")),
  ];
  runs.forEach((result, index) => {
    assert.doesNotMatch(result.out, UNSAFE, `run ${index} printed a control character`);
    assert.doesNotMatch(result.err, UNSAFE, `run ${index} printed a control character to the error stream`);
  });
  // The runs did real work: the hostile rows were checked and applied.
  assert.match(runs[0].out, /Rows checked: 4/);
  assert.equal(runs[11].code, 0);
  assert.equal(runs[12].code, 0);
  assert.ok(fs.readFileSync(at("restored.csv")).equals(fs.readFileSync(at("data.csv"))));
});

test("the receipt and JSON output hold control characters only in escaped form, and read back whole", (t) => {
  const at = hostileFiles(t);
  guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  const text = fs.readFileSync(at("receipt.json"), "utf8");
  assert.doesNotMatch(text, UNSAFE);
  const receipt = JSON.parse(text);
  assert.match(receipt.changes[0].new_value, /\u001b\[2J/);
  assert.match(receipt.changes[0].reason, /\u202e/);
});

test("Markdown output cannot be broken or given markup by a cell", (t) => {
  const evil = '<script>alert(1)</script> | [x](http://bad.example) `c` # h ![i](z)';
  const plan = `record_id,field,old_value,new_value,reason,approved\n1,Owner,Dana,"${evil}","${evil}",\n`;
  const at = workspace(t, { "plan.csv": plan, "data.csv": DATA, "rules.json": JSON.stringify({ id_column: "ID", allowed_values: { Owner: ["Dana"] } }) });
  [guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--format", "markdown"), guardrail("preview", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--format", "markdown")].forEach((result) => {
    assert.doesNotMatch(result.out, /<script>/);
    assert.doesNotMatch(result.out, /[^\\]\[x\]/);
    assert.doesNotMatch(result.out, /[^\\]`c/);
    assert.doesNotMatch(result.out, /[^\\]!\[/);
    result.out.split("\n").filter((line) => line.startsWith("| 1 ") || line.startsWith("| 2 ")).forEach((line) => {
      const bars = line.replace(/\\\\/g, "").replace(/\\\|/g, "").split("|").length - 1;
      assert.ok(bars === 6 || bars === 9, line);
    });
  });
});

test("every cell this tool writes into a CSV is made safe, and plain signed numbers and phone numbers are left alone", (t) => {
  const data = "ID,Note,Phone,Amount\n1,a,555-0101,5\n2,b,555-0102,6\n3,c,555-0103,7\n4,d,555-0104,8\n5,e,555-0105,9\n6,f,555-0106,10\n7,g,555-0107,11\n";
  const rows = [
    ["1", "Note", "a", "=cmd|' /C calc'!A0", "why", "yes"],
    ["2", "Note", "b", "@SUM(1+1)", "why", "yes"],
    ["3", "Note", "c", "+cmd", "why", "yes"],
    ["4", "Note", "d", "-2+3", "why", "yes"],
    ["5", "Note", "e", '"\tTAB"', "why", "yes"],
    ["6", "Phone", "555-0106", "+1 555 010 0142", "why", "yes"],
    ["7", "Amount", "11", "-40", "why", "yes"],
    ["1", "Amount", "5", "+12.5", "why", "yes"],
  ];
  const at = workspace(t, { "plan.csv": planText(rows), "data.csv": data, "rules.json": JSON.stringify({ id_column: "ID", max_plan_age_hours: false }) });
  const result = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(result.code, 0);
  assert.match(result.out, /Made safe: 5 new values/);
  const table = csv.parse(fs.readFileSync(at("new.csv"), "utf8"));
  assert.deepEqual(table.rows.map((row) => row[1]), ["'=cmd|' /C calc'!A0", "'@SUM(1+1)", "'+cmd", "'-2+3", "'\tTAB", "f", "g"]);
  assert.equal(table.rows[5][2], "+1 555 010 0142");
  assert.equal(table.rows[6][3], "-40");
  assert.equal(table.rows[0][3], "+12.5");
  table.rows.forEach((row) => row.forEach((cell) => assert.equal(csv.safeCell(cell), cell)));
  // The receipt holds what was asked for and what was written.
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  assert.equal(receipt.changes[1].new_value, "@SUM(1+1)");
  assert.equal(receipt.changes[1].written_value, "'@SUM(1+1)");
  // And undo still gives back the original bytes.
  assert.equal(guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv")).code, 0);
  assert.ok(fs.readFileSync(at("restored.csv")).equals(fs.readFileSync(at("data.csv"))));
});

test("the approved plan and the empty plan are saved through the safe serializer", (t) => {
  const plan = 'record_id,field,old_value,new_value,reason,approved,=extra\n=1+1,@f,+old,-new,"=HYPERLINK(""http://bad.example"")",,\t\n';
  const at = workspace(t, { "plan.csv": plan });
  assert.equal(guardrail("approve", at("plan.csv"), "--all", "--out", at("approved.csv")).code, 0);
  const saved = csv.parse(fs.readFileSync(at("approved.csv"), "utf8"));
  saved.headers.concat(saved.rows[0]).forEach((cell) => assert.equal(csv.safeCell(cell), cell, cell));
  assert.equal(saved.rows[0][0], "'=1+1");
  guardrail("init", "--plan-out", at("empty.csv"));
  assert.equal(fs.readFileSync(at("empty.csv"), "utf8"), "record_id,field,old_value,new_value,reason,approved\r\n");
  const code = read("lib/cli.js");
  assert.equal((code.match(/csv\.serialize\(/g) || []).length, 1, "whole CSV files are built in one place");
});

test("cells the plan does not touch are copied byte for byte, so undo is exact even when the export holds formula-like cells", (t) => {
  const data = "ID,Note,Owner\n1,=SUM(A1:A2),Dana\n2,@handle,Marcus\n3,-dash,Priya\n";
  const at = workspace(t, { "plan.csv": planText([["2", "Owner", "Marcus", "Priya", "why", "yes"]]), "data.csv": data, "rules.json": JSON.stringify({ id_column: "ID", max_plan_age_hours: false }) });
  assert.equal(guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json")).code, 0);
  assert.equal(fs.readFileSync(at("new.csv"), "utf8"), data.replace("Marcus", "Priya"));
  assert.equal(guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv")).code, 0);
  assert.ok(fs.readFileSync(at("restored.csv")).equals(Buffer.from(data)));
});

test("undo never writes a formula-like cell, even one that was in the original, and says the file then differs", (t) => {
  const data = "ID,Note,Owner\n1,=SUM(A1:A2),Dana\n2,x,Marcus\n";
  const at = workspace(t, { "plan.csv": planText([["1", "Note", "=SUM(A1:A2)", "plain note", "why", "yes"], ["2", "Owner", "Marcus", "Priya", "why", "yes"]]), "data.csv": data, "rules.json": JSON.stringify({ id_column: "ID", max_plan_age_hours: false }) });
  assert.equal(guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json")).code, 0);
  const result = guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv"));
  assert.equal(result.code, 0);
  assert.match(result.out, /Restored: 2 of 2 changes/);
  assert.match(result.out, /Made safe: 1 restored value was not put back character for character/);
  assert.match(result.out, /This is not byte for byte the original export/);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), data.replace("=SUM", "'=SUM"));
});

test("a forged receipt cannot add cells, rows or formulas to the restored file", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"], ["2", "Owner", "Marcus", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
  guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  // The text of the old cell is swapped for one that would spill into new cells and a new row.
  receipt.changes[0].old_raw = 'Dana,INJECTED,x,y\n99,Evil,=cmd(),z,w';
  // And an old value that a spreadsheet would run.
  receipt.changes[1].old_value = "=HYPERLINK(\"http://bad.example\")";
  receipt.changes[1].old_raw = "=HYPERLINK(\"http://bad.example\")";
  fs.writeFileSync(at("receipt.json"), JSON.stringify(receipt));
  const result = guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv"));
  assert.equal(result.code, 0);
  assert.match(result.out, /Made safe: 2 restored values were not put back character for character/);
  const table = cells.parse(fs.readFileSync(at("restored.csv"), "utf8"));
  assert.equal(table.rows.length, 4);
  assert.deepEqual(table.rows[0], ["1", "Acme", "Dana", "Prospect", "555-0101"]);
  assert.equal(table.rows[1][2], "'=HYPERLINK(\"http://bad.example\")");
  assert.doesNotMatch(fs.readFileSync(at("restored.csv"), "utf8"), /INJECTED|Evil/);
});

test("a receipt is tied to one file by its hash: another file, or the same file edited, is refused", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
  guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  fs.writeFileSync(at("other.csv"), fs.readFileSync(at("new.csv"), "utf8") + " ");
  const result = guardrail("undo", at("receipt.json"), "--data", at("other.csv"), "--out", at("restored.csv"));
  assert.equal(result.code, 1);
  assert.match(result.out, /Refused/);
  assert.equal(fs.existsSync(at("restored.csv")), false);
});

test("a plan changed after it was approved is refused when its hash is given, and the receipt always records the hash of the plan that ran", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", ""], ["2", "Owner", "Marcus", "Priya", "why", ""]]), "data.csv": DATA, "rules.json": RULES });
  const approved = guardrail("approve", at("plan.csv"), "--records", "1", "--out", at("approved.csv"));
  const sha = /SHA-256: ([0-9a-f]{64})/.exec(approved.out)[1];
  // Someone, or something, flips the second row to yes after the approval.
  const saved = fs.readFileSync(at("approved.csv"), "utf8");
  assert.ok(saved.includes("why,no,,"));
  fs.writeFileSync(at("approved.csv"), saved.replace("why,no,,", "why,yes,2026-01-02T03:04:05.000Z,none"));
  const base = ["apply", at("approved.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json")];
  const refused = guardrail(...base, "--plan-sha256", sha);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /is not the file that was approved/);
  assert.equal(fs.existsSync(at("new.csv")), false);
  // Without the hash the tool cannot know, but the receipt shows which plan ran.
  assert.equal(guardrail(...base).code, 0);
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  assert.notEqual(receipt.plan.sha256, sha);
  assert.equal(receipt.plan.sha256, hash.sha256(fs.readFileSync(at("approved.csv"))));
  // A bare yes, with the two approval cells left blank, is refused even without the hash.
  fs.writeFileSync(at("approved.csv"), saved.replace("why,no,,", "why,yes,,"));
  const bare = guardrail(...base, "--force");
  assert.equal(bare.code, 1);
  assert.match(bare.out, /^Refused: The approved rows do not agree on the data file they were approved against\./);
});

test("headers and JSON keys named after object internals are only names", (t) => {
  const data = "__proto__,constructor,prototype,toString\n1,a,b,c\n2,d,e,f\n";
  const rules = '{"id_column":"__proto__","protected_fields":["prototype"],"allowed_values":{"constructor":["ok","__proto__"],"toString":["x"]},"forbid_blanking":["constructor"],"max_plan_age_hours":false}';
  const rows = [["1", "constructor", "a", "ok", "why", "yes"], ["2", "constructor", "d", "__proto__", "why", "yes"], ["1", "toString", "c", "x", "why", "yes"], ["2", "prototype", "e", "z", "why", ""], ["1", "__proto__", "1", "9", "why", ""]];
  const at = workspace(t, { "plan.csv": planText(rows), "data.csv": data, "rules.json": rules });
  const checked = guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--json");
  const model = JSON.parse(checked.out);
  assert.deepEqual(model.rows.map((row) => row.violations.map((violation) => violation.code)), [[], [], [], ["protected_field"], ["protected_field"]]);
  assert.deepEqual(model.changes_per_field.map((entry) => entry.field).sort(), ["__proto__", "constructor", "prototype", "toString"]);
  const applied = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(applied.code, 0);
  assert.equal(fs.readFileSync(at("new.csv"), "utf8"), "__proto__,constructor,prototype,toString\n1,ok,b,x\n2,__proto__,e,f\n");
  assert.equal(guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv")).code, 0);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), data);
  assert.equal(guardrail("preview", at("plan.csv"), "--id", "__proto__", "--data", at("data.csv"), "--label", "constructor").code, 0);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.keys(Object.prototype).length, 0);
});

test("a rules file or a receipt with a __proto__ key pollutes nothing and is refused", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": '{"id_column":"ID","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}' });
  const result = guardrail("check", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"));
  assert.equal(result.code, 2);
  assert.match(result.err, /is not a rule this tool knows/);
  fs.writeFileSync(at("receipt.json"), '{"__proto__":{"polluted":true},"tool":"agent-guardrail-starter"}');
  assert.equal(guardrail("undo", at("receipt.json"), "--data", at("data.csv"), "--out", at("o.csv")).code, 2);
  assert.equal({}.polluted, undefined);
});

test("option names cannot reach built-in object properties", () => {
  ["--__proto__", "--constructor", "--hasOwnProperty", "--toString", "--prototype"].forEach((name) => {
    assert.throws(() => cli.parseArgs(["check", name]), cli.UsageError);
    assert.throws(() => cli.parseArgs(["check", name + "=x"]), cli.UsageError);
    assert.equal(guardrail("check", "p.csv", name).code, 2);
  });
  ["__proto__", "constructor", "toString"].forEach((command) => assert.equal(guardrail(command, "p.csv").code, 2));
});

test("a rules file cannot name a file, approve a row or turn on --force", (t) => {
  ["out", "receipt", "data", "plan", "force", "approved", "dry_run", "allow_changed", "plan_sha256"].forEach((key) => {
    const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", ""]]), "data.csv": DATA, "rules.json": JSON.stringify({ id_column: "ID", [key]: "x" }) });
    const result = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("n.csv"), "--receipt", at("r.json"));
    assert.equal(result.code, 2, key);
    assert.equal(fs.existsSync(at("n.csv")), false);
  });
});

test("the only check a rules file can turn off is the age limit on an approval, and only with the word false", (t) => {
  // A plan as version 0.1.0 approved it: a yes and no approval time.
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA });
  const apply = (limit) => {
    fs.writeFileSync(at("rules.json"), `{"id_column":"ID","max_plan_age_hours":${limit}}`);
    return guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("n.csv"), "--receipt", at("r.json"));
  };
  // Anything that might be meant as "off" but is not the word false stops the run as a mistake.
  ["0", "null", '""', '"false"', '"off"', "true", "-1", "[]", "{}", "8761", "1e999"].forEach((limit) => {
    const result = apply(limit);
    assert.equal(result.code, 2, limit);
    assert.match(result.err, /"max_plan_age_hours" must be a number above 0 and up to 8760, or false to turn the age limit off\./);
    assert.equal(fs.existsSync(at("n.csv")), false);
  });
  // With a limit, by a number or by leaving the rule out, the plan is refused: its age is not known.
  ["24", "8760", "0.001"].forEach((limit) => {
    assert.equal(apply(limit).code, 1, limit);
    assert.equal(fs.existsSync(at("n.csv")), false);
  });
  fs.writeFileSync(at("rules.json"), '{"id_column":"ID"}');
  const byDefault = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("n.csv"), "--receipt", at("r.json"));
  assert.equal(byDefault.code, 1);
  assert.match(byDefault.out, /has no approval time/);
  assert.equal(fs.existsSync(at("n.csv")), false);
  // Only false lets it through, and the run says the limit is off.
  const off = apply("false");
  assert.equal(off.code, 0);
  assert.match(off.out, /No age limit: the rules turn it off\./);
  // No command line option touches the limit.
  assert.doesNotMatch(guardrail("--help").out, /--(max-age|no-expiry|ignore-age|allow-expired|allow-old)/);
  assert.equal(guardrail("apply", at("plan.csv"), "--allow-expired").code, 2);
});

test("an approval cannot be kept alive by its own cells: no time, a future time and a changed data file are all refused", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", ""]]), "data.csv": DATA, "rules.json": JSON.stringify({ id_column: "ID" }) });
  const files = ["--rules", at("rules.json"), "--data", at("data.csv")];
  const approved = guardrail("approve", at("plan.csv"), "--all", ...files, "--out", at("approved.csv"));
  assert.equal(approved.code, 0);
  const text = fs.readFileSync(at("approved.csv"), "utf8");
  const stamp = FIXED_TIME.toISOString();
  assert.ok(text.includes(stamp));
  const run = (now) => guardrailAt(now, "apply", at("approved.csv"), ...files, "--out", at("n.csv"), "--receipt", at("r.json"));
  const later = FIXED_TIME.getTime() + 48 * 60 * 60 * 1000;
  assert.match(run(later).out, /^Refused: The plan was approved 2 days ago/);
  // Each way of editing the stamp so that it looks young fails too.
  [text.replace(stamp, ""), text.replace(stamp, "2999-01-01T00:00:00.000Z"), text.replace(stamp, "never"), text.replace(stamp, new Date(later).toISOString().slice(0, 19) + "Z")].forEach((edited) => {
    fs.writeFileSync(at("approved.csv"), edited);
    const result = run(later);
    assert.equal(result.code, 1);
    assert.match(result.out, /^Refused: /);
    assert.equal(fs.existsSync(at("n.csv")), false);
    assert.equal(fs.existsSync(at("r.json")), false);
  });
  // A fresh approval on a data file that then changes is refused as well.
  fs.writeFileSync(at("approved.csv"), text);
  fs.writeFileSync(at("data.csv"), DATA + "5,Echo,Dana,Prospect,555-0105\n");
  const moved = run(FIXED_TIME.getTime());
  assert.equal(moved.code, 1);
  assert.match(moved.out, /The data file is not the one the plan was approved against/);
  assert.equal(fs.existsSync(at("n.csv")), false);
});

test("nothing is written by check, preview, a dry run or a refused run", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"], ["2", "Name", "Bolt", "x", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
  const dir = path.dirname(at("plan.csv"));
  const before = fs.readdirSync(dir).sort();
  const files = ["--rules", at("rules.json"), "--data", at("data.csv")];
  guardrail("check", at("plan.csv"), ...files);
  guardrail("preview", at("plan.csv"), ...files);
  guardrail("apply", at("plan.csv"), ...files, "--dry-run");
  guardrail("apply", at("plan.csv"), ...files, "--out", at("n.csv"), "--receipt", at("r.json"));
  guardrail("init");
  assert.deepEqual(fs.readdirSync(dir).sort(), before);
});

test("the sample files use only reserved example domains and phone numbers", () => {
  ["accounts.csv", "plan.csv", "plan-clean.csv", "rules.json"].forEach((name) => {
    const text = fs.readFileSync(sample(name), "utf8");
    (text.match(/[\w.-]+@[\w.-]+|\b[\w-]+\.(?:com|net|org|io|co|example)\b/g) || []).forEach((found) => assert.match(found, /\.example$/, `${name}: ${found}`));
    (text.match(/\b\d{3}-\d{4}\b/g) || []).forEach((phone) => assert.match(phone, /^555-01\d\d$/, `${name}: ${phone}`));
  });
  assert.match(fs.readFileSync(sample("accounts.csv"), "utf8"), /555-01\d\d/);
});

test("the test workflow is read only and pinned to a commit", () => {
  const workflow = read(".github/workflows/test.yml");
  assert.match(workflow, /permissions:\n {2}contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  (workflow.match(/uses: .+/g) || []).forEach((line) => assert.match(line, /@[0-9a-f]{40}\b/, line));
  assert.match(workflow, /ubuntu-latest, windows-latest/);
});

test("no bundled packages, no encoded blobs and no code built from text", () => {
  sources.forEach((file) => {
    const code = read(file);
    assert.doesNotMatch(code, /[A-Za-z0-9+/]{120,}/, `${file} holds a long encoded string`);
    assert.doesNotMatch(code, /\batob\s*\(|Buffer\.from\([^)]*["']base64["']/, `${file} decodes base64`);
    assert.doesNotMatch(code, /setTimeout\s*\(\s*["'`]|setInterval\s*\(\s*["'`]/, `${file} runs text on a timer`);
    code.split("\n").forEach((line) => assert.ok(line.length < 500, `${file} has a very long line`));
  });
});

test("no file in the repository holds a long dash", () => {
  everyFile(root).forEach((file) => {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /[\u2012\u2013\u2014\u2015\u2212]/, path.relative(root, file));
  });
});

test("the skill has only a name and a description up front, and names no vendor", () => {
  const skill = read("skills/safe-crm-changes/SKILL.md");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill);
  assert.ok(front, "the skill starts with front matter");
  const keys = front[1].split("\n").filter((line) => /^\S/.test(line)).map((line) => line.split(":")[0]);
  assert.deepEqual(keys, ["name", "description"]);
  assert.match(front[1], /^name: safe-crm-changes$/m);
  assert.doesNotMatch(skill, /claude|anthropic|openai|gpt|gemini|copilot|cursor|salesforce|hubspot|llm/i);
  ["guardrail check", "guardrail preview", "guardrail approve", "guardrail apply", "guardrail undo"].forEach((command) => assert.ok(skill.includes(command), command));
});

test("a plan or a data file with a quoted cell that is never closed is refused", (t) => {
  const open = 'record_id,field,old_value,new_value,reason,approved\n1,Owner,Dana,"Priya,why,yes\n2,Owner,Marcus,Priya,why,yes\n';
  const at = workspace(t, { "plan.csv": open, "good.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "open.csv": 'ID,Name,Owner\n1,"Acme,Dana\n', "rules.json": RULES });
  const asPlan = guardrail("apply", at("plan.csv"), "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at("n.csv"), "--receipt", at("r.json"));
  assert.equal(asPlan.code, 2);
  assert.match(asPlan.err, /never closed/);
  const asData = guardrail("check", at("good.csv"), "--rules", at("rules.json"), "--data", at("open.csv"));
  assert.equal(asData.code, 2);
  assert.match(asData.err, /never closed/);
  assert.equal(fs.existsSync(at("n.csv")), false);
});

test("SECURITY.md counts the source files correctly", () => {
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen"];
  assert.ok(read("SECURITY.md").includes(`It is ${words[sources.length]} small files`), `there are ${sources.length} source files`);
});
