// scripts/sync-skills.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 一時的なディレクトリに、スクリプトと Skill と README.md を置いて実行する。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// ルートの README.md から、Skill 一覧と mod 一覧のブロックの目印の行を取り出す。
const README_LINES = readFileSync(join(ROOT, "README.md"), "utf8").split("\n");
const MARKERS = README_LINES.filter((l) => l.includes("skills:list:begin") || l.includes("skills:list:end"));
const MOD_MARKERS = README_LINES.filter((l) => l.includes("skills:mods:begin") || l.includes("skills:mods:end"));

// fixture に mod を1つ置く。
function addMod(dir, manifest, withMarkers = true) {
  mkdirSync(join(dir, "mods", "sample-mod", ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, "mods", "sample-mod", ".claude-plugin", "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  if (withMarkers) writeFileSync(join(dir, "README.md"), `# 一覧\n\n${MARKERS.join("\n")}\n\n${MOD_MARKERS.join("\n")}\n`);
}

function fixture(description, compatibility, license = "MIT") {
  const dir = mkdtempSync(join(tmpdir(), "sync-skills-"));
  mkdirSync(join(dir, "scripts"));
  copyFileSync(join(ROOT, "scripts", "sync-skills.mjs"), join(dir, "scripts", "sync-skills.mjs"));
  writeFileSync(join(dir, "README.md"), `# 一覧\n\n${MARKERS.join("\n")}\n`);
  mkdirSync(join(dir, "sample"));
  const compat = compatibility ? `compatibility: ${compatibility}\n` : "";
  writeFileSync(join(dir, "sample", "SKILL.md"), `---\nname: sample\ndescription: ${description}\n${compat}license: ${license}\n---\n\n# sample\n`);
  return dir;
}

function sync(dir, ...args) {
  return spawnSync(process.execPath, [join(dir, "scripts", "sync-skills.mjs"), ...args], { cwd: dir, encoding: "utf8" });
}

test("description に山括弧があれば、claude.ai に入れられないとして失敗する", () => {
  const dir = fixture("plan/YYYYMMDD_<機能名>.md への保存。");
  const r = sync(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /sample: description に山括弧（< か >）がある/);
});

test("山括弧の無い description なら、生成したあとの --check が通る", () => {
  const dir = fixture("plan/YYYYMMDD_機能名.md への保存。");
  const r = sync(dir);
  assert.equal(r.status, 0, r.stderr);
  const check = sync(dir, "--check");
  assert.equal(check.status, 0, check.stderr);
});

test("description の最初の文と compatibility が体言止めでなければ、表のセルになるとして失敗する", () => {
  const dir = fixture("計画を書き、ファイルに残す。2文目は動詞でよい。", "Node.js 18以降を使う");
  const r = sync(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /sample: description の最初の文が体言止めになっていない（「…に残す」で終わる）/);
  assert.match(r.stderr, /sample: compatibility が体言止めになっていない（「…を使う」で終わる）/);
});

test("一覧の表とマーケットプレイスには、description の最初の文を末尾の句点を除いて入れる", () => {
  const dir = fixture("計画の作成とファイルへの保存。2文目は動詞でよい。", "gitが必要。パッケージを調べるときは、ネットワーク接続も必要");
  const r = sync(dir);
  assert.equal(r.status, 0, r.stderr);
  const readme = readFileSync(join(dir, "README.md"), "utf8");
  assert.match(readme, /^\| \[sample\]\(sample\/\) \| 計画の作成とファイルへの保存 \| gitが必要。パッケージを調べるときは、ネットワーク接続も必要 \| MIT \|$/mu);
  const catalog = JSON.parse(readFileSync(join(dir, ".claude-plugin", "marketplace.json"), "utf8"));
  assert.equal(catalog.plugins[0].description, "計画の作成とファイルへの保存");
});

test("Skill の README のインストールの節に、/plugin のコマンドと、VS Code 拡張向けにターミナルで実行する claude plugin のコマンドを入れる", () => {
  const dir = fixture("計画の作成。");
  const r = sync(dir);
  assert.equal(r.status, 0, r.stderr);
  const readme = readFileSync(join(dir, "sample", "README.md"), "utf8");
  assert.match(readme, /^\/plugin install sample@ngram-skills$/mu);
  assert.match(readme, /^claude plugin marketplace add ngram\/skills$/mu);
  assert.match(readme, /^claude plugin install sample@ngram-skills$/mu);
});

test("SKILL.md にドル記号と数字の並びがあれば、Claude Code が引数で置き換えるとして失敗する", () => {
  const dir = fixture("計画の作成。");
  writeFileSync(join(dir, "sample", "SKILL.md"), "---\nname: sample\ndescription: 計画の作成。\nlicense: MIT\n---\n\n# sample\n\n```bash\ncase \"$1\" in\n```\n");
  const r = sync(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /sample: SKILL\.md の10行目に「\$1」がある/);

  writeFileSync(join(dir, "sample", "SKILL.md"), "---\nname: sample\ndescription: 計画の作成。\nlicense: MIT\n---\n\n# sample\n\n```bash\necho \"${1}\" \"$ARGUMENTS\"\n```\n");
  assert.equal(sync(dir).status, 0, "波括弧で囲んだ形と $ARGUMENTS は通る");
});

test("一覧の表のライセンスの列で、license に書いたファイルと、ルートの LICENSE をリンクにする", () => {
  const dir = fixture("計画の作成。", undefined, "Unlicense AND MIT。元の部分はUnlicense（LICENSE.txt）、足した部分はMIT（LICENSE-MIT.txt）");
  writeFileSync(join(dir, "sample", "LICENSE.txt"), "Unlicense\n");
  writeFileSync(join(dir, "sample", "LICENSE-MIT.txt"), "MIT\n");
  const r = sync(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    readFileSync(join(dir, "README.md"), "utf8"),
    /\| Unlicense AND MIT。元の部分はUnlicense（\[LICENSE\.txt\]\(sample\/LICENSE\.txt\)）、足した部分はMIT（\[LICENSE-MIT\.txt\]\(sample\/LICENSE-MIT\.txt\)） \|$/mu,
  );

  const mit = fixture("計画の作成。");
  writeFileSync(join(mit, "LICENSE"), "MIT License\n");
  assert.equal(sync(mit).status, 0);
  assert.match(readFileSync(join(mit, "README.md"), "utf8"), /\| \[MIT\]\(LICENSE\) \|$/mu);
});

test("mods/ の下の mod を、マーケットプレイスと README の mod 一覧に載せる", () => {
  const dir = fixture("計画の作成。");
  writeFileSync(join(dir, "LICENSE"), "MIT License\n");
  addMod(dir, { name: "sample-mod", description: "進捗を表示するペイン。2文目は動詞でよい。", license: "MIT" });
  const r = sync(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1個のmodを確かめた: sample-mod/u);
  const catalog = JSON.parse(readFileSync(join(dir, ".claude-plugin", "marketplace.json"), "utf8"));
  assert.deepEqual(catalog.plugins.map((p) => [p.name, p.source]), [
    ["sample", "./sample"],
    ["sample-mod", "./mods/sample-mod"],
    ["ngram", "./"],
  ]);
  // まとめたプラグインには、Skill だけを入れ、mod は入れない。
  assert.deepEqual(catalog.plugins[2].skills, ["./sample"]);
  assert.equal(catalog.plugins[1].description, "進捗を表示するペイン");
  const readme = readFileSync(join(dir, "README.md"), "utf8");
  assert.match(readme, /^\| \[sample-mod\]\(mods\/sample-mod\/\) \| 進捗を表示するペイン \| \[MIT\]\(LICENSE\) \|$/mu);
  assert.equal(sync(dir, "--check").status, 0, "生成したあとの --check が通る");
});

test("すべての Skill をまとめたプラグインを、ルートを source にして生成し、Skill の README に呼び出し名を書く", () => {
  const dir = fixture("計画の作成。");
  mkdirSync(join(dir, "other"));
  writeFileSync(join(dir, "other", "SKILL.md"), "---\nname: other\ndescription: 確認の手順。\nlicense: MIT\n---\n\n# other\n");
  assert.equal(sync(dir).status, 0);
  const bundle = JSON.parse(readFileSync(join(dir, ".claude-plugin", "marketplace.json"), "utf8")).plugins.find((p) => p.name === "ngram");
  assert.equal(bundle.source, "./");
  assert.deepEqual(bundle.skills, ["./other", "./sample"], "Skill を足すと、まとめたプラグインにも入る");
  assert.match(readFileSync(join(dir, "sample", "README.md"), "utf8"), /`\/ngram:sample`で呼び出せる/u);
});

test("Skill の name が、まとめたプラグインの名前と同じなら失敗する", () => {
  const dir = fixture("計画の作成。");
  mkdirSync(join(dir, "ngram"));
  writeFileSync(join(dir, "ngram", "SKILL.md"), "---\nname: ngram\ndescription: 確認の手順。\nlicense: MIT\n---\n\n# ngram\n");
  const r = sync(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ngram: name「ngram」が、すべての Skill をまとめたプラグインの名前と同じ/u);
});

test("mod の plugin.json の name、description、license を検査する", () => {
  const dir = fixture("計画の作成。");
  addMod(dir, { name: "other-name", description: "進捗を表示する。" });
  const r = sync(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /mods\/sample-mod: plugin\.json の name「other-name」がディレクトリ名「sample-mod」と違う/u);
  assert.match(r.stderr, /mods\/sample-mod: plugin\.json の description の最初の文が体言止めになっていない/u);
  assert.match(r.stderr, /mods\/sample-mod: plugin\.json に license が無い/u);
});

test("mod があるのに README に mod 一覧のマーカーが無ければ失敗する", () => {
  const dir = fixture("計画の作成。");
  addMod(dir, { name: "sample-mod", description: "進捗の表示。", license: "MIT" }, false);
  const r = sync(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /README\.md に mod 一覧のマーカーが無い/u);
});

test("マーカーの中の空白が除かれていても、生成したブロックとして置き換え、ブロックを足さない", () => {
  const dir = fixture("計画の作成。");
  assert.equal(sync(dir).status, 0);
  const path = join(dir, "sample", "README.md");
  const generated = readFileSync(path, "utf8");
  // fix_spacing.mjs --fix が、マーカーの「sync-skills.mjs が」の空白を除いたときの形。
  const squeezed = generated.replace("sync-skills.mjs が生成する", "sync-skills.mjsが生成する");
  assert.notEqual(squeezed, generated);
  writeFileSync(path, `${squeezed}\n## 使い方\n\n手で書いた部分\n`);
  assert.equal(sync(dir).status, 0);
  const readme = readFileSync(path, "utf8");
  assert.equal(readme.match(/skills:readme:begin/gu).length, 1);
  assert.match(readme, /sync-skills\.mjs が生成する/u);
  assert.match(readme, /\n## 使い方\n\n手で書いた部分\n$/u);
  assert.equal(sync(dir, "--check").status, 0);
});

test("生成したブロックが2つ以上あれば --check は失敗し、生成すると1つにまとめ、手で書いた部分を残す", () => {
  const dir = fixture("計画の作成。");
  assert.equal(sync(dir).status, 0);
  const path = join(dir, "sample", "README.md");
  const block = readFileSync(path, "utf8").trimEnd();
  const old = block.replace("sync-skills.mjs が生成する", "sync-skills.mjsが生成する");
  writeFileSync(path, `${block}\n\n${old}\n\n## 使い方\n\n手で書いた部分\n`);
  const check = sync(dir, "--check");
  assert.notEqual(check.status, 0);
  assert.match(check.stderr, /sample[\\/]README\.md: 生成したブロックが2個ある/u);
  const r = sync(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /生成したブロックが2個ある。1つにまとめた/u);
  assert.equal(readFileSync(path, "utf8"), `${block}\n\n## 使い方\n\n手で書いた部分\n`);
  assert.equal(sync(dir, "--check").status, 0);
});

test("license に書いたファイルが Skill のディレクトリに無ければ失敗する", () => {
  const dir = fixture("計画の作成。", undefined, "Unlicense（LICENSE.txt）");
  const r = sync(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /sample: license に書いたファイル「LICENSE\.txt」が Skill のディレクトリに無い/);
});

// fixture を git のリポジトリにする。git が無ければ false を返す。
function gitInit(dir) {
  return spawnSync("git", ["init", "-q"], { cwd: dir }).status === 0;
}

// テストのソースに見えない文字そのものを書かないよう、コードポイントから作る。
const BOM = String.fromCodePoint(0xfeff);
const ZWSP = String.fromCodePoint(0x200b);

test("git のリポジトリでは、.gitignore で除外したファイルの CRLF と見えない文字を指摘しない", (t) => {
  const dir = fixture("計画の作成。");
  if (!gitInit(dir)) return t.skip("git が無い");
  assert.equal(sync(dir).status, 0);
  writeFileSync(join(dir, ".gitignore"), "logs/\n");
  mkdirSync(join(dir, "logs"));
  writeFileSync(join(dir, "logs", "review.log"), `a\r\n${ZWSP}b\r\n`);
  const check = sync(dir, "--check");
  assert.equal(check.status, 0, check.stderr);
});

test("git のリポジトリでも、追跡中と未追跡のファイルの CRLF と見えない文字は指摘する", (t) => {
  const dir = fixture("計画の作成。");
  if (!gitInit(dir)) return t.skip("git が無い");
  assert.equal(sync(dir).status, 0);
  writeFileSync(join(dir, "sample", "tracked.md"), "a\r\n");
  spawnSync("git", ["add", "sample/tracked.md"], { cwd: dir });
  writeFileSync(join(dir, "sample", "untracked.md"), `a\n${BOM}b\n`);
  const check = sync(dir, "--check");
  assert.notEqual(check.status, 0);
  assert.match(check.stderr, /sample[\\/]tracked\.md: 改行が LF でない/u);
  assert.match(check.stderr, /sample[\\/]untracked\.md:2: 見えない文字/u);
});

test("git のリポジトリでなければ、すべてのファイルの CRLF を指摘する", () => {
  const dir = fixture("計画の作成。");
  assert.equal(sync(dir).status, 0);
  mkdirSync(join(dir, "logs"));
  writeFileSync(join(dir, "logs", "review.log"), "a\r\n");
  const check = sync(dir, "--check");
  assert.notEqual(check.status, 0);
  assert.match(check.stderr, /logs[\\/]review\.log: 改行が LF でない/u);
});
