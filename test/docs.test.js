// Keeps the documents true to what the program does.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { root, sample, guardrail, workspace } = require("../support/helpers.js");
const { version } = require("../package.json");

const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const files = ["--rules", sample("rules.json"), "--data", sample("accounts.csv")];
// The README shows paths as typed from the repository folder.
// Markdown output writes a backslash as two, so a Windows path is put back to one before it is compared.
const asTyped = (text) => text.split("\\\\").join("\\").split(root + path.sep).join("").split(path.sep).join("/");

test("the README shows the real output of check on the sample plan", () => {
  const result = guardrail("check", sample("plan.csv"), ...files);
  assert.ok(read("README.md").includes(asTyped(result.out)));
});

test("the README shows the real Markdown output of check on the sample plan", () => {
  const result = guardrail("check", sample("plan.csv"), ...files, "--format", "markdown");
  assert.ok(read("README.md").includes(asTyped(result.out)));
});

test("the README shows the real numbers of the walkthrough", (t) => {
  const at = workspace(t);
  const readme = read("README.md");
  const approved = guardrail("approve", sample("plan-clean.csv"), "--all", "--out", at("approved.csv"));
  const applied = guardrail("apply", at("approved.csv"), ...files, "--out", at("accounts-new.csv"), "--receipt", at("receipt.json"));
  const undone = guardrail("undo", at("receipt.json"), "--data", at("accounts-new.csv"), "--out", at("accounts-restored.csv"));
  const lines = approved.out.split("\n").concat(applied.out.split("\n"), undone.out.split("\n"));
  lines.filter((line) => /^(Approved|SHA-256|Applied|Skipped|Original data|Changed data|Restored)/.test(line)).forEach((line) => assert.ok(readme.includes(line), line));
  assert.ok(lines.length > 10);
});

test("the README shows the real output of init and of the checked approval", (t) => {
  const readme = read("README.md");
  assert.ok(readme.includes(guardrail("init").out));
  const at = workspace(t);
  const partial = guardrail("approve", sample("plan.csv"), "--all", ...files, "--out", at("approved-partial.csv"));
  partial.out.split("\n").filter((line) => !line.startsWith("Saved:")).forEach((line) => assert.ok(readme.includes(line), line));
});

test("the README lists every violation code the check can give, and every rule", () => {
  const readme = read("README.md");
  const codes = new Set(read("lib/check.js").match(/(?<=add\("|code: ")[a-z_]+/g));
  assert.equal(codes.size, 18);
  codes.forEach((code) => assert.ok(readme.includes("| `" + code + "` |"), code));
  require("../lib/rules.js").KEYS.forEach((key) => assert.ok(readme.includes("| `" + key + "` |"), key));
});

test("the README and --help name every command and exit code", () => {
  const readme = read("README.md");
  const help = guardrail("--help").out;
  ["check", "preview", "approve", "apply", "undo", "init"].forEach((command) => {
    assert.ok(readme.includes("### " + command), command);
    assert.match(help, new RegExp("^  " + command + " ", "m"));
  });
  [0, 1, 2].forEach((code) => {
    assert.ok(readme.includes(`| ${code} |`));
    assert.match(help, new RegExp(`^  ${code}  `, "m"));
  });
});

test("the README lists the nine tools of the series and links only to the owner's site and GitHub", () => {
  const readme = read("README.md");
  assert.match(readme, /This is one of nine open source tools/);
  const rows = readme.split("\n").filter((line) => /^\| \[.+\]\(https:\/\/seankhenry\.com\/tools\//.test(line));
  assert.equal(rows.length, 8);
  assert.ok(readme.includes("| [Dedupe CLI](https://seankhenry.com/tools/dedupe-cli) |"));
  assert.ok(readme.includes("[Source](https://github.com/shenrydev/Dedupe-CLI)"));
  (readme.match(/https?:\/\/[^\s)>"]+/g) || []).forEach((link) => {
    assert.match(link, /^https:\/\/(seankhenry\.com|github\.com\/shenrydev\/|nodejs\.org$)/, link);
  });
});

test("the documents sell nothing and name no model or AI vendor of their own", () => {
  ["README.md", "SECURITY.md", "CHANGELOG.md", "CONTRIBUTING.md", "skills/safe-crm-changes/SKILL.md"].forEach((name) => {
    const text = read(name);
    assert.doesNotMatch(text, /pricing|\$\d|hire me|book a call|free trial|discount/i, name);
    // The tools table names one other tool of the series by its full title.
    assert.doesNotMatch(text.replace(/RevOps Plugin for Claude Code|RevOpspluginforClaudeCode/g, ""), /claude|anthropic|openai|chatgpt|gemini/i, name);
  });
});

test("the changelog has an entry for the version in package.json", () => {
  assert.match(read("CHANGELOG.md"), new RegExp("^## " + version.replace(/\./g, "\\.") + " \\(\\d{4}-\\d{2}-\\d{2}\\)$", "m"));
});
