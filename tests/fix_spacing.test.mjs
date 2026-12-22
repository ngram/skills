// japanese-tech-writing/scripts/fix_spacing.mjs の動作確認。node --test tests/*.test.mjs で実行する。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "japanese-tech-writing", "scripts", "fix_spacing.mjs");
const DIR = mkdtempSync(join(tmpdir(), "fix-spacing-"));
const BOM = String.fromCharCode(0xfeff);

function run(text, ...args) {
  const file = join(DIR, `${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(file, text);
  const r = spawnSync(process.execPath, [SCRIPT, ...args, file], { encoding: "utf8" });
  return { ...r, after: readFileSync(file, "utf8") };
}

const fix = (text) => run(text, "--fix");

test("全角文字と英数字の間の空白を除き、英単語どうしの空白は残す", () => {
  const r = fix("これは Claude Code の設定を 3 つ変える話で、2026 年に書いた。\n");
  assert.equal(r.after, "これはClaude Codeの設定を3つ変える話で、2026年に書いた。\n");
  assert.equal(r.status, 0, r.stdout);
});

test("全角文字とインラインコードの間の空白を除き、コードの中は変えない", () => {
  const r = fix("`git log` で確かめ、その後 `git show` を実行する。`a あ` の中身。\n");
  assert.equal(r.after, "`git log`で確かめ、その後`git show`を実行する。`a あ`の中身。\n");
});

test("行頭の箇条書き、番号、見出し、引用、タスクリストの記号の後ろの空白は残す", () => {
  const r = fix("# Claude Code の設定\n- 箇条書きの API\n1. 番号の API\n> 引用の API\n- [ ] タスクの item\n");
  assert.equal(r.after, "# Claude Codeの設定\n- 箇条書きのAPI\n1. 番号のAPI\n> 引用のAPI\n- [ ] タスクのitem\n");
});

test("見出しと箇条書きの後ろの節の番号と、行頭の1.2.の後ろの空白は、指摘せず、--fix でも変えない", () => {
  const text = "### 1. 状態\n### 2) 状態\n> ### 3. 状態\n- 1. 状態\n1.2. 状態\n### 1.2 状態\n";
  assert.equal(run(text).status, 0);
  assert.equal(fix(text).after, text);
});

test("区切りの記号の無い見出しの番号と、番号の後ろの文の中の空白は、今までどおり検査する", () => {
  const r = run("### 1 状態\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /:1: 「### 1 状態」/u);
  assert.equal(fix("### 1. Claude Code の設定\n").after, "### 1. Claude Codeの設定\n");
});

test("自動生成のブロックの中は、検査せず、--fix でも変えない。ブロックの外は今までどおり直す", () => {
  const text = "前の API\n<!-- skills:readme:begin（生成する）-->\n中の API と（https://example.com）\n<!-- skills:readme:end -->\n後の API\n";
  const r = fix(text);
  assert.equal(r.after, "前のAPI\n<!-- skills:readme:begin（生成する）-->\n中の API と（https://example.com）\n<!-- skills:readme:end -->\n後のAPI\n");
  assert.equal(r.status, 0, r.stdout);
});

test("自動生成のブロックの終わりが無ければ、飛ばさずに検査して注意を出す。注意は終了コードに含めない", () => {
  const r = run("<!-- x:begin -->\n中の API\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /:1: 注意: 自動生成のブロックの終わりが無い/u);
  assert.match(r.stdout, /:2: 「中の API」/u);
  const ok = run("<!-- x:begin -->\n中の文\n");
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /注意: 自動生成のブロックの終わりが無い/u);
});

test("コードブロックの中の自動生成のマーカーは、マーカーとして扱わない", () => {
  const r = fix("```\n<!-- x:begin -->\n```\n外の API\n<!-- x:end -->\n");
  assert.equal(r.after, "```\n<!-- x:begin -->\n```\n外のAPI\n<!-- x:end -->\n");
});

test("URLの直後に全角の文字が続く箇所は、直さずに指摘して終了コード1", () => {
  const text = "見る（https://example.com/a）。\nhttps://example.com/bを開く。\n";
  const r = fix(text);
  assert.equal(r.after, text);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /:1: 「https:\/\/example\.com\/a）。」 URLの直後に全角の文字がある/u);
  assert.match(r.stdout, /:2: 「https:\/\/example\.com\/bを開く。」/u);
});

test("終わりの決まったURLと、インラインコードとHTMLのコメントの中のURLは、指摘しない", () => {
  const r = run("<https://example.com>を見る。[文字](https://example.com)を見る。[https://example.com](https://example.com)を見る。\n`https://example.com`を見る。<!-- https://example.com を -->\nhttps://example.com を見る。\n");
  assert.equal(r.status, 0, r.stdout);
});

test("frontmatterとコードブロックは変えない", () => {
  const text = "---\ntitle: 日本語 と English\nkey: 値\n---\n\n```bash\necho 日本 語 English\n```\n\n~~~\nmix 日本 abc\n~~~\n";
  const r = fix(text);
  assert.equal(r.after, text);
  assert.equal(r.status, 0, r.stdout);
});

test("URLの前後、表の区切り、強調の記号の隣の空白は変えない", () => {
  const text = "詳細は https://example.com/path を参照する。\n| 説明 | 値 |\n| --- | --- |\nの **強調** を\n";
  const r = fix(text);
  assert.equal(r.after, text);
  assert.equal(r.status, 0, r.stdout);
});

test("1行のHTMLのコメントの中と区切りの隣の空白は、検査せず、--fix でも変えない", () => {
  // sync-skills.mjs が生成するブロックのマーカーのような、機械が読むコメント。
  const text = "<!-- ここから下は ngram/skills で足した節 -->\n<!-- skills:readme:begin（scripts/sync-skills.mjs が生成する） -->\n";
  const r = fix(text);
  assert.equal(r.after, text);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(run(text).status, 0, "--fix を付けない検査で、コメントの中を指摘している");
});

test("複数行にまたがるHTMLのコメントの中は、検査せず、--fix でも変えない", () => {
  const text = "<!--\n注記の 1 行目と API\n```\n日本 abc\n-->\nコメントの後の API の行\n";
  const r = fix(text);
  // コメントの中（中のコードブロックの区切りのような行を含む）は変えず、コメントの後の行は直す。
  assert.equal(r.after, "<!--\n注記の 1 行目と API\n```\n日本 abc\n-->\nコメントの後のAPIの行\n");
  assert.equal(r.status, 0, r.stdout);
});

test("HTMLのコメントの外の空白は、同じ行でも今までどおり除く", () => {
  const r = fix("前の API の説明 <!-- 注記の abc --> 後の API の説明\n");
  // コメントの区切りの隣の空白は、コメントの外でも変えない。
  assert.equal(r.after, "前のAPIの説明 <!-- 注記の abc --> 後のAPIの説明\n");
  assert.equal(r.status, 0, r.stdout);
});

test("インラインコードの中の <!-- は、コメントの始まりとして扱わない", () => {
  const r = fix("記号の `<!--` は HTML のコメントの始まりで、次の API の行も直す。\n次の API の行\n");
  assert.equal(r.after, "記号の`<!--`はHTMLのコメントの始まりで、次のAPIの行も直す。\n次のAPIの行\n");
  assert.equal(r.status, 0, r.stdout);
});

test("記号で始まる（終わる）語の前後の空白は直さずに場所を示し、終了コード1", () => {
  const r = fix("テンプレート .gitmessage の置き場所と ./internal/... の中身。\n");
  assert.equal(r.after, "テンプレート .gitmessageの置き場所と ./internal/... の中身。\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /記号で始まる（または終わる）語の間に空白がある/);
  assert.equal((r.stdout.match(/:1: /g) ?? []).length, 3);
});

test("--fix を付けなければファイルを変えず、直せる箇所も示して終了コード1", () => {
  const text = "Claude Code の設定\n";
  const r = run(text);
  assert.equal(r.after, text);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--fix で除ける/);
});

test("CRLFの改行と先頭のBOMは、そのまま書き戻す", () => {
  const r = fix(`${BOM}これは API の説明。\r\n- 項目の CLI\r\n`);
  assert.equal(r.after, `${BOM}これはAPIの説明。\r\n- 項目のCLI\r\n`);
});

test("絵文字と英数字の間の空白は変えない", () => {
  const text = "🤖 Generated with Claude Code\n- ✅ Done の確認\n";
  const r = fix(text);
  assert.equal(r.after, "🤖 Generated with Claude Code\n- ✅ Doneの確認\n");
  assert.equal(r.status, 0, r.stdout);
});

test("空白の無い文章は終了コード0", () => {
  const r = run("Claude Codeの設定を`git log`で確かめる。\n");
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /空白はありません/);
});
