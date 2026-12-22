// spell-check/scripts/add_word.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// typos が無ければ、typos が要るテストは飛ばす。CI では REQUIRE_TYPOS=1 にして、黙って飛ばされないようにする。
// 登録する誤字は、このファイル自体が typos の指摘に当たらないよう、実行時に組み立てる。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "spell-check", "scripts");
const SCRIPT = join(SCRIPTS, "add_word.mjs");
const CHECK = join(SCRIPTS, "check_spelling.mjs");
const ROOT = mkdtempSync(join(tmpdir(), "add-word-test-"));
const GITCONFIG = join(ROOT, "gitconfig");
writeFileSync(GITCONFIG, "");
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: "1" };

// typos が指摘する語。
const WORD = ["te", "h"].join("");
const WORD2 = ["ad", "n"].join("");
const SHORT = ["f", "o"].join("");

const HAS_TYPOS = spawnSync("typos", ["--version"]).error?.code !== "ENOENT";
if (process.env.REQUIRE_TYPOS === "1") assert.ok(HAS_TYPOS, "REQUIRE_TYPOS=1 なのに typos が見つからない");
const skip = HAS_TYPOS ? false : "typos が見つからない";

let count = 0;
function newRepo(files = {}) {
  const dir = join(ROOT, `repo-${++count}`);
  mkdirSync(dir);
  const r = spawnSync("git", ["init", "-q"], { cwd: dir, env: ENV, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  write(dir, files);
  return dir;
}

function write(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

const read = (dir, path) => readFileSync(join(dir, path), "utf8");

function add(cwd, ...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env: ENV, encoding: "utf8" });
}

function check(cwd, ...files) {
  return spawnSync(process.execPath, [CHECK, "files", ...files], { cwd, env: ENV, encoding: "utf8" });
}

test.after(() => rmSync(ROOT, { recursive: true, force: true }));

test("直下に設定が無ければ _typos.toml を作り、check_spelling.mjs の指摘が消える", { skip }, () => {
  const dir = newRepo({ "a.md": `Use ${WORD} here.\n` });
  assert.equal(check(dir, "a.md").status, 1);
  const r = add(dir, "--word", WORD.toUpperCase(), "--file", "a.md");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(dir, "_typos.toml"), `[default.extend-words]\n${WORD} = "${WORD}"\n`);
  assert.match(r.stdout, new RegExp(`_typos.toml: \\[default.extend-words\\] に ${WORD} = "${WORD}" を足した（ファイルを作った）`, "u"));
  assert.equal(check(dir, "a.md").status, 0);
});

test("最寄りの設定と直下の設定の両方に足し、最寄りが直下なら1つだけに足す。同じ語を2回登録しても行は1つ", { skip }, () => {
  const sub = "[default]\nextend-ignore-re = ['x']\n";
  const top = "# 辞書\n[default.extend-words]\nfoo = \"foo\"\n\n# 次の表\n[files]\nextend-exclude = []\n";
  const dir = newRepo({ "docs/_typos.toml": sub, "typos.toml": top, "docs/a.md": `${WORD}\n`, "b.md": `${WORD2}\n` });
  const r = add(dir, "--word", WORD, "--file", "docs/a.md");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(dir, "docs/_typos.toml"), `${sub}\n[default.extend-words]\n${WORD} = "${WORD}"\n`);
  assert.equal(read(dir, "typos.toml"), top.replace('foo = "foo"\n', `foo = "foo"\n${WORD} = "${WORD}"\n`));
  assert.equal(check(dir, "docs/a.md").status, 0);
  const again = add(dir, "--word", WORD, "--file", "docs/a.md");
  assert.equal(again.status, 0);
  assert.match(again.stdout, /^登録済み/u);
  assert.equal(read(dir, "typos.toml").split(`${WORD} =`).length, 2);
  // 最寄りの設定が直下のもの。
  const before = read(dir, "docs/_typos.toml");
  assert.equal(add(dir, "--word", WORD2, "--file", "b.md").status, 0);
  assert.equal(read(dir, "docs/_typos.toml"), before);
  assert.match(read(dir, "typos.toml"), new RegExp(`${WORD2} = "${WORD2}"`, "u"));
  assert.equal(check(dir, "b.md").status, 0);
});

test("pyproject.toml と Cargo.toml には、形式に合う表の名前で足す", { skip }, () => {
  const py = newRepo({ "pyproject.toml": "[project]\nname = \"x\"\n\n[tool.typos.default]\nextend-ignore-re = []\n" });
  assert.equal(add(py, "--word", WORD).status, 0);
  assert.match(read(py, "pyproject.toml"), new RegExp(`\\[tool\\.typos\\.default\\.extend-words\\]\n${WORD} = "${WORD}"\n$`, "u"));
  assert.equal(existsSync(join(py, "_typos.toml")), false);

  const cargo = newRepo({ "Cargo.toml": "[package]\nname = \"x\"\n\n[package.metadata.typos.default.extend-words]\nfoo = \"foo\"\n" });
  assert.equal(add(cargo, "--word", WORD).status, 0);
  assert.match(read(cargo, "Cargo.toml"), new RegExp(`foo = "foo"\n${WORD} = "${WORD}"\n$`, "u"));

  // package と workspace の両方の表があれば、typos が使う workspace に足す。
  const both = newRepo({ "Cargo.toml": "[package]\nname = \"x\"\n[package.metadata.typos.default]\n[workspace]\n[workspace.metadata.typos.default]\n" });
  assert.equal(add(both, "--name", SHORT).status, 0);
  assert.match(read(both, "Cargo.toml"), new RegExp(`\\[workspace\\.metadata\\.typos\\.default\\]\nextend-ignore-re = \\['${SHORT}'\\]\n$`, "u"));
});

test("typos の表の無い pyproject.toml だけなら _typos.toml を作り、typos.toml と _typos.toml があれば typos.toml に足す", { skip }, () => {
  const py = newRepo({ "pyproject.toml": "[project]\nname = \"x\"\n" });
  assert.equal(add(py, "--word", WORD).status, 0);
  assert.equal(read(py, "pyproject.toml"), "[project]\nname = \"x\"\n");
  assert.ok(existsSync(join(py, "_typos.toml")));

  const two = newRepo({ "typos.toml": "", "_typos.toml": "" });
  assert.equal(add(two, "--word", WORD).status, 0);
  assert.match(read(two, "typos.toml"), new RegExp(WORD, "u"));
  assert.equal(read(two, "_typos.toml"), "");
});

test("--name は特殊文字をエスケープし、' を含めば基本文字列で書く", { skip }, () => {
  const dir = newRepo({ "a.md": `x ${SHORT}.bar-baz y\n`, "b.md": `${SHORT} here\n` });
  const r = add(dir, "--name", `${SHORT}.bar-baz`, "--file", "a.md");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(dir, "_typos.toml"), `[default]\nextend-ignore-re = ['${SHORT}\\.bar-baz']\n`);
  assert.equal(check(dir, "a.md").status, 0);
  // 名前の部分だけが通り、同じ綴りの誤字は指摘される。
  assert.equal(check(dir, "b.md").status, 1);
  assert.equal(add(dir, "--name", `${SHORT}'s`).status, 0);
  assert.equal(read(dir, "_typos.toml"), `[default]\nextend-ignore-re = ['${SHORT}\\.bar-baz', "${SHORT}'s"]\n`);
});

test("既にある extend-ignore-re の複数行と1行の配列に足し、文字列の中の ] で誤らない", { skip }, () => {
  const multi = "[default]\nextend-ignore-re = [\n  'a\\]b', # ]\n  \"c]\"\n]\n";
  const dir = newRepo({ "_typos.toml": multi });
  assert.equal(add(dir, "--name", SHORT).status, 0);
  assert.equal(read(dir, "_typos.toml"), `[default]\nextend-ignore-re = [\n  'a\\]b', # ]\n  "c]",\n  '${SHORT}'\n]\n`);
  assert.equal(add(dir, "--name", "x.y").status, 0);
  assert.equal(read(dir, "_typos.toml"), `[default]\nextend-ignore-re = [\n  'a\\]b', # ]\n  "c]",\n  '${SHORT}',\n  'x\\.y'\n]\n`);
  assert.match(add(dir, "--name", SHORT).stdout, /は既にある/u);

  const one = newRepo({ "_typos.toml": "[default]\nextend-ignore-re = ['a]', \"b\"] # c\n" });
  assert.equal(add(one, "--name", SHORT).status, 0);
  assert.equal(read(one, "_typos.toml"), `[default]\nextend-ignore-re = ['a]', "b", '${SHORT}'] # c\n`);
});

test("確認が失敗したら終了コード1で、書き換えたファイルを元に戻し、作ったファイルを消す", { skip }, () => {
  const inline = "[default]\nextend-words = { foo = \"foo\" }\n";
  const dir = newRepo({ "docs/typos.toml": inline, "docs/a.md": `${WORD}\n` });
  const r = add(dir, "--word", WORD, "--file", "docs/a.md");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /書く前の内容に戻した/u);
  assert.equal(read(dir, "docs/typos.toml"), inline);
  assert.equal(existsSync(join(dir, "_typos.toml")), false);
});

test("改行コードと BOM を保つ", { skip }, () => {
  const dir = newRepo({ "_typos.toml": "\uFEFF[default.extend-words]\r\nfoo = \"foo\"\r\n" });
  assert.equal(add(dir, "--word", WORD).status, 0);
  assert.equal(read(dir, "_typos.toml"), `\uFEFF[default.extend-words]\r\nfoo = "foo"\r\n${WORD} = "${WORD}"\r\n`);
});

test("使い方の誤りとリポジトリの外は終了コード2で、何も書かない", { skip }, () => {
  const dir = newRepo();
  for (const args of [[], ["--word"], ["--word", "a", "--name", "b"], ["--word", "a", "--word", "b"], ["--word", "a-b"], ["--word", "12"], ["--file", "x"], ["--other", "x"]]) {
    assert.equal(add(dir, ...args).status, 2, args.join(" "));
  }
  assert.equal(add(dir, "--word", WORD, "--file", "missing.md").status, 2);
  assert.equal(existsSync(join(dir, "_typos.toml")), false);
  const outside = mkdtempSync(join(tmpdir(), "add-word-outside-"));
  try {
    const r = add(outside, "--word", WORD);
    assert.equal(r.status, 2);
    assert.match(r.stdout, /リポジトリの外/u);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test("--file のファイルに、登録した名前についての指摘が残れば終了コード1で、設定を元に戻す。ファイルに書かれた形なら通る", { skip }, () => {
  // ファイルでは正規表現の中に <domain>\.lt と書かれているので、<domain>.lt を登録しても指摘は消えない。
  const domain = ["lo", "ca"].join("");
  const top = "[default.extend-words]\nfoo = \"foo\"\n";
  const dir = newRepo({ "typos.toml": top, "a.mjs": `const re = /example\\.com|${domain}\\.lt/;\n` });
  const r = add(dir, "--name", `${domain}.lt`, "--file", "a.mjs");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /ファイルに書かれた形のまま/u);
  assert.match(r.stdout, new RegExp(`a\\.mjs:1: ${domain}`, "u"));
  assert.equal(read(dir, "typos.toml"), top);
  const ok = add(dir, "--name", `${domain}\\.lt`, "--file", "a.mjs");
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(read(dir, "typos.toml"), new RegExp(`extend-ignore-re = \\['${domain}\\\\\\\\\\\\\\.lt'\\]`, "u"));
  assert.equal(check(dir, "a.mjs").status, 0);
});

test("--file のファイルにある、登録と関係の無い誤字では失敗にしない。--file が無ければ、ファイルで確かめていないことを示す", { skip }, () => {
  const dir = newRepo({ "a.md": `${WORD} and ${WORD2}\n` });
  const r = add(dir, "--word", WORD, "--file", "a.md");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /ファイルでは確かめていない/u);
  const n = add(dir, "--name", `${SHORT}.x`);
  assert.equal(n.status, 0, n.stdout + n.stderr);
  assert.match(n.stdout, /--file が無いので、ファイルでは確かめていない/u);
});

test("リポジトリの外の --file は、直下の設定で確かめる", { skip }, () => {
  const dir = newRepo();
  const outside = mkdtempSync(join(tmpdir(), "add-word-outside-"));
  try {
    const draft = join(outside, "draft.txt");
    writeFileSync(draft, `x ${SHORT}\\.y z\n`);
    assert.equal(add(dir, "--name", `${SHORT}.y`, "--file", draft).status, 1);
    assert.equal(existsSync(join(dir, "_typos.toml")), false);
    assert.equal(add(dir, "--name", `${SHORT}\\.y`, "--file", draft).status, 0);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test("--word で、指摘された語と違う語を渡すと、--file のファイルに指摘が残るので終了コード1", { skip }, () => {
  const longer = `${WORD}m`;
  const dir = newRepo({ "a.md": `x ${longer} y\n` });
  const r = add(dir, "--word", WORD, "--file", "a.md");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /指摘された語のまま/u);
  assert.equal(existsSync(join(dir, "_typos.toml")), false);
  assert.equal(add(dir, "--word", longer, "--file", "a.md").status, 0);
  assert.equal(check(dir, "a.md").status, 0);
});
