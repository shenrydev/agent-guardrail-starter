# Security

A CRM export is customer data, and a plan written by an automated agent is input you should not trust. This tool is built so that the data never leaves your machine, and so that nothing in a plan, a rules file or a receipt can make it do more than change the cells a person approved.

## What this tool does with your files

- It reads the files you name on the command line, and nothing else.
- It never opens a network connection. There is no telemetry, no update check, and no login. It never connects to a CRM.
- It never changes a file it reads. The export, the plan, the rules file and the receipt are only ever read.
- It writes a file only when you name one: `--out` and `--receipt` on `apply`, `--out` on `approve` and `undo`, `--out` and `--plan-out` on `init`. `check`, `preview` and `apply --dry-run` write nothing.
- It will not replace a file that already exists unless you pass `--force`.
- Saved files are created so that only your user account can read them.
- Nothing is kept between runs. There is no cache and no hidden state. The receipt you name is the only record of a run.
- `apply` writes nothing at all unless every approved row passes every check.
- A rules file is read only when you name it with `--rules`. Nothing is picked up from the current folder. A rules file sets limits. It cannot name a file, approve a row or turn on `--force`. Every rule but one can only make a run stricter. The one that can loosen a run is `max_plan_age_hours`, the age limit on an approval: a rules file can raise it, or turn it off with the word `false`. Without the rule the limit is 24 hours.

## How to check this yourself

1. Read the source. It is eleven small files: `bin/guardrail.js`, `lib/cli.js`, `lib/csv.js`, `lib/cells.js`, `lib/check.js`, `lib/plan.js`, `lib/rules.js`, `lib/receipt.js`, `lib/render.js`, `lib/text.js`, `lib/hash.js`.
2. Search them for `require(`. The only modules loaded are Node's file system and path modules in `lib/cli.js`, the files above, and in one file, `lib/hash.js`, Node's built-in `node:crypto`. It is used for one thing: the SHA-256 of a file's bytes. A test fails if any other file loads it, if that file calls anything but `createHash`, or if any file loads anything else.
3. Search them for `fs.`. Only `lib/cli.js` touches the file system, and it has exactly one function that writes, `saveFiles`. The changed data, the receipt, the approved plan, the restored file and the starter files all go through it. It writes each file whole under a temporary name in the output's own folder, then gives it its real name, and it removes or renames only names it made itself and the outputs you named. The other calls read a file, or read facts about one, such as its size, its file number and where a symbolic link points.
4. Open `package.json`. It lists no dependencies and no install scripts. Its two scripts are `test` and `prepublishOnly`. Both run the tests. npm does not run either when you install or run the package.
5. Turn off your internet connection and run it. It works the same.

## What it defends against

| Attack | Defense |
|---|---|
| Your records being sent somewhere | The code loads no network module and has no code that makes a request. A test fails if one is added. |
| A compromised dependency | There are none, and no lock file to tamper with. |
| A script that runs when you install | The package has no install scripts. |
| A plan that changes more than it should | Every row is checked against the data and the rules: the record exists exactly once, the field exists, the old value is what the data holds now, the change is a real change, no two rows change one cell, and every rule passes. The ID column can never change. `apply` runs the whole check again and writes nothing if one approved row fails. |
| A plan written against an old export | Each row carries the value it expects to replace. If the data holds something else, the row is refused as stale. It is never applied on top of a newer value. |
| An approval used long after it was given | `approve` stamps each approved row with the time. `apply` refuses the plan when the oldest stamp is older than `max_plan_age_hours` in the rules, 24 hours unless the rules say otherwise. An approved row with no stamp is refused while there is a limit, so removing the stamp, or typing `yes` into a row by hand, does not get around it. A stamp is read in one form only, the one `approve` writes, such as `2026-03-10T09:00:00.000Z`. Spaces before or after it in the cell are ignored, as they are for every plan cell that is not a value. Anything else is refused: another date format, a date that does not exist, a time with no milliseconds or with an offset. So is a stamp more than five minutes ahead of the clock, so a far future time cannot keep an approval young. |
| An approval given on one export and used on another | `approve` writes a data cell on each approved row: the SHA-256 of the data file when it is given `--rules` and `--data`, and the word `none` when it is not. With a hash, `apply` refuses any data file with a different hash, even one that differs only in a record the plan does not touch. Rows that name different data files are refused. A blank data cell on an approved row is refused when the plan has the column, and so is an approval time with no data column, so blanking the hashes or removing the column does not unbind an approval. All of this holds when the rules turn the age limit off. Not defended: with the word `none` the approval is bound to no data file, and `apply` goes on and says so in its `Approval:` line. That word gets there when `approve` is run without `--data`, also on a file that was bound before, or when someone who can edit the approved file types it over the hash. `--plan-sha256` catches such an edit. A plan with neither approval column is not bound either: `apply` refuses it while there is an age limit and uses it, saying it is not bound, when the rules turn the limit off. |
| A hostile plan cell | A plan cell is only ever text to compare or text to write into one cell. It is never a path, an option or code. A new value with a comma, a quote or a line break is quoted so it stays one cell, and the changed file is read back before it is saved: if a row appeared or went missing, or a cell does not hold what was planned, nothing is written. |
| A cell that contains a spreadsheet formula | Every cell this tool writes is made safe: a value that starts with `=`, `+`, `-`, `@`, tab, or return gets a leading `'`, so a spreadsheet shows it as text. A plain signed number such as `-40` and a phone number such as `+1 555 010 0142` are left as typed, because they hold nothing a spreadsheet could run. This covers the cells `apply` changes, the cells `undo` restores, every cell of an approved plan, and the empty plan from `init`. The receipt records both the value the plan asked for and the value that was written. |
| A cell that takes over your terminal | Text from a file is never printed raw. Control characters, escape sequences and text-direction overrides are replaced with spaces before anything is shown. This covers every command, the Markdown output, error messages, file names and option values. `--json` output and the receipt hold such characters only as JSON escapes. |
| A cell that injects markup into Markdown output | Pipes, backticks, brackets, angle brackets, `#`, emphasis marks and backslashes are escaped, and a line break inside a cell becomes a space. A cell cannot break a table, start a heading, or add a link, an image or HTML. |
| Odd names reaching program internals (prototype pollution) | Options and commands are looked up in fixed lists with `Object.hasOwn`. Rules file keys are checked against a fixed list, so `__proto__` or `constructor` at the top is refused. Column names from headers, plans and `allowed_values` are kept in maps and lists and are only ever compared as text, so a column called `__proto__`, `constructor` or `prototype` is an ordinary column. Tests run a whole apply and undo on such a file. |
| A rules file that does more than set rules | Unknown keys are refused, every value is checked for its kind and range, and the file is limited to 64 KB. The age limit is turned off only by `"max_plan_age_hours": false`. `0`, `null`, an empty text or a number over 8760 is refused, so the limit cannot be lost by a slip. A rule that names a column the data does not have stops the run, so a misspelled protected field cannot protect nothing in silence. |
| Oversized or broken files | Files over 50 MB are refused. A data file or a plan with more than 500,000 rows is refused, not cut short. Files that are not valid UTF-8 text are refused, and so is a CSV with a quoted cell that is never closed. |
| Overwriting your data | An output can never be a file being read, including through a symbolic link or a hard link to it. A hard link is a second name for the same file, so the tool compares the device and file number of each output with those of every file it read. An existing file is not replaced without `--force`. Two outputs cannot share a name, also when one is a symbolic link to the other, and on Windows and macOS also when the names differ only in letter case. Every output is checked before the first one is written: its folder must be there and open to writing, and the name must not be a folder. The outputs of one run are saved together or not at all. Each is written whole under a temporary name first. If a later step fails, the earlier ones are taken back, a file that `--force` replaced gets its old content again, and the run says nothing was written. All writes go through one function. |
| Running the undo on the wrong file | The receipt holds the SHA-256 of the file `apply` wrote. `undo` refuses any other file. With `--allow-changed` it goes on cell by cell: a cell is restored only if it still holds exactly what the run wrote, and every cell it leaves alone is listed. |
| A forged or edited receipt | A receipt is read strictly: every key and every kind of value must be as this tool writes them. When the data file matches the receipt's hash, every change in the receipt must fit that file, or the whole undo is refused. The saved text of an old cell is used only when it reads back as exactly one cell holding the old value and nothing a spreadsheet would run. Otherwise the old value is written the safe way. So a forged receipt cannot add cells, rows or formulas. It can still name wrong old values: see the limits below. |
| A plan that changed after it was approved | `approve` prints the SHA-256 of the approved file. `apply --plan-sha256 <hash>` refuses any file with a different hash. The receipt always records the hash of the plan that was applied, with the hashes of the data, the rules and the output, so afterwards you can prove which plan ran. See the limits below for what this does not cover. |
| An approval that is wider than you meant | `approve` writes `yes` only on the rows you picked and `no` on every other row, so a `yes` that an agent typed into the plan does not survive. A field or record name that matches no row is refused as a mistake. With `--rules` and `--data`, rows that fail the check cannot be approved. `check` says when a plan already has rows marked approved. |
| An option value that was forgotten | An option that needs a value refuses another option in its place. `--out --force` stops with a message. It does not write a file named `--force`. An option that does not belong to a command is refused, never ignored. |
| Running text as code | The code has no `eval`, builds no functions from text, and starts no other programs. |
| Other people on a shared machine reading the results | Saved files are readable by your user account only. |

Tests in `test/security.test.js` check these on every change, so a later edit cannot quietly remove one.

## How undo stays exact when saved cells are made safe

Making formula-like cells safe changes them, and an undo that changes cells would not give back the original file. The tool resolves this with one rule: it makes safe the cells it writes, and it copies every other byte of the file as it is.

- `apply` replaces only the cells the approved rows name. Quotes, spacing, line endings, the byte order mark and every untouched cell are copied byte for byte. A formula-like cell that was already in your export and that the plan does not touch stays as it was.
- The receipt stores the exact text of each cell that was replaced. `undo` puts that text back, so the restored file has the same SHA-256 as the original export. The run says so, and a test pins it on the sample.
- The one exception: if a cell the plan changed held a formula-like value in the original export, `undo` writes it back with a leading `'`. The tool never writes a formula-like cell, even to restore one. The run then says the restored file is not byte for byte the original, and by how many cells.

## Limits you should know

- This tool changes files. It does not connect to a CRM and cannot check anything in one. Loading a changed file into a CRM is your step, and this tool's undo does not reach into a CRM.
- It is not a substitute for backups, field permissions, validation rules or audit logs in the CRM itself. Keep those.
- The approval time and the data hash are cells of the approved file, like `yes`. Someone who can edit that file can write a new time into it, write the word `none` or another hash over the data hash, or run `approve` again. The age limit guards against an honest approval that has grown old, not against a forged one. `--plan-sha256` detects an edit to the approved file, and that is the defense to use where an agent can write to it.
- The age of an approval is counted on this machine's clock. A wrong clock gives a wrong age. The tool reads the clock and nothing else: it asks no time server.
- A rules file can raise the age limit or turn it off. Keep the rules file where an agent cannot write, as you do the approved plan. Each run prints the limit it used, and the receipt holds the SHA-256 of the rules file.
- A plan approved with version 0.1.0 has no approval time. `apply` refuses it until it is approved again, unless the rules turn the age limit off. `check` and `preview` still read it.
- `apply` acts on what the `approved` column says. It cannot tell who typed `yes`. An agent with write access to the approved file can edit it. The defenses are: run `approve` yourself, pass the hash it prints to `apply --plan-sha256`, and keep the approved file where the agent cannot write. The hash proves the file did not change between your approval and the run. It does not prove that a person looked at it.
- A receipt is as trustworthy as the place it is kept. Someone who can edit both the changed file and the receipt can make an undo write wrong old values into the cells the receipt names. The hashes detect an edit to one of the two, not a matched edit to both. Keep receipts with your backups.
- The hashes are SHA-256 of file bytes. They are fingerprints, not signatures. Nothing here is signed with a key.
- Rules are checked against the columns of the data file. A rule cannot know about anything outside the file, such as who owns a record in the CRM today.
- `--allow-changed` restores a cell only when it holds exactly what the run wrote. Rows that were added, removed or reordered since the run are fine. Cells that were edited since the run are left alone and listed.
- The saved files contain your records. Treat them like the original export. That includes the receipt, which holds the old and new value of every changed cell, and the approved plan.
- The leading `'` added to formula-like cells is visible in some spreadsheet apps. Remove it before importing the file anywhere that would keep it.
- `--json` output is meant for programs. Control characters in it are JSON escapes, which is safe to print, but the values themselves are not cleaned.
- A Markdown table is plain text with everything from your files escaped. Some viewers still turn a bare web address into a link.
- On Windows, the "only your user account can read saved files" protection depends on the folder's own permissions.
- Saving is all or nothing for a step that fails, not for a machine that loses power. If the program is stopped in the instant between giving the changed file its name and giving the receipt its name, one can be there without the other, and a temporary file named `.guardrail-...` can be left in the output folder. It holds your records, so delete it. Run `apply` again with new output names.
- Letter case in file names is judged by the system, not by the disk: on Windows and macOS two output names that differ only in case are refused as one name, on other systems they are two files. On a disk that behaves the other way the tool may refuse a pair of names it could have used, or find the clash only when it saves, in which case it takes the first file back.
- With `--force`, an output that is a symbolic link is followed and the file it points at is replaced. The replacement is a new file, so a hard link to the old one keeps the old content.
- The hard link check needs the file system to give each file a number. Most do. Where one reports no number, the tool falls back to comparing paths and following symbolic links. Without `--force` an existing file is never replaced in either case.
- `npx github:shenrydev/agent-guardrail-starter` runs whatever is in this repository at that moment. If that matters to you, clone the repository, read it, and run your own copy. You can also pin a commit: `npx github:shenrydev/agent-guardrail-starter#<commit>`.
- A hostile file can still make the program use a lot of memory within the limits above, or make it stop with an error. It cannot make it write outside the files you named, send, or run anything.

## The skill

`skills/safe-crm-changes/SKILL.md` is instructions for a coding agent, in plain text. It contains no code and nothing runs when it is installed. It tells the agent to use this tool and to wait for your approval. It is guidance, not enforcement: an agent can ignore it. The checks in the tool are what hold.

## Supply chain

- Zero dependencies and zero build step. What is in the repo is what runs.
- The test workflow pins its one GitHub Action to a commit and has read-only permissions.
- Dependabot keeps that pinned action current.
- The npm package would hold only `bin`, `lib`, `sample`, `skills`, the README, this file, the change log and the license. A test checks the exact list. Nothing publishes it automatically.
- The package is not on npm. Use `npx github:shenrydev/agent-guardrail-starter` or a clone.

## Reporting a problem

Open a private report from the repository's Security tab, under "Report a vulnerability". Please do not open a public issue for security problems.
