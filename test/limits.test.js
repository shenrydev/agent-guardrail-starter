// A limit on how many records may change in 24 hours, counted across runs
// from the receipts in a folder the person names.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const rules = require("../lib/rules.js");
const ledger = require("../lib/ledger.js");
const { guardrailAt, workspace, PLAN_HEADER, listing } = require("../support/helpers.js");

const T0 = Date.parse("2026-05-04T09:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const DATA = ["ID,Name,Owner"].concat(Array.from({ length: 12 }, (unused, index) => `${index + 1},Account ${index + 1},Dana`)).join("\n") + "\n";
const BASE = { id_column: "ID", max_plan_age_hours: false };
const parse = (value) => rules.parse(JSON.stringify(value));

function setup(t, rulesObject) {
  const at = workspace(t, { "data.csv": DATA, "rules.json": JSON.stringify(Object.assign({}, BASE, rulesObject)) });
  fs.mkdirSync(at("receipts"));
  return at;
}

// One run: the records with these IDs get a new owner, `hours` after T0.
let serial = 0;
function run(at, ids, hours, agent, ...extra) {
  serial += 1;
  const plan = at(`plan-${serial}.csv`);
  const header = PLAN_HEADER + (agent ? ",agent" : "");
  fs.writeFileSync(plan, [header].concat(ids.map((id) => `${id},Owner,Dana,Tom,why,yes${agent ? "," + agent : ""}`)).join("\n") + "\n");
  const where = extra.includes("--no-folder") ? ["--receipt", at(`receipt-${serial}.json`)] : ["--receipts-folder", at("receipts")];
  const rest = extra.filter((word) => word !== "--no-folder");
  const result = guardrailAt(T0 + hours * HOUR, "apply", plan, "--rules", at("rules.json"), "--data", at("data.csv"), "--out", at(`new-${serial}.csv`), ...where, ...rest);
  return Object.assign(result, { plan, wrote: fs.existsSync(at(`new-${serial}.csv`)) });
}

test("max_records_per_day is a whole number, 1 or more, for everyone or in an agent's section", () => {
  assert.equal(parse(BASE).rules.maxRecordsPerDay, null);
  assert.equal(parse(Object.assign({}, BASE, { max_records_per_day: 40 })).rules.maxRecordsPerDay, 40);
  [0, -1, 2.5, "40", null, true, 1e12].forEach((value) => {
    assert.equal(parse(Object.assign({}, BASE, { max_records_per_day: value })).ok, false, String(value));
    assert.equal(parse(Object.assign({}, BASE, { agents: { bot: { max_records_per_day: value } } })).ok, false, String(value));
  });
  assert.equal(parse(Object.assign({}, BASE, { agents: { bot: { max_records_per_day: 3 } } })).rules.agents.get("bot").maxRecordsPerDay, 3);
});

test("a run that would take the last 24 hours over the limit is refused, with the counts, and writes nothing", (t) => {
  const at = setup(t, { max_records_per_day: 5 });
  const first = run(at, [1, 2, 3], 0);
  assert.equal(first.code, 0);
  assert.match(first.out, /^Last 24 hours: 0 records in 0 runs before this one, 3 with it\. Limit: 5\.$/m);
  // Exactly at the limit is allowed.
  const second = run(at, [4, 5], 1);
  assert.equal(second.code, 0);
  assert.match(second.out, /^Last 24 hours: 3 records in 1 run before this one, 5 with it\. Limit: 5\.$/m);
  const before = listing(at("receipts"));
  const third = run(at, [6], 2);
  assert.equal(third.code, 1);
  assert.equal(third.wrote, false);
  assert.deepEqual(listing(at("receipts")), before);
  assert.match(third.out, /Whole plan {2}too_many_records_per_day\n {4}This plan touches 1 record\. The receipts in the folder show 5 records changed in the last 24 hours, in 2 runs\. Together that is 6\. The rules allow 5 in 24 hours\./);
  assert.match(third.out, /Refused: the plan as a whole fails the check\. Nothing was written\.$/);
  const model = JSON.parse(run(at, [6], 2, null, "--json").out);
  assert.deepEqual([model.ok, model.refused, model.plan_violations.map((violation) => violation.code)], [false, "violations", ["too_many_records_per_day"]]);
  // A dry run answers what apply would.
  assert.equal(run(at, [6], 2, null, "--dry-run").code, 1);
});

test("a receipt stops counting when it is 24 hours old", (t) => {
  const at = setup(t, { max_records_per_day: 3 });
  assert.equal(run(at, [1, 2, 3], 0).code, 0);
  assert.equal(run(at, [4], 23.99).code, 1);
  const later = run(at, [4], 24);
  assert.equal(later.code, 0);
  assert.match(later.out, /^Last 24 hours: 0 records in 0 runs before this one, 1 with it\. Limit: 3\.$/m);
  // The window moves with the clock: the run at hour 24 still counts at hour 47.
  assert.equal(run(at, [5, 6, 7], 47).code, 1);
  assert.equal(run(at, [5, 6], 47).code, 0);
});

test("a receipt with a time ahead of the clock still counts, so a time in a file never loosens the limit", () => {
  const entry = (minutesFromNow, agent, records) => ({ appliedMs: T0 + minutesFromNow * 60000, agent, records });
  const entries = [entry(-1, null, 2), entry(600, "bot", 4), entry(-24 * 60, null, 8), entry(-24 * 60 + 1, "Bot.", 16), entry(-5000, "bot", 32)];
  assert.deepEqual(ledger.usage(entries, T0, null), { records: 22, runs: 3 });
  // Names are compared by their letters and digits, as everywhere else.
  assert.deepEqual(ledger.usage(entries, T0, "BOT"), { records: 20, runs: 2 });
  assert.deepEqual(ledger.usage(entries, T0, "other"), { records: 0, runs: 0 });
  assert.equal(ledger.DAY_MS, 24 * 60 * 60 * 1000);
});

test("an agent's own limit counts only that agent's runs, and the limit for everyone counts every run", (t) => {
  const at = setup(t, { max_records_per_day: 6, agents: { "enrich-bot": { max_records_per_day: 2 }, "routing-bot": {} } });
  assert.equal(run(at, [1, 2, 3], 0, "routing-bot").code, 0);
  // The other agent's three records do not count against enrich-bot's two.
  const mine = run(at, [4, 5], 1, "Enrich Bot");
  assert.equal(mine.code, 0);
  assert.match(mine.out, /^Last 24 hours: 3 records in 1 run before this one, 5 with it\. Limit: 6\.\nLast 24 hours: 0 records in 0 runs before this one, 2 with it\. Limit: 2 for the agent "enrich-bot"\.$/m);
  const over = run(at, [6], 2, "enrich-bot");
  assert.equal(over.code, 1);
  assert.match(over.out, /This plan touches 1 record\. The receipts in the folder show 2 records changed by the agent "enrich-bot" in the last 24 hours, in 1 run\. Together that is 3\. The rules allow 2 in 24 hours for that agent\./);
  assert.doesNotMatch(over.out, /The rules allow 6/);
  // routing-bot has no limit of its own, and is stopped by the one for everyone.
  assert.equal(run(at, [6], 3, "routing-bot").code, 0);
  const all = run(at, [7], 4, "routing-bot");
  assert.equal(all.code, 1);
  assert.match(all.out, /The receipts in the folder show 6 records changed in the last 24 hours, in 3 runs\. Together that is 7\. The rules allow 6 in 24 hours\./);
});

test("with a limit across runs in the rules, apply refuses to run without the receipts folder", (t) => {
  const at = setup(t, { max_records_per_day: 5 });
  [[], ["--dry-run"]].forEach((extra) => {
    const result = run(at, [1], 0, null, "--no-folder", ...extra);
    assert.equal(result.code, 2);
    assert.match(result.err, /The rules set "max_records_per_day", which is counted from the receipts of past runs\. Name the folder that holds them with --receipts-folder\. Nothing was written\./);
    assert.equal(result.wrote, false);
  });
  // The same holds when only the plan's agent has such a limit.
  const perAgent = setup(t, { agents: { bot: { max_records_per_day: 5 }, other: {} } });
  assert.equal(run(perAgent, [1], 0, "bot", "--no-folder").code, 2);
  assert.equal(run(perAgent, [2], 0, "other", "--no-folder").code, 0);
});

test("check counts the limit when it is given the folder, and says so when it is not", (t) => {
  const at = setup(t, { max_records_per_day: 3 });
  const first = run(at, [1, 2, 3], 0);
  const files = ["--rules", at("rules.json"), "--data", at("data.csv")];
  const plan = at("next.csv");
  fs.writeFileSync(plan, PLAN_HEADER + "\n4,Owner,Dana,Tom,why,\n");
  const without = guardrailAt(T0 + HOUR, "check", plan, ...files);
  assert.equal(without.code, 0);
  assert.match(without.out, /\nNot checked: max_records_per_day\. It is counted from past receipts, so give --receipts-folder to check it\. apply refuses to run without the folder\.$/);
  assert.deepEqual(JSON.parse(guardrailAt(T0 + HOUR, "check", plan, ...files, "--json").out).records_per_day, { checked: false, limits: [] });
  const counted = guardrailAt(T0 + HOUR, "check", plan, ...files, "--receipts-folder", at("receipts"));
  assert.equal(counted.code, 1);
  assert.match(counted.out, /Whole plan {2}too_many_records_per_day/);
  assert.match(counted.out, /\nLast 24 hours: 3 records in 1 run before this one, 4 with it\. Limit: 3\.$/);
  const model = JSON.parse(guardrailAt(T0 + HOUR, "check", plan, ...files, "--receipts-folder", at("receipts"), "--json").out);
  assert.deepEqual(model.records_per_day, { checked: true, limits: [{ agent: null, limit: 3, records_before: 3, runs_before: 1, records_with_this_plan: 4 }] });
  assert.match(guardrailAt(T0 + HOUR, "check", plan, ...files, "--receipts-folder", at("receipts"), "--format", "markdown").out, /\n\nLast 24 hours: 3 records in 1 run before this one, 4 with it\. Limit: 3\.$/);
  // A day later the same check is clean.
  assert.equal(guardrailAt(T0 + 25 * HOUR, "check", plan, ...files, "--receipts-folder", at("receipts")).code, 0);
  assert.equal(first.code, 0);
});

test("receipts from before this version count toward the limit, and a record changed in two runs counts twice", (t) => {
  const at = setup(t, { max_records_per_day: 4 });
  // Saved with --receipt, as version 0.3.0 saved it, then kept in the folder.
  const loose = setup(t, {});
  const old = run(loose, [1, 2], 0, null, "--no-folder");
  assert.equal(old.code, 0);
  const receipt = listing(path.dirname(loose("x"))).find((name) => name.startsWith("receipt-"));
  fs.copyFileSync(loose(receipt), path.join(at("receipts"), "from-0.3.0.json"));
  const next = run(at, [1, 2], 1);
  assert.equal(next.code, 0);
  assert.match(next.out, /^Last 24 hours: 2 records in 1 run before this one, 4 with it\. Limit: 4\.$/m);
  assert.equal(run(at, [3], 2).code, 1);
});

test("the limit holds only while the receipts are kept: with the receipts gone, the count starts again", (t) => {
  // This pins the limit that README and SECURITY.md state. It is not a defense.
  const at = setup(t, { max_records_per_day: 3 });
  assert.equal(run(at, [1, 2, 3], 0).code, 0);
  assert.equal(run(at, [4], 1).code, 1);
  listing(at("receipts")).forEach((name) => fs.unlinkSync(path.join(at("receipts"), name)));
  const after = run(at, [4], 1);
  assert.equal(after.code, 0);
  assert.match(after.out, /^Receipt before it: none, this is the first in the folder$/m);
  ["README.md", "SECURITY.md"].forEach((name) => {
    const text = fs.readFileSync(path.join(__dirname, "..", name), "utf8");
    assert.match(text, /deleting (them|the receipts) defeats (it|the limit)/i, name);
  });
});
