// Keeps the documents true to what the program does.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { root, sample, guardrail, guardrailAt, workspace } = require("../support/helpers.js");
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

// The README shows runs made at a real time. Each approval prints its time, so
// a test reads that time from the README and sets the clock to it. The hash of
// an approved file depends on its approval time, and this makes it the same.
const approvalTimes = () => read("README.md").match(/(?<=^Approved at: )\S+$/gm);
const HOUR = 60 * 60 * 1000;

test("the README shows the real numbers of the walkthrough", (t) => {
  const at = workspace(t);
  const readme = read("README.md");
  const when = Date.parse(approvalTimes()[0]);
  assert.ok(Number.isFinite(when));
  const approved = guardrailAt(when, "approve", sample("plan-clean.csv"), "--all", ...files, "--out", at("approved.csv"));
  const dry = guardrailAt(when, "apply", at("approved.csv"), ...files, "--dry-run");
  const applied = guardrailAt(when, "apply", at("approved.csv"), ...files, "--out", at("accounts-new.csv"), "--receipt", at("receipt.json"));
  const undone = guardrailAt(when, "undo", at("receipt.json"), "--data", at("accounts-new.csv"), "--out", at("accounts-restored.csv"));
  assert.deepEqual([approved.code, dry.code, applied.code, undone.code], [0, 0, 0, 0]);
  const lines = approved.out.split("\n").concat(applied.out.split("\n"), undone.out.split("\n"));
  const shown = lines.filter((line) => /^(Approved|SHA-256|apply |Approval|Applied|Skipped|Original data|Changed data|Restored|The plan file|This is)/.test(line));
  assert.equal(shown.length, 15);
  shown.forEach((line) => assert.ok(readme.includes(line), line));
  assert.ok(readme.includes("```\n" + dry.out + "\n```"), "the dry run");

  // The receipt in the README is the one from this run.
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  assert.ok(readme.includes(`"approved_at": "${receipt.approved_at}"`));
  assert.ok(readme.includes(`"tool_version": "${version}"`));
  [receipt.data.sha256, receipt.plan.sha256, receipt.rules.sha256, receipt.output.sha256].forEach((sha) => assert.ok(readme.includes(`"sha256": "${sha}"`), sha));
});

test("the README shows what apply really says 25 hours after the approval, and what preview says right after it", (t) => {
  const at = workspace(t);
  const readme = read("README.md");
  const when = Date.parse(approvalTimes()[0]);
  guardrailAt(when, "approve", sample("plan-clean.csv"), "--all", ...files, "--out", at("approved.csv"));
  const late = guardrailAt(when + 25 * HOUR, "apply", at("approved.csv"), ...files, "--out", at("accounts-new.csv"), "--receipt", at("receipt.json"));
  assert.equal(late.code, 1);
  assert.match(late.out, /^Refused: The plan was approved 25 hours ago/);
  assert.ok(readme.includes("```\n" + late.out + "\n```"));
  assert.equal(fs.existsSync(at("accounts-new.csv")), false);

  const preview = guardrailAt(when, "preview", at("approved.csv"), ...files, "--label", "Account Name").out.split("\n");
  const summary = preview.slice(preview.indexOf("") + 1, preview.indexOf("", preview.indexOf("") + 1));
  assert.equal(summary.length, 4);
  assert.match(summary[2], /^Approval: .* less than a minute old\. Limit: 24 hours\.$/);
  assert.ok(readme.includes(summary.join("\n")));
});

test("the README shows the real output of init and of the checked approval", (t) => {
  const readme = read("README.md");
  assert.ok(readme.includes(guardrail("init").out));
  const at = workspace(t);
  const times = approvalTimes();
  assert.equal(times.length, 3);
  const partial = guardrailAt(Date.parse(times[2]), "approve", sample("plan.csv"), "--all", ...files, "--out", at("approved-partial.csv"));
  assert.equal(partial.code, 1);
  partial.out.split("\n").filter((line) => !line.startsWith("Saved:")).forEach((line) => assert.ok(readme.includes(line), line));
});

test("the README names the default age limit the code uses, and the sample rules and the starter set it", () => {
  const rules = require("../lib/rules.js");
  const readme = read("README.md");
  assert.equal(rules.DEFAULT_MAX_AGE_HOURS, 24);
  assert.ok(readme.includes("Default 24."));
  assert.equal(JSON.parse(fs.readFileSync(sample("rules.json"), "utf8")).max_plan_age_hours, 24);
  assert.match(guardrail("--help").out, /max_plan_age_hours in the rules, 24 hours by default/);
  ["plan_expired", "data_changed_since_approval", "approval_time_missing", "approval_malformed", "approval_in_future"].forEach((code) => {
    assert.ok(readme.includes("`" + code + "`"), code);
    assert.ok(read("lib/cli.js").includes('"' + code + '"'), code);
  });
});

test("the README shows the real output of the two approver run on the sample", (t) => {
  const at = workspace(t);
  const readme = read("README.md");
  const two = ["--rules", sample("rules-two-approvers.json"), "--data", sample("accounts.csv")];
  const firstAt = Date.parse(approvalTimes()[1]);
  const secondText = readme.match(/(?<=^Second approval: Marcus Oyelaran at )\S+$/m)[0];
  const secondAt = Date.parse(secondText);
  assert.ok(Number.isFinite(firstAt) && Number.isFinite(secondAt) && secondAt > firstAt);
  // The sample rules for this run are the sample rules with one more line.
  const rules = JSON.parse(fs.readFileSync(sample("rules-two-approvers.json"), "utf8"));
  assert.deepEqual(rules, Object.assign(JSON.parse(fs.readFileSync(sample("rules.json"), "utf8")), { second_approver_over_records: 5 }));

  const shown = (result) => result.out.split("\n").filter((line) => !/^(Saved|Receipt|The original file was not changed)/.test(line) && !line.startsWith("Two approvers needed"));
  const inReadme = (result) => shown(result).forEach((line) => assert.ok(readme.includes(line), line));
  const approved = guardrailAt(firstAt, "approve", sample("plan-clean.csv"), "--all", ...two, "--approver", "Dana Whitfield", "--out", at("approved.csv"));
  assert.equal(approved.code, 0);
  inReadme(approved);
  assert.ok(readme.includes("Two approvers needed: the approved rows touch 7 records, and the rules ask for a second approver above 5. apply refuses this file until a second person runs: guardrail approve approved.csv --second-approver <their name> --out <file>"));
  const refused = guardrailAt(firstAt, "apply", at("approved.csv"), ...two, "--out", at("accounts-new.csv"), "--receipt", at("receipt.json"));
  assert.equal(refused.code, 1);
  assert.ok(readme.includes("```\n" + refused.out + "\n```"));
  const same = guardrailAt(firstAt, "approve", at("approved.csv"), "--second-approver", "dana whitfield", "--out", at("approved-twice.csv"));
  assert.equal(same.code, 1);
  assert.ok(readme.includes("```\n" + same.out + "\n```"));
  const signed = guardrailAt(secondAt, "approve", at("approved.csv"), "--second-approver", "Marcus Oyelaran", ...two, "--out", at("approved-twice.csv"));
  assert.equal(signed.code, 0);
  inReadme(signed);
  const applied = guardrailAt(secondAt, "apply", at("approved-twice.csv"), ...two, "--out", at("accounts-new.csv"), "--receipt", at("receipt.json"));
  assert.equal(applied.code, 0);
  inReadme(applied);
  assert.equal(shown(approved).length + shown(signed).length + shown(applied).length, 8 + 7 + 5);
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  assert.ok(readme.includes(`  "approved_at": "${receipt.approved_at}",\n  "approved_by": "Dana Whitfield",\n  "second_approved_by": "Marcus Oyelaran",\n  "second_approved_at": "${secondText}",\n`));
  // The plain walkthrough, on the sample rules, needs no name.
  assert.equal(JSON.parse(fs.readFileSync(sample("rules.json"), "utf8")).second_approver_over_records, undefined);
});

// The walkthrough of limits across runs, the chain and agent names. Its
// times are read from the README: an approval time from each "Approval:"
// line and the time of a run from the name of its receipt.
test("the README shows the real output of the runs with an agent, a receipts folder and a limit across runs", (t) => {
  const at = workspace(t);
  const dir = path.dirname(at("x"));
  fs.mkdirSync(at("receipts"));
  const readme = read("README.md");
  const part = readme.slice(readme.indexOf("### Limits across runs, receipts in a chain, and agent names"), readme.indexOf("## Commands"));
  const agents = ["--rules", sample("rules-agents.json"), "--data", sample("accounts.csv")];
  // Paths as typed from a folder that holds the outputs, next to the sample folder.
  const typed = (text) => asTyped(text.split(dir + path.sep).join(""));
  const shown = (result) => assert.ok(part.includes("```\n" + typed(result.out) + "\n```"), typed(result.out));
  const approvals = part.match(/(?<=^Approval: )[^,]+(?=,)/gm).map((text) => Date.parse(text));
  const runs = part.match(/(?<=^Receipt: receipts\/receipt-)\d{8}T\d{9}Z/gm).map((text) => Date.parse(text.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/, "$1-$2-$3T$4:$5:$6.$7Z")));
  assert.equal(approvals.length, 2);
  assert.equal(runs.length, 2);
  assert.ok(approvals.concat(runs).every(Number.isFinite) && approvals[0] < runs[0] && runs[0] < approvals[1] && approvals[1] < runs[1]);

  // The sample rules for these runs are the sample rules with two more rules, and the README shows both.
  const rules = JSON.parse(fs.readFileSync(sample("rules-agents.json"), "utf8"));
  const added = { max_records_per_day: rules.max_records_per_day, agents: rules.agents };
  assert.deepEqual(rules, Object.assign(JSON.parse(fs.readFileSync(sample("rules.json"), "utf8")), added));
  assert.ok(part.includes(fs.readFileSync(sample("rules-agents.json"), "utf8").split("\n").slice(-13, -2).join("\n")));

  const checked = guardrailAt(approvals[0], "check", sample("plan-agent.csv"), ...agents);
  assert.equal(checked.code, 1);
  shown(checked);
  assert.equal(guardrailAt(approvals[0], "approve", sample("plan-agent.csv"), "--all", ...agents, "--out", at("approved.csv")).code, 1);
  const noFolder = guardrailAt(runs[0], "apply", at("approved.csv"), ...agents, "--out", at("accounts-new.csv"), "--receipt", at("receipt.json"));
  assert.equal(noFolder.code, 2);
  const first = guardrailAt(runs[0], "apply", at("approved.csv"), ...agents, "--out", at("accounts-new.csv"), "--receipts-folder", at("receipts"));
  assert.equal(first.code, 0);
  shown(first);
  // The same agent again, a few minutes later: over its own limit.
  assert.equal(guardrailAt(runs[0] + 3 * 60 * 1000, "approve", sample("plan-agent-2.csv"), "--all", ...agents, "--out", at("approved-2.csv")).code, 0);
  const second = guardrailAt(runs[0] + 4 * 60 * 1000, "apply", at("approved-2.csv"), ...agents, "--out", at("accounts-new-2.csv"), "--receipts-folder", at("receipts"));
  assert.equal(second.code, 1);
  shown(second);
  assert.equal(fs.existsSync(at("accounts-new-2.csv")), false);
  // The other agent.
  assert.equal(guardrailAt(approvals[1], "approve", sample("plan-routing.csv"), "--all", ...agents, "--out", at("approved-3.csv")).code, 0);
  const third = guardrailAt(runs[1], "apply", at("approved-3.csv"), ...agents, "--out", at("accounts-new-3.csv"), "--receipts-folder", at("receipts"));
  assert.equal(third.code, 0);
  shown(third);
  const names = fs.readdirSync(at("receipts")).sort();
  assert.equal(names.length, 2);
  const newest = fs.readFileSync(path.join(at("receipts"), names[1]), "utf8");
  assert.ok(part.includes("```json\n" + newest.split("\n").slice(0, 9).join("\n") + "\n```"));
  assert.equal(JSON.parse(newest).tool_version, version);

  const whole = guardrail("verify-chain", at("receipts"));
  assert.equal(whole.code, 0);
  shown(whole);
  const firstSha = first.out.match(/(?<=^Receipt SHA-256: )\S+$/m)[0];
  const headed = guardrail("verify-chain", at("receipts"), "--head", firstSha);
  assert.equal(headed.code, 0);
  assert.ok(readme.includes("```\n" + headed.out.split("\n").find((line) => line.startsWith("--head:")) + "\n```"));
  // One word of the first receipt is changed.
  const file = path.join(at("receipts"), names[0]);
  const edited = JSON.parse(fs.readFileSync(file, "utf8"));
  edited.changes[0].reason = "Another reason, typed in later";
  fs.writeFileSync(file, JSON.stringify(edited, null, 2) + "\n");
  const broken = guardrail("verify-chain", at("receipts"));
  assert.equal(broken.code, 1);
  shown(broken);
  const refused = guardrailAt(runs[1] + 60 * 1000, "apply", at("approved-3.csv"), ...agents, "--out", at("accounts-new-4.csv"), "--receipts-folder", at("receipts"));
  assert.equal(refused.code, 1);
  shown(refused);
  assert.equal(fs.existsSync(at("accounts-new-4.csv")), false);
});

test("the documents say plainly what the receipts folder, the chain and an agent's name do not prove", () => {
  const help = guardrail("--help").out;
  assert.match(help, /^  --receipts-folder <folder>$/m);
  assert.match(help, /^  --head <hash> /m);
  assert.match(help, /This holds only while the receipts stay in the folder\./);
  ["README.md", "SECURITY.md"].forEach((name) => {
    const text = read(name);
    assert.match(text, /holds only if the receipts are kept in (that|the) folder/, name);
    assert.match(text, /[Dd]eleting (them|the receipts) defeats (it|the limit)/, name);
    assert.match(text, /chain helps only if its head/, name);
    assert.match(text, /name in a file is not proof of identity/, name);
    ["max_records_per_day", "verify-chain", "--receipts-folder", "--head"].forEach((word) => assert.ok(text.includes(word), `${name}: ${word}`));
  });
  ["too_many_records_per_day", "receipts_chain_broken", "agent_missing", "agent_unknown", "bad_agent"].forEach((code) => assert.ok(read("CHANGELOG.md").includes("`" + code + "`"), code));
  const skill = read("skills/safe-crm-changes/SKILL.md");
  assert.match(skill, /Never delete, move, rename or edit a receipt/);
  assert.match(skill, /Never use another agent's name/);
});

test("the README names every reason apply gives for a plan that lacks its approvers, and --help names the two options", () => {
  const readme = read("README.md");
  ["approver_missing", "second_approver_missing", "second_approver_same", "approvers_malformed"].forEach((code) => {
    assert.ok(readme.includes("`" + code + "`"), code);
    assert.ok(read("lib/cli.js").includes('"' + code + '"'), code);
  });
  const help = guardrail("--help").out;
  assert.match(help, /^  --approver <name> /m);
  assert.match(help, /^  --second-approver <name>$/m);
  assert.ok(readme.includes("--second-approver <name>"));
  // SECURITY.md says plainly that a name in a file is not proof of who typed it.
  assert.match(read("SECURITY.md"), /not proof of identity/);
});

test("the README lists every violation code the check can give, and every rule", () => {
  const readme = read("README.md");
  const codes = new Set(read("lib/check.js").match(/(?<=add\("|whole\("|code: ")[a-z_]+/g));
  assert.equal(codes.size, 23);
  codes.forEach((code) => assert.ok(readme.includes("| `" + code + "` |"), code));
  require("../lib/rules.js").KEYS.forEach((key) => assert.ok(readme.includes("| `" + key + "` |"), key));
  // Every rule a section for one agent may hold is named where sections are explained.
  const sections = readme.slice(readme.indexOf("A section under `agents` may hold"));
  require("../lib/rules.js").AGENT_KEYS.forEach((key) => assert.ok(sections.slice(0, 400).includes("`" + key + "`"), key));
});

test("the README and --help name every command and exit code", () => {
  const readme = read("README.md");
  const help = guardrail("--help").out;
  ["check", "preview", "approve", "apply", "verify-chain", "undo", "init"].forEach((command) => {
    assert.ok(readme.includes("### " + command), command);
    assert.match(help, new RegExp("^  " + command + " ", "m"));
  });
  [0, 1, 2].forEach((code) => {
    assert.ok(readme.includes(`| ${code} |`));
    assert.match(help, new RegExp(`^  ${code}  `, "m"));
  });
});

test("the README lists every other tool of the series, gives no count of them, and links only to the owner's site and GitHub", () => {
  const readme = read("README.md");
  assert.match(readme, /This is one of a series of open source tools\./);
  assert.doesNotMatch(readme, /one of (\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen) /i);
  const rows = readme.split("\n").filter((line) => /^\| \[.+\]\(https:\/\/seankhenry\.com\/tools\//.test(line));
  const tools = [
    ["Speed-to-Lead Calculator", "speed-to-lead-calculator", "speed-to-lead-calculator"],
    ["CRM Dedupe Auditor", "crm-dedupe-auditor", "crm-dedupe-auditor"],
    ["Rev Share and Payout Calculator", "rev-share-payout-calculator", "rev-share-payout-calculator"],
    ["Dedupe CLI", "dedupe-cli", "Dedupe-CLI"],
    ["GTM Agent Skills", "gtm-agent-skills", "gtm-agent-skills"],
    ["GTM MCP Server", "gtm-mcp-server", "GTMMCPserver"],
    ["RevOps Plugin for Claude Code", "revops-plugin", "RevOpspluginforClaudeCode"],
    ["Awesome GTM Engineering", "awesome-gtm-engineering", "awesome-gtm-engineering"],
    ["GTM Systems Scorecard", "gtm-systems-scorecard", "GTM-Systems-Scorecard"],
    ["ICP Account Scorer", "icp-account-scorer", "ICP-account-scorer"],
    ["Reverse Funnel Calculator", "reverse-funnel-calculator", "reverse-funnel-calculator"],
    ["Pipeline Coverage Calculator", "pipeline-coverage-calculator", "pipeline-coverage-calculator"],
    ["Account Research Brief", "account-research-brief", "account-research-brief"],
    ["Call Transcript to CRM Notes", "call-transcript-to-crm-notes", "call-transcript-to-crm-notes"],
    ["Sales Capacity Planner", "sales-capacity-planner", "sales-capacity-planner"],
    ["CAC Payback and LTV Calculator", "cac-payback-ltv-calculator", "cac-payback-ltv-calculator"],    ["Sales Commission Calculator", "sales-commission-calculator", "sales-commission-calculator"],
    ["Discount Impact Calculator", "discount-impact-calculator", "discount-impact-calculator"],
    ["Outbound Math Calculator", "outbound-math-calculator", "outbound-math-calculator"],
  ];
  assert.equal(rows.length, tools.length);
  tools.forEach(([name, page, repo], index) => {
    assert.ok(rows[index].startsWith(`| [${name}](https://seankhenry.com/tools/${page}) | `), name);
    assert.ok(rows[index].endsWith(` | [Source](https://github.com/shenrydev/${repo}) |`), name);
  });
  // This tool is not in its own list.
  rows.forEach((row) => assert.doesNotMatch(row, /agent-guardrail-starter/));
  (readme.match(/https?:\/\/[^\s)>"]+/g) || []).forEach((link) => {
    assert.match(link, /^https:\/\/(seankhenry\.com|github\.com\/shenrydev\/|nodejs\.org$)/, link);
  });
});

test("the documents sell nothing and name no model or AI vendor of their own", () => {
  ["README.md", "SECURITY.md", "CHANGELOG.md", "CONTRIBUTING.md", "skills/safe-crm-changes/SKILL.md"].forEach((name) => {
    const text = read(name);
    // The table of other tools names the Discount Impact Calculator. That one row, word for word, is set aside, and the word stays refused everywhere else.
    const toolRow = "| [Discount Impact Calculator](https://seankhenry.com/tools/discount-impact-calculator) | What a discount does to margin per deal and how many more deals it takes to make the same total margin, with the working shown line by line. Runs in the browser. | [Source](https://github.com/shenrydev/discount-impact-calculator) |";
    assert.doesNotMatch(name === "README.md" ? text.replace(toolRow, "") : text, /pricing|\$\d|hire me|book a call|free trial|discount/i, name);
    // The tools table names one other tool of the series by its full title.
    assert.doesNotMatch(text.replace(/RevOps Plugin for Claude Code|RevOpspluginforClaudeCode/g, ""), /claude|anthropic|openai|chatgpt|gemini/i, name);
  });
});

test("the changelog has an entry for the version in package.json", () => {
  assert.match(read("CHANGELOG.md"), new RegExp("^## " + version.replace(/\./g, "\\.") + " \\(\\d{4}-\\d{2}-\\d{2}\\)$", "m"));
});
