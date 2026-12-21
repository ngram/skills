// git-commit/scripts/check_staged.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 仕込む値は、このファイル自体が検査に当たらないよう、実行時に組み立てる。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO, "git-commit", "scripts", "check_staged.mjs");
const ROOT = mkdtempSync(join(tmpdir(), "check-staged-"));
const GITCONFIG = join(ROOT, "gitconfig");
writeFileSync(GITCONFIG, "[user]\n\tname = Dev\n\temail = dev@example.com\n");
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: "1" };
const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;

let count = 0;

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, env: ENV, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

function put(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function repo(files = {}) {
  const dir = join(ROOT, `repo-${++count}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [path, content] of Object.entries(files)) put(join(dir, path), content);
  git(dir, "add", "-A", "-f");
  return dir;
}

const run = (cwd, script = SCRIPT, ...args) => spawnSync(process.execPath, [script, ...args], { cwd, env: ENV, encoding: "utf8" });

// repo-privacy-audit の無い場所に置いた git-commit。
function alone() {
  const base = join(ROOT, `skills-${++count}`);
  cpSync(join(REPO, "git-commit"), join(base, "git-commit"), { recursive: true });
  return { base, script: join(base, "git-commit", "scripts", "check_staged.mjs") };
}

test("問題の無いファイルは終了コード0", () => {
  const r = run(repo({ "src/main.js": "ok\n", "database/x.js": "ok\n", ".claude/settings.json": "{}\n" }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /パス: 問題なし\n秘密情報と個人情報: 問題なし/);
});

test("除外すべき場所のファイルを示し、数が多ければまとめる", () => {
  const files = { "app/dist/a.js": "1", "data/日本語 名.csv": "1", ".claude/settings.local.json": "{}" };
  for (let i = 0; i < 5; i++) files[`node_modules/x/${i}.js`] = "1";
  const r = run(repo(files));
  assert.equal(r.status, 1);
  for (const p of ["app/dist/a.js", "data/日本語 名.csv", ".claude/settings.local.json", "node_modules/x/0.js"]) assert.ok(r.stdout.includes(p), p);
  assert.ok(!r.stdout.includes("node_modules/x/4.js"));
  assert.match(r.stdout, /ほか 2 件/);
  assert.match(r.stdout, /パス: 指摘あり/);
});

test("消したファイルは見ない", () => {
  const dir = repo({ "dist/a.js": "1" });
  git(dir, "commit", "-q", "-m", "init");
  rmSync(join(dir, "dist"), { recursive: true });
  git(dir, "add", "-A");
  const r = run(dir);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /調べるファイルが無い/);
});

test("秘密情報を伏せて示し、サブディレクトリからでも全体を調べる", () => {
  const dir = repo({ "config.yml": `key: ${TOKEN}\n`, "sub/a.txt": "ok\n" });
  const r = run(join(dir, "sub"));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /GitHub のトークン: ghp_…/);
  assert.match(r.stdout, /秘密情報と個人情報: 指摘あり/);
  assert.ok(!r.stdout.includes(TOKEN));
});

test("-- の後ろを scan.mjs に渡す", () => {
  const dir = repo({ "a.txt": "kumquat\n" });
  assert.equal(run(dir).status, 0);
  assert.equal(run(dir, SCRIPT, "--", "--term", "kumquat").status, 1);
  const bad = run(dir, SCRIPT, "--", "--unknown");
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /秘密情報と個人情報: 失敗/);
});

test("repo-privacy-audit が無いか古ければ、省いた理由を示してパスだけを調べる", () => {
  const { base, script } = alone();
  const dir = repo({ "config.yml": `key: ${TOKEN}\n` });
  const none = run(dir, script);
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.match(none.stdout, /秘密情報と個人情報: 省略（repo-privacy-audit の Skill が見つからない）/);

  put(join(base, "repo-privacy-audit", "SKILL.md"), "---\nname: repo-privacy-audit\n---\n");
  put(join(base, "repo-privacy-audit", "scripts", "scan.mjs"), 'console.log("--repo だけ");\n');
  const old = run(dir, script);
  assert.equal(old.status, 0);
  assert.match(old.stdout, /省略（repo-privacy-audit のバージョンが古く/);

  assert.equal(run(dir, script, "--privacy-audit", join(REPO, "repo-privacy-audit")).status, 1);
  assert.equal(run(dir, script, "--privacy-audit", join(base, "none")).status, 2);
});

test("使い方の誤りとリポジトリの外は終了コード2", () => {
  assert.equal(run(repo(), SCRIPT, "--unknown").status, 2);
  const outside = join(ROOT, "outside");
  mkdirSync(outside);
  assert.equal(run(outside).status, 2);
});
