// git-commit/scripts/check_message.mjs の動作確認。node --test tests/*.test.mjs で実行する。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "git-commit", "scripts", "check_message.mjs");
const DIR = mkdtempSync(join(tmpdir(), "check-message-"));

function run(message, ...args) {
  const file = join(DIR, `${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(file, message);
  return spawnSync(process.execPath, [SCRIPT, file, ...args], { encoding: "utf8" });
}

test("書式に合うメッセージは終了コード0", () => {
  const r = run("fix: 月次DBの無い月の案内\n\n## 対応\n- `GET /v1/views`の呼び出しの追加\n");
  assert.equal(r.status, 0, r.stdout);
});

test("BOMとCRLFを含むファイルも読める", () => {
  const r = run("\uFEFFfix: 案内の追加\r\n\r\n- 項目\r\n");
  assert.equal(r.status, 0, r.stdout);
});

test("1行目が表示幅72桁を超えると終了コード1", () => {
  const r = run(`fix: ${"あ".repeat(40)}\n`);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /1行目の表示幅が上限 72 桁を超えている/);
});

test("2つ目の引数で1行目の上限を変えられる", () => {
  const r = run(`fix: ${"あ".repeat(36)}\n`, "80");
  assert.equal(r.status, 0, r.stdout);
});

test("箇条書きの折り返しを検出する", () => {
  const r = run("fix: 案内の追加\n\n- 長い項目\n  の続き\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /箇条書きを折り返している/);
});

test("バッククォートの外でくっついたHTTPのメソッドとパスを検出する", () => {
  const r = run("fix: 案内の追加\n\n- GET/v1/viewsの呼び出し\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /HTTP のメソッドとパスがくっついている/);
});

test("全角文字と記号で始まる語の間の空白を検出する", () => {
  const r = run("fix: 案内の追加\n\n- テンプレート .gitmessage の追加\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /全角文字と記号の間に空白/);
});

test("体言止めを求めるのは1行目だけで、箇条書きの常体の用言止めは通す", () => {
  const ng = run("fix: 案内を追加する\n\n## 問題\n- 予算と比べる手段が無い\n");
  assert.equal(ng.status, 1);
  assert.equal(ng.stdout.match(/体言止めになっていない/g).length, 1);
  assert.match(ng.stdout, /1行目が体言止めになっていない（「…加する」で終わる）/);
  const ok = run([
    "fix: 案内の追加",
    "",
    "## 問題",
    "- A: 予算と比べる手段が無い",
    "- B: クラウドセッションで使えない",
    "- C: 実装計画が、リポジトリのファイルとしてコミットされている",
    "",
    "## 対応",
    "### A・B・C: 決め方の変更",
    "- レビューする側の決定",
    "- 初期状態への切り替え",
    "",
  ].join("\n"));
  assert.equal(ok.status, 0, ok.stdout);
});

test("「問題」の節の一段下げた項目は「〜が原因」で終え、ほかの節の入れ子は見ない", () => {
  const ok = run([
    "fix: 案内の追加",
    "",
    "## 問題",
    "- 項目に「状態」が付いて読みにくい",
    "  - テンプレートの例が「状態」を足す書き方を勧めているのが原因",
    "  - 検査が用言止めを指摘するのが原因（2つのスクリプト）",
    "",
    "## 対応",
    "- 規則の変更",
    "  - SKILL.mdとテンプレートの例の書き直し",
    "",
  ].join("\n"));
  assert.equal(ok.status, 0, ok.stdout);
  const ng = run("fix: 案内の追加\n\n## 問題\n- 項目が読みにくい\n  - テンプレートの例が「状態」を足す書き方を勧めている\n");
  assert.equal(ng.status, 1);
  assert.match(ng.stdout, /一段下げた項目は原因を書き、「〜が原因」で終える/);
});

test("問題が2つ以上あるときは、ラベルを付けた問題と、ラベルごとの対応の小見出しを通す", () => {
  const r = run([
    "feat: レビューする側の切り替え",
    "",
    "## 問題",
    "",
    "- A: `codex`の無いクラウドセッションで、`plan-review`のレビューができない",
    "  - レビューの呼び出しが`codex exec`だけで、レビューする側を選べないのが原因",
    "- B: クラウドセッションで、`plan-review`を呼び出せない",
    "  - `plan-review`がclaude.aiのサポート外なのが原因",
    "",
    "## 対応",
    "",
    "### A: レビューする側の切り替え",
    "- 引数`--reviewer`による切り替えの追加",
    "  - 環境変数`PLAN_REVIEW_REVIEWER`による既定の変更",
    "",
    "### B: claude.aiでの配布",
    "- frontmatterの`claude-ai: unsupported`の削除",
    "",
    "### A・B: 文書の更新",
    "- `README.md`の記述の更新",
    "",
    "### その他の変更",
    "- `.gitignore`への`plan/`の追加",
    "",
    "## テスト",
    "- `node --test tests/*.test.mjs`の実行",
    "",
  ].join("\n"));
  assert.equal(r.status, 0, r.stdout);
});

test("問題が2つ以上あるときの、ラベルの抜けと順番の誤りを検出する", () => {
  const r = run("fix: 案内の追加\n\n## 問題\n- 項目が読みにくい\n- B: 案内が出ない\n- D: 手順が分からない\n");
  assert.equal(r.status, 1);
  assert.equal(r.stdout.match(/上から順に「A: 」「B: 」…で始める/g).length, 2);
  assert.match(r.stdout, /（ここは「A: 」）/);
  assert.match(r.stdout, /（ここは「C: 」）/);
});

test("問題が1つのときの、問題と対応の小見出しのラベルを検出する", () => {
  const r = run("fix: 案内の追加\n\n## 問題\n- A: 案内が出ない\n\n## 対応\n### A: 案内の追加\n- 案内の追加\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /問題が1つのときは、ラベル（「A: 」）を付けない/);
  assert.match(r.stdout, /「対応」の小見出しにラベルを付けない/);
  const ok = run("fix: 案内の追加\n\n## 問題\n- 案内が出ない\n\n## 対応\n- 案内の追加\n");
  assert.equal(ok.status, 0, ok.stdout);
});

test("小見出しの外の対応、定義していないラベル、小見出しの無い問題、形の違う小見出しを検出する", () => {
  const r = run([
    "fix: 案内の追加",
    "",
    "## 問題",
    "- A: 案内が出ない",
    "- B: 手順が分からない",
    "",
    "## 対応",
    "- 小見出しの前の項目",
    "### A・C: 案内の追加",
    "- 案内の追加",
    "### 補足",
    "- 補足の追加",
    "### B:",
    "",
  ].join("\n"));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /「対応」の項目を、どの問題への対応かを示す小見出し/);
  assert.match(r.stdout, /問題Cが無い/);
  assert.match(r.stdout, /問題Bへの対応の小見出し（「### B: …」）が無い/);
  assert.equal(r.stdout.match(/「対応」の小見出しは「### A: <見出し>」/g).length, 2);
});

test("箇条書きの、述語の後ろに足した「状態」と、です・ます調を検出する", () => {
  const r = run("fix: 案内の追加\n\n## 影響\n- クラウドセッションで使えない状態\n- 実装計画がコミットされている状態（plan/）。\n- 古い版も使えます\n- 初期状態\n");
  assert.equal(r.status, 1);
  assert.equal(r.stdout.match(/「状態」を足している/g).length, 2);
  assert.match(r.stdout, /「…えない状態」/);
  assert.equal(r.stdout.match(/です・ます調で終わっている/g).length, 1);
});

test("末尾の句点と括弧書きを除いて見て、名詞で終わる項目は通す", () => {
  const ok = run("fix: 案内の追加\n\n- 処理の追加（呼び出し元で確かめる）\n- 上限の近く\n- なし\n- 1件ずつの処理。\n- `--fix`\n");
  assert.equal(ok.status, 0, ok.stdout);
  const ng = run("fix: 処理を加える（詳しくは設計書）。\n\n- 処理の追加\n");
  assert.equal(ng.status, 1);
  assert.match(ng.stdout, /「…加える」で終わる/);
});

test("段落と表を検出し、見出し、コードブロック、トレーラー、URL、生成元の表示は通す", () => {
  const ok = run([
    "feat: 案内の追加",
    "",
    "## 対応",
    "- 案内の追加",
    "",
    "```",
    "コードの中は文章でもよいとする",
    "```",
    "",
    "Co-Authored-By: Example <noreply@example.com>",
    "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
    "https://example.com/session",
    "",
  ].join("\n"));
  assert.equal(ok.status, 0, ok.stdout);
  const ng = run("feat: 案内の追加\n\n## テスト\n本文を文章で書いた。\n\n| 課題 | 結果 |\n|---|---|\n| 縮約 | 148行 |\n");
  assert.equal(ng.status, 1);
  assert.equal(ng.stdout.match(/箇条書きになっていない/g).length, 3);
});

test("箇条書きの項目の間の空行を検出し、見出し、コードブロック、トレーラーの前後の空行は通す", () => {
  const ng = run("fix: 案内の追加\n\n## 対応\n- 処理の追加\n- 案内の追加\n\n- 検査の追加\n");
  assert.equal(ng.status, 1);
  assert.equal(ng.stdout.match(/箇条書きの項目の間に空行がある/g).length, 1);
  assert.match(ng.stdout, /^! {2}7 .*- 検査の追加$/mu);

  // 入れ子の項目の前の空行と、番号付きの箇条書きの空行も、すべての項目を段落の間隔にする。
  const nested = run("fix: 案内の追加\n\n## 問題\n- 案内が出ず、手順が分からない\n\n  - 設定が無いのが原因\n");
  assert.equal(nested.status, 1);
  assert.match(nested.stdout, /箇条書きの項目の間に空行がある/);
  const ordered = run("fix: 案内の追加\n\n## テスト\n1. 処理の実行\n\n2. 結果の確認\n");
  assert.equal(ordered.status, 1);
  assert.match(ordered.stdout, /箇条書きの項目の間に空行がある/);

  const ok = run([
    "fix: 案内の追加",
    "",
    "## 問題",
    "",
    "- A: 案内が出ず、手順が分からない",
    "  - 設定が無いのが原因",
    "- B: 検査が無く、誤りに気付かない",
    "",
    "## 対応",
    "",
    "### A: 案内",
    "- 案内の追加",
    "",
    "### B: 検査",
    "- 検査の追加",
    "",
    "```",
    "- コードブロックの中の空行は見ない",
    "",
    "- コードブロックの中の空行は見ない",
    "```",
    "",
    "- コードブロックの後ろの、新しい箇条書き",
    "",
    "Co-Authored-By: Example <noreply@example.com>",
    "",
  ].join("\n"));
  assert.equal(ok.status, 0, ok.stdout);
});

test("1行目の「の、」「と、」を検出し、変更の種類の語で終える1行目は通す", () => {
  for (const title of [
    "feat: git-commitの箇条書きの項目の間の空行の検査ルールの追加",
    "feat: spell-check Skillの追加、4Skillでのspell-checkの利用",
    "feat: plan-reviewのreviewerでのCodexとClaudeの切り替えサポート",
    "chore: 実装計画のファイルの削除、.gitignoreでのplan/の除外",
    "fix: `--name、--path`の引数の扱い",
  ]) {
    const ok = run(`${title}\n`);
    assert.equal(ok.status, 0, ok.stdout);
  }

  let r = run("feat: git-commitの、箇条書きの項目の間の空行の検査ルールの追加\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /対象と内容を「の、」で区切っている/);
  r = run("feat: spell-check Skillの追加と、4Skillでのspell-checkの利用\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /2つの変更を「と、」で結んでいる/);

  // 本文の項目の「の、」は見ない。
  r = run("feat: 案内の追加\n\n## 対応\n- `check_message.mjs`の、1行目の検査の追加\n");
  assert.equal(r.status, 0, r.stdout);
});

test("--spacing を付けると、英数字とインラインコードの隣の空白を検出する", () => {
  for (const text of ["feat: Claude Code の設定の追加\n", "feat: 案内の追加\n\n- `git log` での確認\n", "feat: 案内の追加\n\n- 設定の `a b` の追加\n", "feat: 値 a の追加\n"]) {
    assert.equal(run(text).status, 0, text);
    const r = run(text, "--spacing");
    assert.equal(r.status, 1, text);
    assert.match(r.stdout, /英数字かインラインコードの間に空白/);
  }
  assert.equal(run(`fix: ${"案".repeat(36)}\n`, "80", "--spacing").status, 0);
});

test("--spacing でも、型、ラベル、URL、絵文字、コードの中の空白は見ない", () => {
  const r = run([
    "feat(x): 案内の追加", "", "## 問題", "",
    "- A: 案内が無い", "- B: `案内 a の値`が無い", "", "## 対応", "",
    "### A・B: 案内の追加", "- https://example.com/a の追加", "- Claude Codeの設定の追加", "",
    "```", "案内 a の例", "```", "", "🤖 Generated with [Claude Code](https://claude.com/claude-code)", "",
  ].join("\n"), "--spacing");
  assert.equal(r.status, 0, r.stdout);
});

test("見出しと箇条書きの記号の後ろの、節の番号の後ろの空白は見ない", () => {
  for (const line of ["### 1. 案内の追加", "### 2) 案内の追加", "### 1.2 案内の追加", "- 1. 案内の追加", "- 1.2. 案内の追加", "  - 1. 案内の追加", "1.2. 案内の追加"]) {
    const r = run(`feat: 案内の追加\n\n## 対応\n\n${line}\n`, "--spacing");
    assert.doesNotMatch(r.stdout, /間に空白/, line);
  }
});

test("番号ではない数や英単語と、全角文字の間の空白は、番号の後ろでも検出する", () => {
  for (const line of ["### 1 案内の追加", "- 3 つの案内の追加", "### 1. Claude Code の設定", "- 1. 値 a の追加"]) {
    const r = run(`feat: 案内の追加\n\n## 対応\n\n${line}\n`, "--spacing");
    assert.match(r.stdout, /英数字かインラインコードの間に空白/, line);
  }
});
