// git-commit/scripts/check_draft.mjs と skill_paths.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// textlint と spell-check は、一時ディレクトリに置いた代わりのスクリプトで動かす。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = mkdtempSync(join(tmpdir(), "check-draft-"));
const GOOD = "feat: 案内の追加\n";
const SPACED = "feat: Claude Code の設定の追加\n";
const POLITE = "feat: 案内の追加\n\n- 案内を追加します\n";

let count = 0;

function put(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

// 受け取った引数を表示し、決めた終了コードで終わるスクリプト。
const fake = (label, status, text = "") => `console.log(${JSON.stringify(label)}, JSON.stringify(process.argv.slice(2)));\nconsole.log(${JSON.stringify(text)});\nprocess.exitCode = ${status};\n`;

function putSkill(dir, name, script, content) {
  put(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: 例\n---\n`);
  return put(join(dir, "scripts", script), content);
}

const putSpeller = (dir, label, status = 0, text = "", name = "spell-check") => putSkill(dir, name, "check_spelling.mjs", fake(label, status, text));

// git-commit のコピーを、指定した場所に置く。
function installSelf(...path) {
  const dir = join(ROOT, `skills-${++count}`, ...path);
  cpSync(join(REPO, "git-commit"), dir, { recursive: true });
  return { dir, base: join(ROOT, `skills-${count}`), script: join(dir, "scripts", "check_draft.mjs") };
}

function project(files = {}) {
  const dir = join(ROOT, `project-${++count}`);
  mkdirSync(dir);
  assert.equal(spawnSync("git", ["init", "-q", dir]).status, 0);
  for (const [path, content] of Object.entries(files)) put(join(dir, path), content);
  return dir;
}

const textlint = (status, text = "", bin = { textlint: "./bin/textlint.js" }) => ({
  ".textlintrc.json": "{}",
  "node_modules/textlint/package.json": JSON.stringify({ name: "textlint", bin }),
  "node_modules/textlint/bin/textlint.js": fake("TEXTLINT", status, text),
});

function run(script, cwd, message, ...args) {
  const file = put(join(ROOT, `draft-${++count}.md`), message);
  const r = spawnSync(process.execPath, [script, file, ...args], { cwd, encoding: "utf8" });
  return { ...r, file, summary: r.stdout.split("== まとめ\n")[1] ?? "" };
}

test("どの Skill も設定も無ければ、省いた検査を示し、空白を見る", () => {
  const { script } = installSelf("git-commit");
  const dir = project();
  const ok = run(script, dir, GOOD);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(ok.summary, "textlint: 省略（設定が無い）\n綴り: 省略（spell-check の Skill が見つからない）\n書式: 問題なし\n");

  const ng = run(script, dir, SPACED);
  assert.equal(ng.status, 1);
  assert.match(ng.stdout, /英数字かインラインコードの間に空白/);
  assert.match(ng.summary, /書式: 指摘あり/);
  assert.equal(run(script, dir, SPACED, "--no-spacing").status, 0);
});

test("textlint の設定があれば textlint を設定付きで起動し、空白は textlint に任せる", () => {
  const { script } = installSelf("git-commit");
  const dir = project(textlint(0));
  const r = run(script, dir, SPACED);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /TEXTLINT \["--config",".*\.textlintrc\.json",".*draft-\d+\.md"\]/);
  assert.match(r.summary, /textlint: 問題なし/);
});

test("package.json の textlint の設定と、文字列の bin も使える", () => {
  const { script } = installSelf("git-commit");
  const files = textlint(0, "", "./bin/textlint.js");
  delete files[".textlintrc.json"];
  const r = run(script, project({ ...files, "package.json": '{"textlint":{"rules":{}}}' }), GOOD);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /TEXTLINT \[".*draft-\d+\.md"\]/);
  assert.match(run(script, project({ "package.json": "{}" }), GOOD).summary, /textlint: 省略/);
});

test("前の検査で指摘や失敗があっても、残りの検査を行う", () => {
  const { base, script } = installSelf("git-commit");
  putSpeller(join(base, "spell-check"), "SPELL", 1, "誤字");
  const found = run(script, project(textlint(1, "指摘")), POLITE);
  assert.equal(found.status, 1);
  assert.equal(found.summary, "textlint: 指摘あり\n綴り: 指摘あり\n書式: 指摘あり\n");
  assert.match(found.stdout, /SPELL \["files",".*draft-\d+\.md"\]/);

  const failed = run(script, project(textlint(2, "壊れた設定")), POLITE);
  assert.equal(failed.status, 2);
  assert.equal(failed.summary, "textlint: 失敗（終了コード 2）\n綴り: 指摘あり\n書式: 指摘あり\n");
});

test("設定があるのに textlint が入っていなければ、ほかの検査を終えてから終了コード2", () => {
  const { script } = installSelf("git-commit");
  const r = run(script, project({ ".textlintrc": "{}" }), GOOD);
  assert.equal(r.status, 2);
  assert.match(r.summary, /textlint: 失敗（.*textlint が無い/);
  assert.match(r.summary, /書式: 問題なし/);
});

test("textlint が規則を読めなかったときは、終了コード1でも失敗にする", () => {
  const { script } = installSelf("git-commit");
  const r = run(script, project(textlint(1, "== No rules found, textlint hasn’t done anything ==")), GOOD);
  assert.equal(r.status, 2);
  assert.match(r.summary, /textlint: 失敗（textlint の規則を1つも読めていない/);
});

test("検査のスクリプトが例外で終わったときは、指摘ではなく失敗にする", () => {
  const { base, script } = installSelf("git-commit");
  putSkill(join(base, "spell-check"), "spell-check", "check_spelling.mjs", 'throw new Error("こわれた");\n');
  const r = run(script, project(), GOOD);
  assert.equal(r.status, 2);
  assert.match(r.summary, /綴り: 失敗/);
});

test("typos が無いときの出力は、省略として示す", () => {
  const { base, script } = installSelf("git-commit");
  const message = "typosが見つからないため、スペルの確認を飛ばした";
  putSpeller(join(base, "spell-check"), "SPELL", 0, message);
  const r = run(script, project(), GOOD);
  assert.equal(r.status, 0);
  assert.match(r.summary, /綴り: 省略（typos が無い）/);
  // 見分けに使う文が、実際のスクリプトにもある。
  assert.ok(readFileSync(join(REPO, "spell-check", "scripts", "check_spelling.mjs"), "utf8").includes(message));
});

test("--limit で1行目の桁数を変えられる", () => {
  const { script } = installSelf("git-commit");
  const long = `fix: ${"案".repeat(36)}\n`;
  assert.equal(run(script, project(), long).status, 1);
  assert.equal(run(script, project(), long, "--limit", "80").status, 0);
});

test("claude.ai からの同期の置き場所から探し、新しいものを採る", () => {
  const { base, script } = installSelf("git-commit~g2", "skills", "git-commit");
  const old = join(base, "spell-check", "skills", "spell-check");
  putSpeller(old, "OLD");
  putSpeller(join(base, "spell-check~g3", "skills", "spell-check"), "NEW");
  utimesSync(join(old, "scripts"), new Date(2020, 0, 1), new Date(2020, 0, 1));
  const r = run(script, project(), GOOD);
  assert.match(r.stdout, /NEW/);
  assert.ok(!r.stdout.includes("OLD"));
});

test("Skill ごとのプラグインの置き場所から探し、新しいバージョンを採る", () => {
  const { base, script } = installSelf("git-commit", "abc123");
  const old = join(base, "spell-check", "zzz");
  putSpeller(old, "OLD");
  putSpeller(join(base, "spell-check", "aaa"), "NEW");
  utimesSync(join(old, "scripts"), new Date(2020, 0, 1), new Date(2020, 0, 1));
  assert.match(run(script, project(), GOOD).stdout, /NEW/);
});

test("name の違うディレクトリは使わず、引数の場所は探す処理より優先する", () => {
  const { base, script } = installSelf("git-commit");
  putSpeller(join(base, "spell-check"), "OTHER", 0, "", "other-skill");
  assert.match(run(script, project(), GOOD).summary, /綴り: 省略/);

  putSpeller(join(base, "spell-check"), "SIBLING");
  const given = join(base, "elsewhere");
  putSpeller(given, "GIVEN");
  const r = run(script, project(), GOOD, "--spell-check", given);
  assert.match(r.stdout, /GIVEN/);
  assert.ok(!r.stdout.includes("SIBLING"));
  assert.equal(run(script, project(), GOOD, "--spell-check", join(base, "none")).status, 2);
});

test("使い方の誤りは終了コード2", () => {
  const { script } = installSelf("git-commit");
  const dir = project();
  assert.equal(run(script, dir, GOOD, "--unknown").status, 2);
  assert.equal(run(script, dir, GOOD, "--limit", "abc").status, 2);
  assert.equal(run(script, dir, GOOD, "--limit").status, 2);
  assert.equal(spawnSync(process.execPath, [script], { cwd: dir }).status, 2);
  assert.equal(spawnSync(process.execPath, [script, "none.md"], { cwd: dir }).status, 2);
  assert.equal(spawnSync(process.execPath, [script, "--help"], { cwd: dir }).status, 0);
});
