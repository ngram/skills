// repo-privacy-audit/scripts/scan.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// 仕込む値（トークン、メールアドレスなど）は、このファイル自体が検査に当たらないよう、実行時に組み立てる。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "repo-privacy-audit", "scripts", "scan.mjs");
const ROOT = mkdtempSync(join(tmpdir(), "scan-"));
// 利用者の git の設定（署名の強制など）に左右されないよう、空の設定で動かす。
const GITCONFIG = join(ROOT, "gitconfig");
writeFileSync(GITCONFIG, "");
const BASE_ENV = { ...process.env, GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: "1" };

const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;
const PERSONAL = ["taro.yamada", "gmail.com"].join("@");
const NOREPLY = ["1+dev", "users.noreply.github.com"].join("@");
const DEV = ["Dev", NOREPLY];
const KEY_HEADER = ["-----BEGIN", "OPENSSH", "PRIVATE", "KEY-----"].join(" ");
const PASSWORD = "Hunter2".repeat(2);
const HOME_PATH = ["", "Users", "hanako", "work"].join("/");
const PRIVATE_IP = [10, 1, 2, 3].join(".");

let count = 0;

function git(cwd, args, [name, email] = DEV) {
  const env = { ...BASE_ENV, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function newRepo() {
  const dir = join(ROOT, `repo-${++count}`);
  mkdirSync(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  return dir;
}

// files の値が null のファイルは消す。
function commit(dir, files, message, who = DEV) {
  for (const [path, content] of Object.entries(files)) {
    const p = join(dir, path);
    if (content === null) rmSync(p);
    else {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content);
    }
  }
  git(dir, ["add", "-A"], who);
  git(dir, ["commit", "-q", "-m", message], who);
  return git(dir, ["rev-parse", "HEAD"]);
}

function scan(...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: BASE_ENV });
}

// 秘密情報を入れてから消したリポジトリ。
function leakyRepo() {
  const dir = newRepo();
  commit(dir, { "config.yml": `github:\n  token: "${TOKEN}"\n`, ".env": "X=1\n" }, "設定の追加", ["Taro Yamada", PERSONAL]);
  commit(dir, { "config.yml": "github:\n  token: ${GITHUB_TOKEN}\n", ".env": null }, `設定の整理\n\n連絡先: ${PERSONAL}\n`);
  git(dir, ["tag", "-a", "v0.1.0", "-m", "社内コード名 kumquat の初版"]);
  return dir;
}

test("秘密情報の無いリポジトリは終了コード0", () => {
  const dir = newRepo();
  commit(dir, { "README.md": `# 例\n\n連絡は ${NOREPLY} へ。サーバーは 192.0.2.10、仕様は RFC 9309 の 2.3.1.4 節。\n` }, "最初のコミット");
  const r = scan("--repo", dir);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /見つかったもの: なし/);
});

test("消したトークンを履歴から見つけ、値を伏せて出す", () => {
  const r = scan("--repo", leakyRepo());
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /\[高\] GitHub のトークン: ghp_…（40文字）/);
  assert.match(r.stdout, /config\.yml:2（blob [0-9a-f]{7}、初出 [0-9a-f]{7}、履歴だけ、参照: main, v0\.1\.0）/);
  assert.ok(!r.stdout.includes(TOKEN), "トークンがそのまま出ている");
  assert.ok(!r.stdout.includes("パスワード・トークンらしい値の代入"), "同じトークンを代入の規則でも出している");
});

test("コミットメッセージと作成者の個人のメールアドレスを見つける", () => {
  const r = scan("--repo", leakyRepo());
  assert.match(r.stdout, /\[高\] メールアドレス: t\*\*\*@gmail\.com/);
  assert.match(r.stdout, /コミット [0-9a-f]{7} のメッセージ 3 行目/);
  assert.match(r.stdout, /\[高\] 作成者・コミッター・タグの作成者のメールアドレス: t\*\*\*@gmail\.com/);
  assert.ok(!r.stdout.includes(PERSONAL), "メールアドレスがそのまま出ている");
});

test("消した .env ファイルを、追加したコミットとともに示す", () => {
  const r = scan("--repo", leakyRepo());
  assert.match(r.stdout, /\[高\] \.env ファイル: \.env\n {4}コミット [0-9a-f]{7} で追加、履歴だけ/);
});

test("指定した語をタグのメッセージと作成者の名前から見つけ、一覧でも伏せる", () => {
  const dir = leakyRepo();
  const terms = join(ROOT, "terms.txt");
  writeFileSync(terms, "# 実名\nyamada\n");
  const r = scan("--repo", dir, "--term", "kumquat", "--terms-file", terms);
  assert.match(r.stdout, /\[高\] 指定した語 1: k…（7文字）\n {4}タグ v0\.1\.0 のメッセージ 1 行目/);
  assert.match(r.stdout, /\[高\] 指定した語 2: y…（6文字）（2 か所）\n {4}コミット [0-9a-f]{7} のメッセージ 3 行目（参照: main, v0\.1\.0）\n {4}Taro Y\*\*\*（作成者・コミッター/);
  assert.ok(!/yamada/i.test(r.stdout), "指定した語がそのまま出ている");
});

test("PR の参照からだけ辿れるコミットをそう示す", () => {
  const dir = newRepo();
  commit(dir, { "README.md": "# 例\n" }, "最初のコミット");
  git(dir, ["checkout", "-q", "-b", "feature"]);
  commit(dir, { "notes.txt": `password = "${PASSWORD}"\n` }, "メモ");
  git(dir, ["update-ref", "refs/pull/1/head", "HEAD"]);
  git(dir, ["checkout", "-q", "main"]);
  git(dir, ["branch", "-q", "-D", "feature"]);
  const r = scan("--repo", dir);
  assert.match(r.stdout, /参照: ブランチ 1、タグ 0、リモート追跡 0、PR 1、その他 0/);
  assert.match(r.stdout, /\[中\] パスワード・トークンらしい値の代入: password: Hun…（14文字）/);
  assert.match(r.stdout, /PR の参照からだけ辿れる: pull\/1\/head/);
});

test("ディレクトリを調べ、鍵のファイルと秘密鍵を見つける", () => {
  const dir = join(ROOT, "package");
  mkdirSync(join(dir, "lib"), { recursive: true });
  writeFileSync(join(dir, "lib", "deploy.pem"), `${KEY_HEADER}\nabc\n`);
  writeFileSync(join(dir, "lib", "main.rb"), `HOST = '${PRIVATE_IP}'\npath = '${HOME_PATH}'\n`);
  const r = scan("--dir", dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /\[高\] 鍵・証明書のファイル: lib\/deploy\.pem/);
  assert.ok(r.stdout.includes(`[高] 秘密鍵: ${KEY_HEADER}\n    lib/deploy.pem:1`), r.stdout);
  assert.match(r.stdout, /\[中\] ユーザー名入りのパス: \/Users\/h\*\*\*\n {4}lib\/main\.rb:2/);
  assert.match(r.stdout, /\[低\] IP アドレス: 10\.1\.2\.3/);
});

test("説明文の例やダミーの値は出さない", () => {
  const dir = join(ROOT, "docs");
  mkdirSync(dir);
  const example = ["scheme://ユーザー", "パスワード@ホスト"].join(":");
  writeFileSync(join(dir, "guide.md"), `形は ${example} になる。ダミーの番号は ${["090", "0000", "0000"].join("-")} とする。\n`);
  const r = scan("--dir", dir);
  assert.equal(r.status, 0, r.stdout);
});

test("--show を付けると値を伏せない", () => {
  const r = scan("--repo", leakyRepo(), "--show");
  assert.ok(r.stdout.includes(TOKEN));
  assert.ok(r.stdout.includes(PERSONAL));
});

test("--exclude で外したファイルの中身は調べない", () => {
  const r = scan("--repo", leakyRepo(), "--exclude", "^config\\.yml$");
  assert.ok(!r.stdout.includes("GitHub のトークン"), r.stdout);
  assert.match(r.stdout, /除外 2/); // config.yml の2つの版
});

test("使い方の誤りは終了コード2", () => {
  assert.equal(scan("--unknown").status, 2);
  assert.equal(scan("--repo", ROOT).status, 2); // git のリポジトリではない
});

test("Notion のトークンを見つけ、似た名前は出さない", () => {
  const dir = join(ROOT, "notion");
  mkdirSync(dir);
  const chars = "a1B2c3D4e5".repeat(5);
  writeFileSync(join(dir, "a.txt"), `${["ntn", chars.slice(0, 46)].join("_")}\n${["secret", chars.slice(0, 43)].join("_")}\n`);
  const r = scan("--dir", dir);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.match(/\[高\] Notion のトークン/g).length, 2, r.stdout);

  writeFileSync(join(dir, "a.txt"), `secret_key ntn_name ${["secret", chars.slice(0, 42)].join("_")} ${["secret", chars.slice(0, 44)].join("_")} ${["secret", chars.slice(0, 43), "x"].join("_")}\n`);
  assert.equal(scan("--dir", dir).status, 0);
});

test("--staged は、足した行の値だけを伏せて示す", () => {
  const dir = newRepo();
  const other = TOKEN.replace("a1B2", "z9Y8");
  const unstaged = TOKEN.replace("a1B2", "q7W6");
  commit(dir, { "config.yml": `old: ${TOKEN}\nx: 1\ny: 2\n` }, "最初のコミット");
  // 差分の形を変える設定があっても、結果は変わらない。
  git(dir, ["config", "diff.interHunkContext", "10"]);
  git(dir, ["config", "diff.noprefix", "true"]);
  writeFileSync(join(dir, "config.yml"), `new: 0\nold: ${TOKEN}\nx: 1\ny: 2\n`);
  git(dir, ["add", "-A"]);
  assert.equal(scan("--repo", dir, "--staged").status, 0);

  writeFileSync(join(dir, "config.yml"), `new: 0\nold: ${TOKEN}\nx: 1\ny: 2\nadded: ${other}\n`);
  git(dir, ["add", "-A"]);
  writeFileSync(join(dir, "config.yml"), `${unstaged}\n`);
  const r = scan("--repo", dir, "--staged");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /GitHub のトークン: ghp_…（40文字）\n {4}config\.yml:5\n/);
  assert.equal(r.stdout.match(/GitHub のトークン/g).length, 1);
  assert.ok(!r.stdout.includes(other));
});

test("--staged は、最初のコミットの前と、名前の変更、日本語のファイル名を扱う", () => {
  const dir = newRepo();
  const lines = Array.from({ length: 20 }, (_, i) => `行 ${i}`).join("\n");
  writeFileSync(join(dir, "日本語 名.txt"), `${lines}\n${TOKEN}\n`);
  writeFileSync(join(dir, ".env"), "X=1\n");
  git(dir, ["add", "-A"]);
  const first = scan("--repo", dir, "--staged");
  assert.equal(first.status, 1, first.stderr);
  assert.match(first.stdout, /日本語 名\.txt:21/);
  assert.match(first.stdout, /\.env ファイル: \.env/);

  git(dir, ["commit", "-q", "-m", "最初のコミット"]);
  git(dir, ["mv", "日本語 名.txt", "新しい 名.txt"]);
  git(dir, ["rm", "-q", ".env"]);
  assert.equal(scan("--repo", dir, "--staged").status, 0);
  writeFileSync(join(dir, "新しい 名.txt"), `${lines}\n${TOKEN}\n${PERSONAL}\n`);
  git(dir, ["add", "-A"]);
  const renamed = scan("--repo", dir, "--staged");
  assert.match(renamed.stdout, /新しい 名\.txt:22/);
  assert.ok(!renamed.stdout.includes("GitHub のトークン"));
});

test("--staged は、バイナリと除外したファイルの件数を示し、指定した語も探す", () => {
  const dir = newRepo();
  writeFileSync(join(dir, "a.bin"), Buffer.from([0, 1, 2]));
  writeFileSync(join(dir, "b.txt"), `${TOKEN}\n`);
  writeFileSync(join(dir, "c.txt"), "kumquat\n");
  git(dir, ["add", "-A"]);
  const r = scan("--repo", dir, "--staged", "--exclude", "^b\\.txt$", "--term", "kumquat");
  assert.match(r.stdout, /ファイル 3（中身を調べた 1、バイナリ 1、2000000 バイト超 0、除外 1）/);
  assert.match(r.stdout, /指定した語 1/);
  assert.ok(!r.stdout.includes("GitHub のトークン"));
});

test("--staged は、ステージしたファイルが無ければ終了コード0、--dir とは同時に使えない", () => {
  assert.equal(scan("--repo", newRepo(), "--staged").status, 0);
  assert.equal(scan("--staged", "--dir", ROOT).status, 2);
});

// ---------------------------------------------------------------------------
// 検査の材料の節（取得先、パッケージの定義、消されたファイル、中身を調べていないファイル）

// 節の見出しから、次の空行か見出しまでの行。
function section(stdout, title) {
  const lines = stdout.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`== ${title}`));
  assert.notEqual(at, -1, `節「${title}」が無い:\n${stdout}`);
  const end = lines.findIndex((l, i) => i > at && (l === "" || l.startsWith("== ")));
  return lines.slice(at, end === -1 ? undefined : end);
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

test("取得先の URL を出し、URL の中のユーザー名とトークンは出力のどこにも出さない", () => {
  const dir = newRepo();
  commit(dir, { "README.md": "# 例\n" }, "最初のコミット");
  git(dir, ["remote", "add", "origin", `https://hanako:${TOKEN}@git.example.com/o/r.git`]);
  git(dir, ["remote", "add", "mirror", `https://${PASSWORD}@git.example.com/o/r.git`]);
  git(dir, ["remote", "add", "ssh", "git@github.com:o/r.git"]);
  const r = scan("--repo", dir);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^取得先: origin https:\/\/\*\*\*@git\.example\.com\/o\/r\.git$/m);
  assert.match(r.stdout, /^取得先: mirror https:\/\/\*\*\*@git\.example\.com\/o\/r\.git$/m);
  assert.match(r.stdout, /^取得先: ssh git@github\.com:o\/r\.git$/m);
  for (const out of [r.stdout, r.stderr]) {
    assert.ok(!out.includes(TOKEN) && !out.includes(PASSWORD) && !out.includes("hanako"), out);
  }
  assert.match(scan("--repo", newRepoWithCommit()).stdout, /^取得先: なし$/m);
});

function newRepoWithCommit() {
  const dir = newRepo();
  commit(dir, { "README.md": "# 例\n" }, "最初のコミット");
  return dir;
}

test("HEAD のパッケージの定義の名前を出し、読めない名前はそう示す", () => {
  const dir = newRepo();
  commit(dir, {
    "package.json": JSON.stringify({ name: "@o/web", version: "1.0.0" }),
    "tools/package.json": JSON.stringify({ name: "tools", private: true }),
    "node_modules/dep/package.json": JSON.stringify({ name: "dep" }),
    "broken/package.json": "{ name: ",
    "foo.gemspec": 'Gem::Specification.new do |s|\n  s.name = "foo-gem"\nend\n',
    "dyn.gemspec": "Gem::Specification.new do |s|\n  s.name = NAME\nend\n",
    "py/pyproject.toml": '[build-system]\nrequires = ["hatchling"]\n\n[project]\nname = "foo-py"\n',
    "rs/Cargo.toml": '[package]\nname = "foo-rs"\nversion = "0.1.0"\npublish = false\n',
    "ws/Cargo.toml": '[workspace]\nmembers = ["a"]\n',
  }, "パッケージの定義");
  const lines = section(scan("--repo", dir).stdout, "パッケージの定義");
  assert.deepEqual(lines.slice(1), [
    "broken/package.json: 名前を読めない（動的な値か、書き方が違う。ファイルを開いて確かめる）",
    "dyn.gemspec: 名前を読めない（動的な値か、書き方が違う。ファイルを開いて確かめる）",
    "foo.gemspec: foo-gem",
    "package.json: @o/web（private ではない）",
    "py/pyproject.toml: foo-py",
    "rs/Cargo.toml: foo-rs（publish = false）",
    "tools/package.json: tools（private）",
    "ws/Cargo.toml: ワークスペースの定義（[package] が無い）",
  ]);
});

test("HEAD が無いとき、パッケージの定義の節にそう示し、検査は続ける", () => {
  const dir = newRepo();
  commit(dir, { "package.json": JSON.stringify({ name: "x" }) }, "最初のコミット");
  git(dir, ["checkout", "-q", "--orphan", "empty"]);
  const r = scan("--repo", dir);
  assert.equal(r.status, 0, r.stdout);
  assert.deepEqual(section(r.stdout, "パッケージの定義"), ["== パッケージの定義（HEAD）", "HEAD が無い"]);
});

test("消したファイルを、最後に消したコミットとともに出し、戻したファイルは出さない", () => {
  const dir = newRepo();
  commit(dir, { "a.txt": "a\n", "b.txt": "b\n", "keep.txt": "k\n" }, "追加");
  commit(dir, { "a.txt": null, "b.txt": null }, "削除");
  commit(dir, { "a.txt": "a2\n" }, "a.txt を戻す");
  const last = commit(dir, { "a.txt": null }, "a.txt をもう一度消す");
  const lines = section(scan("--repo", dir).stdout, "消されたファイル");
  const removedB = git(dir, ["rev-parse", "--short=7", "HEAD~2"]);
  assert.deepEqual(lines, ["== 消されたファイル（2）", `a.txt（コミット ${last.slice(0, 7)} で削除）`, `b.txt（コミット ${removedB} で削除）`]);

  commit(dir, { "b.txt": "b2\n" }, "b.txt を戻す");
  assert.deepEqual(section(scan("--repo", dir).stdout, "消されたファイル"), ["== 消されたファイル（1）", `a.txt（コミット ${last.slice(0, 7)} で削除）`]);
});

test("中身を調べていないファイルを、理由と種類とともに出し、画像を先頭に並べる", () => {
  const dir = newRepo();
  commit(dir, { "z.bin": Buffer.from([1, 0, 2]), "docs/shot.png": PNG, "big.txt": "x".repeat(200), "skip/a.bin": Buffer.from([0]) }, "追加");
  commit(dir, { "docs/shot.png": Buffer.concat([PNG, Buffer.from([1])]) }, "画像の差し替え");
  const r = scan("--repo", dir, "--max-bytes", "100", "--exclude", "^skip/");
  assert.equal(r.status, 0, r.stdout);
  assert.deepEqual(section(r.stdout, "中身を調べていないファイル"), [
    "== 中身を調べていないファイル（3）",
    "docs/shot.png（バイナリ、画像、版 2）",
    "big.txt（100 バイト超）",
    "z.bin（バイナリ）",
    "除外したファイル: 1（--exclude に一致。一覧には出さない）",
  ]);
});

test("--dir と --staged も、中身を調べていないファイルを出す", () => {
  const dir = join(ROOT, "unscanned-dir");
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "spec.pdf"), Buffer.from("%PDF-1.4\n\0"));
  writeFileSync(join(dir, "a.txt"), "a\n");
  assert.deepEqual(section(scan("--dir", dir).stdout, "中身を調べていないファイル"), ["== 中身を調べていないファイル（1）", "docs/spec.pdf（バイナリ、PDF）"]);

  const repo = newRepo();
  writeFileSync(join(repo, "photo.jpg"), PNG);
  git(repo, ["add", "-A"]);
  assert.deepEqual(section(scan("--repo", repo, "--staged").stdout, "中身を調べていないファイル"), ["== 中身を調べていないファイル（1）", "photo.jpg（バイナリ、画像）"]);
  assert.match(scan("--dir", join(ROOT, "unscanned-dir", "docs"), "--exclude", "pdf").stdout, /^== 中身を調べていないファイル（0）\n除外したファイル: 1/m);
});

test("100件を超える一覧は「ほか N 件」になり、材料の節は終了コードに数えない", () => {
  const dir = join(ROOT, "many-binaries");
  mkdirSync(dir);
  for (let i = 0; i < 103; i++) writeFileSync(join(dir, `f${String(i).padStart(3, "0")}.bin`), Buffer.from([0, i]));
  const r = scan("--dir", dir);
  assert.equal(r.status, 0, r.stdout);
  const lines = section(r.stdout, "中身を調べていないファイル");
  assert.equal(lines[0], "== 中身を調べていないファイル（103）");
  assert.equal(lines.length, 1 + 100 + 1);
  assert.match(lines.at(-1), /^ほか 3 件/);
  assert.match(r.stdout, /見つかったもの: なし/);
});

test("パスワードに @ がそのまま入った取得先の URL も、ホストの前の最後の @ までを伏せる", () => {
  const dir = newRepoWithCommit();
  const secret = ["Hunter", "2"].join("@");
  git(dir, ["remote", "add", "origin", `https://hanako:${secret}@git.example.com/o/r@v1.git`]);
  const r = scan("--repo", dir);
  assert.match(r.stdout, /^取得先: origin https:\/\/\*\*\*@git\.example\.com\/o\/r@v1\.git$/m);
  for (const out of [r.stdout, r.stderr]) assert.ok(!out.includes("Hunter") && !out.includes("2@git") && !out.includes("hanako"), out);
});
