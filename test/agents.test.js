// An agent's name in the plan, and rules that apply to one agent only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const rules = require("../lib/rules.js");
const plan = require("../lib/plan.js");
const cells = require("../lib/cells.js");
const receiptFile = require("../lib/receipt.js");
const { guardrail, guardrailAt, workspace, planText, DATA, RULES, PLAN_HEADER } = require("../support/helpers.js");

const ESC = "\u001b";
const UNSAFE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const parse = (value) => rules.parse(JSON.stringify(value));
// A plan with an agent column. rows: [id, field, old, new, approved, agent].
const agentPlan = (rows) => [PLAN_HEADER + ",agent"].concat(rows.map((row) => [row[0], row[1], row[2], row[3], "why this changes", row[4], row[5]].join(","))).join("\n") + "\n";
const BASE = { id_column: "ID", protected_fields: ["Name"], max_plan_age_hours: false };
const SECTIONS = Object.assign({}, BASE, {
  agents: {
    "enrich-bot": { allowed_fields: ["Phone", "Name"], max_records: 2 },
    "routing-bot": { allowed_fields: ["Owner", "Stage"], protected_fields: ["Stage"] },
  },
});
const files = (at) => ["--rules", at("rules.json"), "--data", at("data.csv")];
const codes = (result) => JSON.parse(result.out).plan_violations.map((violation) => violation.code);

test("a rules file may hold a section for each agent, and only the rules a section may hold", () => {
  const parsed = parse(SECTIONS);
  assert.equal(parsed.ok, true);
  assert.deepEqual(Array.from(parsed.rules.agents.keys()), ["enrichbot", "routingbot"]);
  const section = parsed.rules.agents.get("enrichbot");
  assert.deepEqual([section.name, section.allowedFields, section.maxRecords, section.maxRecordsPerDay], ["enrich-bot", ["Phone", "Name"], 2, null]);
  assert.deepEqual(rules.AGENT_KEYS, ["allowed_fields", "protected_fields", "max_changes", "max_records", "max_percent_of_records", "max_records_per_day"]);
  // A section cannot turn a check off, name a file, or hold a rule it is not meant to.
  ["max_plan_age_hours", "require_reason", "forbid_blanking", "id_column", "second_approver_over_records", "agents", "force", "__proto__"].forEach((key) => {
    const bad = rules.parse(`{"id_column":"ID","agents":{"a":{"${key}":false}}}`);
    assert.equal(bad.ok, false, key);
  });
  [[], "x", null, 3].forEach((value) => assert.equal(parse(Object.assign({}, BASE, { agents: value })).ok, false));
  [[], "x", null, 3].forEach((value) => assert.equal(parse(Object.assign({}, BASE, { agents: { a: value } })).ok, false));
  [{ allowed_fields: [] }, { allowed_fields: "Owner" }, { protected_fields: [1] }, { max_records: 0 }, { max_changes: 1.5 }, { max_percent_of_records: 101 }, { max_records_per_day: "4" }].forEach((section) => {
    assert.equal(parse(Object.assign({}, BASE, { agents: { a: section } })).ok, false, JSON.stringify(section));
  });
});

test("an agent's name in the rules is plain text that starts with a letter or a digit, and one agent has one section", () => {
  ["", " ", "=cmd", "-bot", "@bot", "+1", "x".repeat(101), `bo${ESC}[31mt`, "bot\u202e", "__proto__"].forEach((name) => {
    assert.equal(rules.parse(JSON.stringify({ id_column: "ID", agents: { [name]: {} } })).ok, false, JSON.stringify(name));
  });
  const twice = parse(Object.assign({}, BASE, { agents: { "Enrich Bot": {}, "enrich-bot": {} } }));
  assert.equal(twice.ok, false);
  assert.match(twice.message, /names the agent "enrich-bot" twice/);
  // A name every object has is only a name.
  const odd = parse(Object.assign({}, BASE, { agents: { constructor: { max_records: 1 }, toString: {} } }));
  assert.equal(odd.ok, true);
  assert.equal(odd.rules.agents.get("constructor").maxRecords, 1);
  assert.equal(parse(Object.assign({}, BASE, { agents: Object.fromEntries(Array.from({ length: 101 }, (unused, index) => ["a" + index, {}])) })).ok, false);
});

test("with sections for agents a plan must name one, unless the rules say otherwise in words", () => {
  assert.equal(parse(BASE).rules.requireAgent, false);
  assert.equal(parse(SECTIONS).rules.requireAgent, true);
  assert.equal(parse(Object.assign({}, SECTIONS, { require_agent: false })).rules.requireAgent, false);
  assert.equal(parse(Object.assign({}, BASE, { require_agent: true })).rules.requireAgent, true);
  assert.equal(parse(Object.assign({}, BASE, { agents: {} })).rules.requireAgent, false);
  [0, 1, "true", null].forEach((value) => assert.equal(parse(Object.assign({}, BASE, { require_agent: value })).ok, false));
});

test("the agent column of a plan is read, and one plan names one agent", () => {
  const read = (text) => plan.fromTable(cells.parse(text));
  const changes = (rows) => read(agentPlan(rows)).changes;
  assert.equal(read(planText([["1", "Owner", "a", "b", "why", ""]])).columns.get("agent"), -1);
  assert.deepEqual(plan.agentOf(read(planText([["1", "Owner", "a", "b", "why", ""]])).changes), { name: null, problem: "" });
  assert.deepEqual(plan.agentOf(changes([["1", "Owner", "a", "b", "", ""], ["2", "Owner", "a", "b", "", " "]])), { name: null, problem: "" });
  assert.deepEqual(plan.agentOf(changes([["1", "Owner", "a", "b", "", " enrich-bot "], ["2", "Owner", "a", "b", "", "Enrich  Bot"]])), { name: "enrich-bot", problem: "" });
  assert.equal(plan.agentOf(changes([["1", "Owner", "a", "b", "", "enrich-bot"], ["2", "Owner", "a", "b", "", "routing-bot"]])).problem, "mixed");
  assert.equal(plan.agentOf(changes([["1", "Owner", "a", "b", "", "enrich-bot"], ["2", "Owner", "a", "b", "", ""]])).problem, "mixed");
  ["=cmd()", "-bot", "@bot", "x".repeat(101), `b${ESC}[2Jot`].forEach((name) => assert.equal(plan.agentOf(changes([["1", "Owner", "a", "b", "", name]])).problem, "malformed", JSON.stringify(name)));
  assert.deepEqual(plan.agentOf([]), { name: null, problem: "" });
});

test("a field outside an agent's allow list is refused for that agent and allowed for another", (t) => {
  const at = workspace(t, {
    "enrich.csv": agentPlan([["1", "Phone", "555-0101", "555-0199", "", "enrich-bot"], ["2", "Owner", "Marcus", "Priya", "", "enrich-bot"]]),
    "routing.csv": agentPlan([["2", "Owner", "Marcus", "Priya", "", "Routing Bot"], ["1", "Stage", "Prospect", "Customer", "", "routing-bot"]]),
    "data.csv": DATA,
    "rules.json": JSON.stringify(SECTIONS),
  });
  const enrich = guardrail("check", at("enrich.csv"), ...files(at));
  assert.equal(enrich.code, 1);
  assert.match(enrich.out, /^Agent: enrich-bot\. Its section of the rules applies\. The name is text in the plan, not proof of which program wrote it\.$/m);
  assert.match(enrich.out, /Row 3 {2}2 {2}Owner {2}field_not_allowed\n {4}"Owner" is not in allowed_fields for the agent "enrich-bot"\./);
  assert.match(enrich.out, /Pass: 1\nFail: 1/);
  // The same Owner change passes for the agent that may make it. Its own
  // deny list stops the Stage change that its allow list lets through.
  const routing = guardrail("check", at("routing.csv"), ...files(at), "--json");
  const model = JSON.parse(routing.out);
  assert.deepEqual(model.agent, { name: "Routing Bot", has_section: true });
  assert.deepEqual(model.rows.map((row) => row.violations.map((violation) => violation.code)), [[], ["protected_field"]]);
  assert.equal(model.rows[1].violations[0].message, '"Stage" is a protected field for the agent "routing-bot".');
});

test("an agent's section is added to the rules for everyone and never loosens them", (t) => {
  // The section lets enrich-bot change Name. The rules for everyone protect it.
  const at = workspace(t, {
    "plan.csv": agentPlan([["1", "Name", "Acme", "Acme Ltd", "", "enrich-bot"]]),
    "limits.csv": agentPlan([["1", "Phone", "555-0101", "1", "", "enrich-bot"], ["2", "Phone", "555-0102", "2", "", "enrich-bot"], ["4", "Phone", "555-0104", "4", "", "enrich-bot"]]),
    "data.csv": DATA,
    "rules.json": JSON.stringify(SECTIONS),
    "tight.json": JSON.stringify(Object.assign({}, SECTIONS, { max_records: 1 })),
  });
  const result = guardrail("check", at("plan.csv"), ...files(at), "--json");
  assert.deepEqual(JSON.parse(result.out).rows[0].violations.map((violation) => violation.message), ['"Name" is a protected field.']);
  // The agent's own limit on records, with the count and the limit.
  const over = guardrail("check", at("limits.csv"), ...files(at), "--json");
  assert.deepEqual(JSON.parse(over.out).plan_violations, [{ code: "too_many_records", message: 'The plan touches 3 records. The rules allow 2 for the agent "enrich-bot".' }]);
  // A lower limit for everyone is the one that is said, once.
  const tight = guardrail("check", at("limits.csv"), "--rules", at("tight.json"), "--data", at("data.csv"), "--json");
  assert.deepEqual(JSON.parse(tight.out).plan_violations, [{ code: "too_many_records", message: "The plan touches 3 records. The rules allow 1." }]);
});

test("a plan with no agent, an unknown agent or two agents is refused when the rules have sections", (t) => {
  const row = ["1", "Phone", "555-0101", "555-0199", "yes"];
  const at = workspace(t, {
    "none.csv": planText([["1", "Phone", "555-0101", "555-0199", "why this changes", "yes"]]),
    "blank.csv": agentPlan([row.concat("")]),
    "unknown.csv": agentPlan([row.concat("enrich-bto")]),
    "mixed.csv": agentPlan([row.concat("enrich-bot"), ["2", "Phone", "555-0102", "1", "yes", "routing-bot"]]),
    "half.csv": agentPlan([row.concat("enrich-bot"), ["2", "Phone", "555-0102", "1", "yes", ""]]),
    "formula.csv": agentPlan([row.concat("=cmd|' /C calc'!A0")]),
    "data.csv": DATA,
    "rules.json": JSON.stringify(SECTIONS),
    "open.json": JSON.stringify(Object.assign({}, SECTIONS, { require_agent: false })),
    "plain.json": RULES,
    "named.json": JSON.stringify(Object.assign({}, BASE, { require_agent: true })),
  });
  const check = (name, rulesName) => guardrail("check", at(name), "--rules", at(rulesName || "rules.json"), "--data", at("data.csv"), "--json");
  assert.deepEqual(codes(check("none.csv")), ["agent_missing"]);
  assert.deepEqual(codes(check("blank.csv")), ["agent_missing"]);
  assert.deepEqual(codes(check("unknown.csv")), ["agent_unknown"]);
  assert.match(JSON.parse(check("unknown.csv").out).plan_violations[0].message, /names the agent "enrich-bto", and the rules have no section for it\. The agents in the rules are: "enrich-bot", "routing-bot"\./);
  assert.deepEqual(codes(check("mixed.csv")), ["bad_agent"]);
  assert.deepEqual(codes(check("half.csv")), ["bad_agent"]);
  assert.deepEqual(codes(check("formula.csv")), ["bad_agent"]);
  // With "require_agent": false a plan may leave the name out. A name that
  // has no section is still a mistake, so leaving the rule off does not let
  // a misspelled name through.
  assert.deepEqual(codes(check("none.csv", "open.json")), []);
  assert.deepEqual(codes(check("unknown.csv", "open.json")), ["agent_unknown"]);
  // Rules with no sections take any one name, and only record it.
  assert.deepEqual(codes(check("unknown.csv", "plain.json")), []);
  assert.deepEqual(codes(check("mixed.csv", "plain.json")), ["bad_agent"]);
  assert.deepEqual(codes(check("none.csv", "named.json")), ["agent_missing"]);
  assert.deepEqual(codes(check("unknown.csv", "named.json")), []);

  // approve and apply hold the same line, and write nothing.
  const approved = guardrail("approve", at("unknown.csv"), "--all", ...files(at), "--out", at("approved.csv"));
  assert.equal(approved.code, 1);
  assert.match(approved.out, /Whole plan: agent_unknown\..*\nNothing was approved and nothing was written\./);
  assert.equal(fs.existsSync(at("approved.csv")), false);
  ["none.csv", "unknown.csv", "mixed.csv", "formula.csv"].forEach((name) => {
    const applied = guardrail("apply", at(name), ...files(at), "--out", at("new.csv"), "--receipt", at("receipt.json"));
    assert.equal(applied.code, 1, name);
    assert.match(applied.out, /Refused: the plan as a whole fails the check\. Nothing was written\.$/);
    assert.equal(fs.existsSync(at("new.csv")), false);
    assert.equal(fs.existsSync(at("receipt.json")), false);
  });
});

test("a section that names a column the data does not have stops the run, whichever agent the plan names", (t) => {
  const bad = Object.assign({}, SECTIONS, { agents: { "enrich-bot": { allowed_fields: ["Phone"] }, "routing-bot": { protected_fields: ["Stagee"] } } });
  const at = workspace(t, { "plan.csv": agentPlan([["1", "Phone", "555-0101", "1", "yes", "enrich-bot"]]), "data.csv": DATA, "rules.json": JSON.stringify(bad) });
  const result = guardrail("apply", at("plan.csv"), ...files(at), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(result.code, 2);
  assert.match(result.err, /protected_fields for the agent "routing-bot" names the column "Stagee", which is not in the data file\./);
  assert.equal(fs.existsSync(at("new.csv")), false);
});

test("the agent's name survives approval, is shown at each step and is recorded in the receipt", (t) => {
  const at = workspace(t, {
    "plan.csv": agentPlan([["1", "Phone", "555-0101", "555-0199", "", "enrich-bot"], ["2", "Phone", "555-0102", "555-0198", "", "enrich-bot"]]),
    "data.csv": DATA,
    "rules.json": JSON.stringify(Object.assign({}, SECTIONS, { max_plan_age_hours: 24 })),
  });
  const preview = guardrail("preview", at("plan.csv"), ...files(at));
  assert.match(preview.out, /^Agent: enrich-bot\. Its section of the rules applies\./m);
  assert.match(guardrail("preview", at("plan.csv"), ...files(at), "--format", "markdown").out, /^- Agent: enrich-bot\. Its section/m);
  assert.match(guardrail("preview", at("plan.csv"), "--id", "ID", "--data", at("data.csv")).out, /^Agent: enrich-bot\. The rules have no sections for agents\./m);
  const approved = guardrail("approve", at("plan.csv"), "--all", ...files(at), "--out", at("approved.csv"));
  assert.equal(approved.code, 0);
  assert.match(approved.out, /^Agent named in the plan: enrich-bot\. That is text in the file, not proof of which program wrote it\.$/m);
  assert.deepEqual(cells.parse(fs.readFileSync(at("approved.csv"), "utf8")).rows.map((row) => row[6]), ["enrich-bot", "enrich-bot"]);
  const applied = guardrail("apply", at("approved.csv"), ...files(at), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(applied.code, 0);
  assert.match(applied.out, /^Agent: enrich-bot\. Its section of the rules applies\. The name is text in the plan, not proof of which program wrote it\.$/m);
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  assert.deepEqual(Object.keys(receipt), ["tool", "tool_version", "receipt_version", "applied_at", "approved_at", "agent", "id_column", "data", "plan", "rules", "output", "changes", "skipped"]);
  assert.equal(receipt.agent, "enrich-bot");
  assert.equal(JSON.parse(guardrail("apply", at("approved.csv"), ...files(at), "--dry-run", "--json").out).agent, "enrich-bot");
  // The receipt still reverses the run.
  const undone = guardrail("undo", at("receipt.json"), "--data", at("new.csv"), "--out", at("restored.csv"));
  assert.equal(undone.code, 0);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), DATA);
});

test("a plan and rules with no agent work as before, and so do a receipt and an approved file from version 0.3.0", (t) => {
  const at = workspace(t, { "plan.csv": planText([["1", "Owner", "Dana", "Priya", "why", "yes"]]), "data.csv": DATA, "rules.json": RULES });
  const checked = guardrail("check", at("plan.csv"), ...files(at));
  assert.doesNotMatch(checked.out, /Agent|Last 24 hours|Not checked/);
  assert.equal(Object.hasOwn(JSON.parse(guardrail("check", at("plan.csv"), ...files(at), "--json").out), "agent"), false);
  const applied = guardrail("apply", at("plan.csv"), ...files(at), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(applied.code, 0);
  assert.doesNotMatch(applied.out, /Agent|Receipt SHA-256|Receipt before it|Last 24 hours/);
  const receipt = JSON.parse(fs.readFileSync(at("receipt.json"), "utf8"));
  // The keys a receipt had in version 0.3.0 for a plan with no approval time.
  assert.deepEqual(Object.keys(receipt), ["tool", "tool_version", "receipt_version", "applied_at", "id_column", "data", "plan", "rules", "output", "changes", "skipped"]);
  // A receipt as version 0.3.0 wrote it, with both approvers, reads and reverses the run.
  const old = Object.assign({}, receipt, { tool_version: "0.3.0", approved_at: "2026-01-02T03:04:05.000Z", approved_by: "Dana Whitfield", second_approved_by: "Marcus Oyelaran", second_approved_at: "2026-01-02T03:05:05.000Z" });
  fs.writeFileSync(at("old.json"), JSON.stringify(old, null, 2) + "\n");
  assert.equal(receiptFile.parse(fs.readFileSync(at("old.json"), "utf8")).ok, true);
  const undone = guardrail("undo", at("old.json"), "--data", at("new.csv"), "--out", at("restored.csv"));
  assert.equal(undone.code, 0);
  assert.equal(fs.readFileSync(at("restored.csv"), "utf8"), DATA);
  // A receipt is still read strictly: an agent that is not a name is refused.
  [{ agent: "" }, { agent: 5 }, { agent: "=cmd" }, { agent: ` ${"x".repeat(5)}` }, { previous_receipt_sha256: "abc" }, { previous_receipt_sha256: null }, { next_receipt: "x" }].forEach((extra) => {
    assert.equal(receiptFile.parse(JSON.stringify(Object.assign({}, receipt, extra))).ok, false, JSON.stringify(extra));
  });
});

test("an agent's name is never printed raw and cannot break a Markdown table or mention anyone", (t) => {
  const hostile = `bot${ESC}[2J${ESC}]0;owned\u0007\u202e`;
  const at = workspace(t, {
    "hostile.csv": agentPlan([["1", "Phone", "555-0101", "1", "yes", hostile]]),
    "markup.csv": agentPlan([["1", "Phone", "555-0101", "1", "", "bot|x [a](b) <b> @someone `c`"]]),
    "data.csv": DATA,
    "rules.json": RULES,
  });
  [["check"], ["check", "--format", "markdown"], ["check", "--json"], ["preview"], ["preview", "--format", "markdown"]].forEach(([command, ...extra]) => {
    const result = guardrail(command, at("hostile.csv"), ...files(at), ...extra);
    assert.doesNotMatch(result.out + result.err, UNSAFE, command);
    // Markdown writes the underscore of the code with a backslash.
    assert.match(result.out, /bad\\?_agent/);
  });
  const applied = guardrail("apply", at("hostile.csv"), ...files(at), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(applied.code, 1);
  assert.doesNotMatch(applied.out, UNSAFE);
  const markdown = guardrail("check", at("markup.csv"), ...files(at), "--format", "markdown").out;
  const line = markdown.split("\n").find((text) => text.startsWith("Agent: "));
  assert.ok(line.startsWith("Agent: bot\\|x \\[a\\]\\(b\\) \\<b\\> @<!-- -->someone \\`c\\`. The rules have no sections for agents."), line);
  // The same holds for an e-mail address in a cell of a Markdown table.
  fs.writeFileSync(at("mail.csv"), planText([["1", "Owner", "Dana", "dana@acme.example", "ask @dana", ""]]));
  const table = guardrail("preview", at("mail.csv"), ...files(at), "--format", "markdown").out;
  assert.match(table, /\| dana@<!-- -->acme\.example \| ask @<!-- -->dana \|/);
  assert.doesNotMatch(table, /@[A-Za-z0-9]/);
});

test("a plan approved without the rules is still held to its agent's section when it is applied", (t) => {
  const at = workspace(t, { "plan.csv": agentPlan([["2", "Owner", "Marcus", "Priya", "", "enrich-bot"]]), "data.csv": DATA, "rules.json": JSON.stringify(SECTIONS) });
  // Approved without the rules, so nothing stopped it then.
  assert.equal(guardrailAt("2026-03-01T10:00:00.000Z", "approve", at("plan.csv"), "--all", "--out", at("approved.csv")).code, 0);
  const applied = guardrailAt("2026-03-01T10:05:00.000Z", "apply", at("approved.csv"), ...files(at), "--out", at("new.csv"), "--receipt", at("receipt.json"));
  assert.equal(applied.code, 1);
  assert.match(applied.out, /"Owner" is not in allowed_fields for the agent "enrich-bot"\./);
  assert.equal(fs.existsSync(at("new.csv")), false);
});
