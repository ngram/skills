// git-commit/scripts/pr_draft.mjs の動作確認。node --test tests/*.test.mjs で実行する。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "git-commit", "scripts", "pr_draft.mjs");
const ROOT = mkdtempSync(join(tmpdir(), "pr-draft-"));
const GITCONFIG = join(ROOT, "gitconfig");
writeFileSync(GITCONFIG, "[user]\n\tname = Dev\n\temail = dev@example.com\n");
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: "1" };
const BODY = "feat: 案内の追加\n\n## 対応\n\n- 案内の追加";
const CO_AUTHOR = "Co-Authored-By: Someone <noreply@example.com>";

let count = 0;

function git(cwd, args, input) {
  const r = spawnSync("git", args, { cwd, env: ENV, encoding: "utf8", input });
  assert.equal(r.status, 0, r.stderr);
}

const commit = (dir, message) => git(dir, ["commit", "-q", "--allow-empty", "--cleanup=verbatim", "-F", "-"], message);

// main から分かれた topic に、messages のコミットを積んだリポジトリ。
function repo(messages, files = {}) {
  const dir = join(ROOT, `repo-${++count}`);
  mkdirSync(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, ["add", "-A"]);
  commit(dir, "chore: 最初のコミット\n");
  git(dir, ["checkout", "-q", "-b", "topic"]);
  for (const m of messages) commit(dir, m);
  return dir;
}

const run = (cwd, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env: ENV, encoding: "utf8" });

function make(dir, base = "main") {
  const out = join(ROOT, `pr-${++count}.md`);
  const r = run(dir, "make", "--base", base, "--out", out);
  return { ...r, out, draft: existsSync(out) ? readFileSync(out, "utf8") : null };
}

test("コミットが1つなら、Co-Authored-By だけを除いた案を作る", () => {
  const r = make(repo([`${BODY}\n\nCloses #12\nSigned-off-by: Dev <dev@example.com>\n${CO_AUTHOR}\nco-authored-by: Other <o@example.com>\n`]));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.draft, `${BODY}\n\nCloses #12\nSigned-off-by: Dev <dev@example.com>\n`);
  assert.match(r.stdout, /1件/);
});

test("箇条書きの直後や、間に空行を挟んだ Co-Authored-By も除く", () => {
  assert.equal(make(repo([`${BODY}\n${CO_AUTHOR}\n`])).draft, `${BODY}\n`);
  assert.equal(make(repo([`${BODY}\n\nCloses #1\n\n${CO_AUTHOR}\n\nSigned-off-by: Dev <dev@example.com>\n`])).draft, `${BODY}\n\nCloses #1\n\nSigned-off-by: Dev <dev@example.com>\n`);
});

test("本文のコードブロックの中の例は残す", () => {
  const message = `${BODY}\n\n\`\`\`\n${CO_AUTHOR}\n\`\`\`\n`;
  assert.equal(make(repo([message])).draft, message);
});

test("本文の無いコミットは、タイトルだけの案にしてそう示す", () => {
  const r = make(repo([`docs: 案内の追記\n\n${CO_AUTHOR}\n`]));
  assert.equal(r.status, 0);
  assert.equal(r.draft, "docs: 案内の追記\n");
  assert.match(r.stdout, /本文が無い/);
});

test("コミットが複数あれば、一覧を示して終了コード3", () => {
  const r = make(repo(["feat: 1つ目の追加\n", "fix: 2つ目の修正\n"]));
  assert.equal(r.status, 3);
  assert.equal(r.draft, null);
  assert.match(r.stdout, /1つ目の追加/);
  assert.match(r.stdout, /コミットが複数ある/);
});

test("テンプレートがあれば、場所を示して終了コード3", () => {
  for (const path of ["pull_request_template.md", "docs/PULL_REQUEST_TEMPLATE.md", ".github/Pull_Request_Template.md", ".github/PULL_REQUEST_TEMPLATE/bug.md"]) {
    const r = make(repo([BODY], { [path]: "## 概要\n" }));
    assert.equal(r.status, 3, path);
    assert.equal(r.draft, null);
    assert.ok(r.stdout.includes(`テンプレート: ${path}`), r.stdout);
  }
});

test("コミットが無い、ベースが無い、引数の誤りは終了コード2", () => {
  const dir = repo([]);
  assert.equal(make(dir).status, 2);
  assert.equal(make(dir, "no-such-branch").status, 2);
  assert.equal(make(dir, "--all").status, 2);
  assert.equal(run(dir, "make", "--base", "main").status, 2);
  assert.equal(run(dir, "unknown").status, 2);
  assert.equal(run(dir).status, 2);
});

test("既にある案は上書きしない", () => {
  const dir = repo([BODY]);
  const out = join(ROOT, "edited.md");
  writeFileSync(out, "直した案\n");
  const r = run(dir, "make", "--base", "main", "--out", out);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /上書きしない/);
  assert.equal(readFileSync(out, "utf8"), "直した案\n");
});

test("split はタイトルを示し、本文をLFで書く", () => {
  const file = join(ROOT, "split.md");
  writeFileSync(file, "\uFEFFfeat: 案内の追加\r\n\r\n## 対応\r\n- 案内の追加\r\n");
  for (let i = 0; i < 2; i++) { // 本文のファイルは作り直せるので、2回目は上書きする
    const r = run(ROOT, "split", file);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^タイトル: feat: 案内の追加\n本文: .*split\.body\.md\n$/);
  }
  assert.equal(readFileSync(join(ROOT, "split.body.md"), "utf8"), "## 対応\n- 案内の追加\n");
});

test("形の合わない案の split は終了コード2", () => {
  for (const text of ["", "\n\n本文\n", "feat: 案内の追加\n## 対応\n"]) {
    const file = join(ROOT, `bad-${++count}.md`);
    writeFileSync(file, text);
    assert.equal(run(ROOT, "split", file).status, 2, JSON.stringify(text));
    assert.ok(!existsSync(file.replace(/\.md$/, ".body.md")));
  }
  assert.equal(run(ROOT, "split", join(ROOT, "none.md")).status, 2);
});
