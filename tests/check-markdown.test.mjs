// plan-create/scripts/check_markdown.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// tests/fixtures/markdown/input/ を --fix で直した結果が fixed/ と一致するかを確かめる。fixed/ は CI で markdownlint-cli2 にもかける。
// このリポジトリの直下にも markdownlint の設定があるので、ファイルはリポジトリの外の一時ディレクトリに置いて実行する。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "plan-create", "scripts", "check_markdown.mjs");
const FIXTURES = join(ROOT, "tests", "fixtures", "markdown");

const run = (args, cwd) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8" });
const tempDir = () => mkdtempSync(join(tmpdir(), "check-markdown-"));

function write(text, name = "doc.md") {
  const dir = tempDir();
  const file = join(dir, name);
  writeFileSync(file, text);
  return file;
}

function fix(text) {
  const file = write(text);
  const r = run(["--fix", file]);
  return { ...r, text: readFileSync(file, "utf8") };
}

test("input の見本を --fix で直すと fixed の見本と一致し、もう一度直しても変わらない", () => {
  const names = readdirSync(join(FIXTURES, "input")).filter((f) => f.endsWith(".md"));
  assert.ok(names.length >= 5);
  for (const name of names) {
    const dir = tempDir();
    const file = join(dir, name);
    copyFileSync(join(FIXTURES, "input", name), file);
    const first = run(["--fix", file]);
    assert.equal(first.status, 0, `${name}: ${first.stdout}${first.stderr}`);
    const want = readFileSync(join(FIXTURES, "fixed", name), "utf8");
    assert.equal(readFileSync(file, "utf8"), want, name);
    const second = run(["--fix", file]);
    assert.equal(second.status, 0, name);
    assert.doesNotMatch(second.stdout, /直した/u, name);
    assert.equal(readFileSync(file, "utf8"), want, name);
  }
});

test("fixed の見本には、--fix を付けなくても指摘が無い", () => {
  const dir = tempDir();
  const files = readdirSync(join(FIXTURES, "fixed")).map((name) => {
    copyFileSync(join(FIXTURES, "fixed", name), join(dir, name));
    return join(dir, name);
  });
  const r = run(files);
  assert.equal(r.status, 0, r.stdout);
});

test("規則ごとに、空行と末尾の改行を直す", () => {
  assert.equal(fix("# 題\n本文\n").text, "# 題\n\n本文\n", "MD022：見出しの後ろ");
  assert.equal(fix("本文\n## 節\n").text, "本文\n\n## 節\n", "MD022：見出しの前");
  assert.equal(fix("段落\n\n\n\n段落\n").text, "段落\n\n段落\n", "MD012");
  assert.equal(fix("文\n```text\nx\n```\n文\n").text, "文\n\n```text\nx\n```\n\n文\n", "MD031");
  assert.equal(fix("文\n- a\n- b\n\n文\n").text, "文\n\n- a\n- b\n\n文\n", "MD032：箇条書きの前");
  assert.equal(fix("- a\n```text\nx\n```\n").text, "- a\n\n```text\nx\n```\n", "MD031・MD032：箇条書きの直後のコードブロック");
  assert.equal(fix("文\n| a | b |\n| --- | --- |\n| 1 | 2 |\n## 節\n").text, "文\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n## 節\n", "MD058・MD022");
  assert.equal(fix("文").text, "文\n", "MD047：改行が無い");
  assert.equal(fix("文\n\n\n").text, "文\n", "MD047：空行が残っている");
  assert.equal(fix("設定\n---\n本文\n").text, "設定\n---\n\n本文\n", "setext の見出し");
});

test("MD060：見出しの行に空白があれば、区切りの行を | --- | の形にそろえ、揃えの : を残す", () => {
  const r = fix("| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |\n");
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.text, "| a | b | c |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |\n");
  assert.match(r.stdout, /直した：MD060 1件/u);
});

test("MD060：空白の無い表は、そろっていれば指摘せず、そろっていなければ直さずに示す", () => {
  const tight = "|a|b|\n|---|---|\n|1|2|\n";
  assert.equal(fix(tight).text, tight);
  const mixed = "|a|b|\n| --- | --- |\n|1|2|\n";
  const r = fix(mixed);
  assert.equal(r.status, 1);
  assert.equal(r.text, mixed);
  assert.match(r.stdout, /MD060 表の行の、\| の前後の空白がそろっていない/u);
});

test("コードブロック、frontmatter、HTML のコメント、インラインコード、番号付きの箇条書きの番号は変えない", () => {
  const front = "---\nname: x\n\n\ndescription: y\n---\n# 題\n";
  assert.equal(fix(front).text, front);
  const fenced = "# 題\n\n```text\n## 見出しではない\n\n\n|a|\n|---|\n```\n";
  assert.equal(fix(fenced).text, fenced);
  const comment = "# 題\n\n<!--\n## 見出しではない\n- 箇条書きではない\n-->\n";
  assert.equal(fix(comment).text, comment);
  const numbers = "# 題\n\n1. a\n3. `feat: ` と `x  y`\n7. c\n";
  assert.equal(fix(numbers).text, numbers);
});

test("箇条書きの直後の、空行の無い段落の行は、項目の続きなので空行を入れない", () => {
  const lazy = "- 項目\n続きの行\n";
  assert.equal(fix(lazy).text, lazy);
  const notList = "段落の行\n2. で始まる行は段落の続き\n";
  assert.equal(fix(notList).text, notList);
});

test("--fix を付けなければ、ファイルを書き換えずに、直せる指摘も示して終了コード1", () => {
  const text = "# 題\n本文";
  const file = write(text);
  const r = run([file]);
  assert.equal(r.status, 1);
  assert.equal(readFileSync(file, "utf8"), text);
  assert.match(r.stdout, /1: MD022/u);
  assert.match(r.stdout, /2: MD047/u);
});

test("MD040 と MD034 は、直さずに示して終了コード1", () => {
  const text = "# 題\n\n```\nx\n```\n\n詳しくはhttps://example.com/docs を読む。\n\n[リンク](https://example.com/a)と<https://example.com/b>と`https://example.com/c`は指摘しない。\n";
  const r = fix(text);
  assert.equal(r.status, 1);
  assert.equal(r.text, text);
  assert.match(r.stdout, /3: MD040/u);
  assert.match(r.stdout, /7: MD034 .*https:\/\/example\.com\/docs/u);
  assert.doesNotMatch(r.stdout, /example\.com\/[abc]/u);
});

test("改行が CRLF のファイルは、CRLF のまま書き戻す。BOM も残す", () => {
  const r = fix("\uFEFF# 題\r\n本文\r\n- a\r\n");
  assert.equal(r.text, "\uFEFF# 題\r\n\r\n本文\r\n\r\n- a\r\n");
});

test("空のファイルは、そのまま残す", () => {
  const r = fix("");
  assert.equal(r.status, 0);
  assert.equal(r.text, "");
});

test("使い方の誤りと、読めないファイルは終了コード2", () => {
  assert.equal(run([]).status, 2);
  assert.equal(run(["--unknown", "a.md"]).status, 2);
  assert.equal(run([join(tempDir(), "none.md")]).status, 2);
  assert.equal(run(["--help"]).status, 0);
});

// ---- リポジトリの markdownlint-cli2 ----

// 受け取った引数と作業ディレクトリを書き出し、FAKE_STATUS の終了コードで終わる偽の markdownlint-cli2。
const FAKE_CLI = `import { writeFileSync } from "node:fs";
writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
if (process.argv.includes("--fix")) writeFileSync(process.env.FAKE_TARGET, "# 題\\n\\n直した\\n");
console.log("偽の markdownlint-cli2");
process.exitCode = Number(process.env.FAKE_STATUS ?? 0);
`;

function gitRepo({ config, cli }) {
  const dir = tempDir();
  assert.equal(spawnSync("git", ["init", "-q", dir]).status, 0);
  if (config) writeFileSync(join(dir, config[0]), config[1]);
  if (cli) {
    const pkg = join(dir, "node_modules", "markdownlint-cli2");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "markdownlint-cli2", bin: { "markdownlint-cli2": "bin.mjs" } }));
    writeFileSync(join(pkg, "bin.mjs"), FAKE_CLI);
  }
  mkdirSync(join(dir, "plan"));
  const file = join(dir, "plan", "doc.md");
  writeFileSync(file, "# 題\n直す前\n");
  return { dir, file, log: join(dir, "log.json") };
}

const runIn = (repo, args, status = 0) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, FAKE_LOG: repo.log, FAKE_TARGET: repo.file, FAKE_STATUS: String(status) },
  });

test("直下に設定と markdownlint-cli2 があれば、それを起動し、--fix で変わった行を示す", () => {
  const repo = gitRepo({ config: [".markdownlint.json", "{}"], cli: true });
  const r = runIn(repo, ["--fix", repo.file]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /リポジトリの markdownlint-cli2（設定：\.markdownlint\.json）/u);
  assert.match(r.stdout, /偽の markdownlint-cli2/u);
  assert.match(r.stdout, /- 2: 直す前/u);
  assert.match(r.stdout, /\+ 2: /u);
  assert.match(r.stdout, /\+ 3: 直した/u);
  const { args } = JSON.parse(readFileSync(repo.log, "utf8"));
  assert.deepEqual(args, ["--no-globs", "--fix", ":plan/doc.md"]);
});

// Windows の8.3形式の短い名前。作られない環境（ボリュームで無効にしているなど）では null。
function shortPath(path) {
  if (process.platform !== "win32") return null;
  const r = spawnSync("cmd.exe", ["/d", "/c", `for %I in ("${path}") do @echo %~sI`], { encoding: "utf8", windowsVerbatimArguments: true });
  const short = r.status === 0 ? r.stdout.trim() : "";
  return short && short.toLowerCase() !== path.toLowerCase() ? short : null;
}

test("シンボリックリンク（Windows ではジャンクション）を経由したパスでも、リポジトリの直下からの相対パスを渡す", () => {
  const repo = gitRepo({ config: [".markdownlint.json", "{}"], cli: true });
  const link = join(tempDir(), "link");
  symlinkSync(repo.dir, link, process.platform === "win32" ? "junction" : "dir");
  const r = runIn(repo, [join(link, "plan", "doc.md")]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`== ${join(link, "plan", "doc.md")}（`), "示す名前は渡されたまま");
  assert.deepEqual(JSON.parse(readFileSync(repo.log, "utf8")).args, ["--no-globs", ":plan/doc.md"]);
});

test("Windows の短い名前のパスでも、リポジトリの直下からの相対パスを渡す", (t) => {
  const repo = gitRepo({ config: [".markdownlint.json", "{}"], cli: true });
  // 一時ディレクトリの名前（check-markdown-…）は8文字より長いので、短い名前が作られる環境では、短い名前のパスになる。
  const short = shortPath(repo.file);
  if (!short) return t.skip("短い名前を作れない環境");
  const r = runIn(repo, [short]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`== ${short}（`), "示す名前は渡されたまま");
  assert.deepEqual(JSON.parse(readFileSync(repo.log, "utf8")).args, ["--no-globs", ":plan/doc.md"]);
});

test("package.json の markdownlint-cli2 のキーは、--config と --configPointer で渡す", () => {
  const repo = gitRepo({ config: ["package.json", JSON.stringify({ "markdownlint-cli2": { config: {} } })], cli: true });
  const r = runIn(repo, [repo.file]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const { args } = JSON.parse(readFileSync(repo.log, "utf8"));
  assert.deepEqual(args, ["--config", "package.json", "--configPointer", "/markdownlint-cli2", "--no-globs", ":plan/doc.md"]);
});

test("markdownlint-cli2 の終了コード1は指摘あり、2は失敗として扱う", () => {
  const repo = gitRepo({ config: [".markdownlint.jsonc", "{}"], cli: true });
  assert.equal(runIn(repo, [repo.file], 1).status, 1);
  const r = runIn(repo, [repo.file], 2);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /終了コード 2 で終わった/u);
});

test("設定があるのに本体が無ければ、同梱の規則で検査し、その旨を示す", () => {
  const repo = gitRepo({ config: [".markdownlint.json", "{}"], cli: false });
  const r = runIn(repo, ["--fix", repo.file]);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /（同梱の規則）/u);
  assert.match(r.stdout, /リポジトリの規則では検査していない/u);
  assert.equal(readFileSync(repo.file, "utf8"), "# 題\n\n直す前\n");
});

test("設定が無ければ、本体があっても同梱の規則で検査する", () => {
  const repo = gitRepo({ config: null, cli: true });
  const r = runIn(repo, [repo.file]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /（同梱の規則）/u);
  assert.doesNotMatch(r.stdout, /リポジトリの規則では/u);
});

// ---- Skill の雛形 ----

// fence で始まる行から、同じ fence の行までの中身を取り出す。
function blocks(file, fence) {
  const lines = readFileSync(join(ROOT, file), "utf8").split(/\r?\n/u);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== `${fence}markdown`) continue;
    const end = lines.indexOf(fence, i + 1);
    out.push(lines.slice(i + 1, end).join("\n") + "\n");
    i = end;
  }
  return out;
}

test("plan-create の Plan の雛形、plan-review の仕分けの雛形、readme-writing の README の雛形には指摘が無い", () => {
  const plan = blocks("plan-create/SKILL.md", "````").filter((b) => b.startsWith("# <機能名> 実装計画"));
  const triage = blocks("plan-review/SKILL.md", "```").filter((b) => b.startsWith("# r01 指摘の仕分け"));
  const readme = blocks("readme-writing/references/templates.md", "````");
  assert.equal(plan.length, 1);
  assert.equal(triage.length, 1);
  // 置き換える箇所を <N> のように英字で書くと、markdownlint の MD033 が HTML のタグとして指摘する。同梱の規則は MD033 を見ないので、ここで確かめる。
  for (const text of [...plan, ...triage]) assert.doesNotMatch(text, /<[A-Za-z][^>]*>/u, "置き換える箇所は、<足した数> のように日本語で書く");
  assert.equal(readme.length, 5);
  for (const [i, text] of [...plan, ...triage, ...readme].entries()) {
    const file = write(text, `template-${i}.md`);
    const r = run([file]);
    assert.equal(r.status, 0, `${text.split("\n")[0]}\n${r.stdout}`);
  }
});
