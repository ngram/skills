// readme-writing/scripts/readme_stats.mjs の動作確認。node --test tests/*.test.mjs で実行する。
// tests/fixtures/temoto/README.md は ngram/temoto の README の写し（出典は同じディレクトリの SOURCE.md）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "readme-writing", "scripts", "readme_stats.mjs");
const TEMOTO = join(ROOT, "tests", "fixtures", "temoto", "README.md");

function run(...args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  return { ...r, json: r.status !== 2 && args.includes("--json") ? JSON.parse(r.stdout) : null };
}

// ファイルを置いた一時的なリポジトリ（.git のあるディレクトリ）を作る。
function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "readme-stats-"));
  mkdirSync(join(dir, ".git"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const prose = (n, word = "説明の文") => Array.from({ length: n }, (_, i) => `${word}${i + 1}。`).join("\n");

test("temoto の README を計り、予算の超過を示して終了コード1", () => {
  const r = run("--json", "--no-config", TEMOTO);
  assert.equal(r.status, 1, r.stderr);
  const { stats, sections, budget, problems } = r.json;
  assert.equal(stats.lines, 764);
  assert.equal(stats.proseLines, 253);
  assert.deepEqual(stats.headings, { 1: 1, 2: 9, 3: 23, 4: 17 });
  assert.equal(stats.codeBlocks, 40);
  assert.deepEqual(budget.maxLines, { value: 200, source: "既定（standard）" });
  assert.deepEqual(budget.maxProseLines, { value: 60, source: "全体の上限の30%" });
  const byTitle = Object.fromEntries(sections.map((s) => [s.title, s]));
  assert.equal(byTitle["セットアップ"].lines, 133);
  assert.equal(byTitle["使い方"].lines, 319);
  assert.equal(byTitle["使い方"].limit, null, "使い方の節には節の上限をかけない");
  const messages = problems.map((p) => p.message);
  assert.ok(messages.includes("全体が764行で、上限の200行を超えている"));
  assert.ok(messages.includes("節「セットアップ」が133行で、上限の60行を超えている"));
  assert.ok(!messages.some((m) => m.includes("節「使い方」")));
  assert.ok(messages.some((m) => m.startsWith("H4以下の見出しが17個ある")));
});

test("コードブロックの中の # は見出しと数えず、字下げのコードと箇条書きの続きを見分ける", () => {
  const dir = repo({
    "README.md": [
      "# 名前",
      "",
      "```sh",
      "# コメント",
      "## これも見出しではない",
      "```",
      "",
      "1. 手順",
      "",
      "   続きの文。",
      "",
      "        $ go install example.com/x@latest",
      "",
      "Homebrew でも入る。",
      "",
      "    % brew install x",
      "",
      "Setext の見出し",
      "---------------",
      "",
      "本文。",
      "",
    ].join("\n"),
  });
  const r = run("--json", join(dir, "README.md"));
  assert.equal(r.status, 0, r.stdout);
  assert.deepEqual(r.json.stats.headings, { 1: 1, 2: 1 });
  assert.equal(r.json.stats.codeBlocks, 3);
  assert.equal(r.json.stats.proseLines, 4);
  assert.deepEqual(r.json.sections.map((s) => s.title), ["（冒頭）", "Setext の見出し"]);
});

test("予算は既定、設定ファイル、オプションの順に上書きし、出どころを示す", () => {
  const dir = repo({ "README.md": `# 名前\n\n${prose(130)}\n` });
  const readme = join(dir, "README.md");
  let r = run("--json", readme);
  assert.equal(r.json.budget.maxLines.source, "既定（standard）");

  writeFileSync(join(dir, ".readme-budget.json"), JSON.stringify({ preset: "small", reason: "小さなツールのため" }));
  r = run("--json", readme);
  assert.deepEqual(r.json.budget.maxLines, { value: 120, source: "設定ファイル（preset: small）" });
  assert.equal(r.json.config.reason, "小さなツールのため");
  assert.equal(r.status, 1, "132行は small の上限120行を超える");

  writeFileSync(join(dir, ".readme-budget.json"), JSON.stringify({ preset: "small", maxLines: 250, maxProseLines: 150 }));
  r = run("--json", readme);
  assert.deepEqual(r.json.budget.maxLines, { value: 250, source: "設定ファイル" });
  assert.deepEqual(r.json.budget.maxSectionLines, { value: 75, source: "全体の上限の30%" });
  assert.deepEqual(r.json.budget.maxProseWidth, { value: 12000, source: "地の文の上限×80桁" });
  assert.equal(r.status, 0, r.stdout);

  r = run("--json", "--max-lines", "100", readme);
  assert.deepEqual(r.json.budget.maxLines, { value: 100, source: "オプション" });
  assert.deepEqual(r.json.budget.maxProseLines, { value: 150, source: "設定ファイル" });

  r = run("--json", "--preset", "large", readme);
  assert.deepEqual(r.json.budget.maxLines, { value: 300, source: "オプション（--preset large）" });

  r = run("--json", "--no-config", readme);
  assert.equal(r.json.config, null);
  assert.equal(r.json.budget.maxLines.source, "既定（standard）");
});

test("設定ファイルの sections と keep で、節ごとの上限を変える", () => {
  const dir = repo({
    "README.md": `# 名前\n\n## 使い方\n\n${prose(70)}\n\n## 検索構文\n\n${prose(70)}\n\n## 設定\n\n${prose(70)}\n\n## 開発\n\n${prose(70)}\n`,
    ".readme-budget.json": JSON.stringify({ maxLines: 400, maxProseLines: 400, keep: ["検索構文", "無い節"], sections: { 設定: 80, 無い節2: null } }),
  });
  const r = run("--json", join(dir, "README.md"));
  const byTitle = Object.fromEntries(r.json.sections.map((s) => [s.title, s]));
  assert.equal(byTitle["使い方"].limit, null);
  assert.deepEqual([byTitle["検索構文"].limit, byTitle["検索構文"].limitSource], [null, "設定ファイル（keep）"]);
  assert.deepEqual([byTitle["設定"].limit, byTitle["設定"].limitSource], [80, "設定ファイル（sections）"]);
  assert.equal(byTitle["開発"].limit, 120);
  assert.ok(r.json.longSections.find((s) => s.path === "検索構文").keep);
  const errors = r.json.problems.filter((p) => p.severity === "error").map((p) => p.message);
  assert.deepEqual(errors, []);
  const warns = r.json.problems.filter((p) => p.severity === "warn").map((p) => p.message);
  assert.ok(warns.some((m) => m.includes("keep の「無い節」")));
  assert.ok(warns.some((m) => m.includes("sections の「無い節2」")));
  assert.equal(r.status, 0);
});

test("相対リンクのファイルとアンカーを確かめ、リポジトリの外を指すリンクは確かめない", () => {
  const dir = repo({
    "README.md": [
      "# 名前",
      "",
      "- [設定](docs/setup.md#ocrをセットアップする省略可)",
      "- [無いアンカー](docs/setup.md#no-such)",
      "- [無いファイル](docs/missing.md)",
      "- [この中](#使い方)",
      "- [Issues](../../issues)",
      "- [外部](https://example.com/x)",
      "- `[コードの中](nope.md)`",
      "",
      "## 使い方",
      "",
      "本文。",
      "",
    ].join("\n"),
    // README と .md# の間で文字列を分ける。このファイル自体が、リポジトリの README の節へのリンクとして数えられないようにするため。
    "docs/setup.md": "# 設定\n\n## OCRをセットアップする（省略可）\n\n[戻る](../README" + ".md#使い方)\n[壊れた](scripts/x.ps1)\n",
  });
  const r = run("--json", join(dir, "README.md"), join(dir, "docs", "setup.md"));
  assert.equal(r.status, 1);
  // at は OS のパスのまま返るので、Windows の \ 区切りを / にそろえて比べる。
  const links = r.json.problems.map((p) => `${p.at.slice(dir.length + 1).split(sep).join("/")} ${p.message}`);
  assert.deepEqual(links.sort(), [
    "README.md:4 アンカー「#no-such」が「docs/setup.md」に無い",
    "README.md:5 リンク先「docs/missing.md」が無い",
    "docs/setup.md:6 リンク先「scripts/x.ps1」が無い",
  ]);
});

test("--moved-from で、前の README のコードブロック、インラインコード、URL が残っているかを確かめる", () => {
  const old = [
    "# 名前",
    "",
    "`TEMOTO_DATA`で場所を変える。詳しくは<https://example.com/doc>。",
    "",
    "```sh",
    "$ temoto sync",
    "temoto server --addr :8366",
    "```",
    "",
    "## 古い見出し",
    "",
    "本文。",
    "",
  ].join("\n");
  const dir = repo({
    "old.md": old,
    "README.md": "# 名前\n\n```sh\ntemoto sync\n```\n\n詳しくは[docs](docs/usage.md)。\n",
    "docs/usage.md": "# 使い方\n\n`TEMOTO_DATA`で場所を変える。\n",
  });
  const files = [join(dir, "README.md"), join(dir, "docs", "usage.md")];
  let r = run("--json", "--moved-from", join(dir, "old.md"), ...files);
  assert.equal(r.status, 1);
  assert.deepEqual(r.json.movedFrom.codeBlocks.map((b) => b.missing), [["temoto server --addr :8366"]]);
  assert.deepEqual(r.json.movedFrom.codeSpans, []);
  assert.deepEqual(r.json.movedFrom.urls, ["https://example.com/doc"]);
  assert.deepEqual(r.json.movedFrom.headings.map((h) => h.title), ["古い見出し"]);

  writeFileSync(files[1], `${readFileSync(files[1], "utf8")}\n\`\`\`sh\ntemoto server --addr :8366\n\`\`\`\n\n<https://example.com/doc>\n`);
  r = run("--json", "--moved-from", join(dir, "old.md"), ...files);
  assert.equal(r.status, 0, JSON.stringify(r.json.problems));
  // repo 関数の .git は空のディレクトリなので、ほかのファイルのリンクを確かめていないという注意も出る。
  assert.equal(r.json.problems.filter((p) => p.severity === "warn" && /見出し/u.test(p.message)).length, 1, "見出しは注意だけで、終了コードに含めない");
});

test("長いコードブロックは注意だけで、終了コードに含めない", () => {
  const dir = repo({ "README.md": `# 名前\n\n\`\`\`text\n${prose(20, "line")}\n\`\`\`\n` });
  const r = run("--json", join(dir, "README.md"));
  assert.equal(r.status, 0);
  assert.equal(r.json.problems[0].severity, "warn");
  assert.match(r.json.problems[0].message, /コードブロックが20行/);
});

test("使い方と設定ファイルの誤りは終了コード2", () => {
  const dir = repo({ "README.md": "# 名前\n" });
  const readme = join(dir, "README.md");
  assert.equal(run().status, 2);
  assert.equal(run("--unknown", readme).status, 2);
  assert.equal(run("--max-lines", "0", readme).status, 2);
  assert.equal(run("--preset", "huge", readme).status, 2);
  assert.equal(run(join(dir, "missing.md")).status, 2);
  assert.equal(run("--config", join(dir, "missing.json"), readme).status, 2);
  for (const config of ["{", "[]", '{"maxLine": 100}', '{"maxLines": "100"}', '{"preset": "huge"}', '{"keep": "x"}', '{"sections": {"a": 0}}']) {
    writeFileSync(join(dir, ".readme-budget.json"), config);
    const r = run(readme);
    assert.equal(r.status, 2, config);
    assert.match(r.stderr, /\.readme-budget\.json/u);
  }
  assert.equal(run("--help").status, 0);
});

test("表のセルの体言止めと、箇条書きの足した「状態」とです・ます調を確かめ、自動生成のブロックとコードブロックは見ない", () => {
  const dir = repo({
    "README.md": [
      "# 名前",
      "",
      "## 使い方",
      "",
      "- 設定ファイルの作成",
      "- 古い版では設定ファイルを読まない",
      "- 古い版では設定ファイルを読まない状態",
      "1. `npm test`の実行（CIでも実行する）",
      "2. テストを通します。",
      "- [開発の手順](docs/development.md)",
      "- Install with `go install`",
      "",
      "| 経路 | 入れ方 |",
      "| --- | --- |",
      "| npm | `npm install`での導入 |",
      "| 手元 | フォルダをコピーする |",
      "",
      "<!-- skills:list:begin（生成する） -->",
      "- 生成された項目を手で直さない",
      "<!-- skills:list:end -->",
      "",
      "```sh",
      "- コードの中は見ない",
      "```",
      "",
    ].join("\n"),
    "docs/development.md": "# 開発\n",
  });
  const r = run("--json", join(dir, "README.md"));
  assert.equal(r.status, 1);
  const found = r.json.problems
    .filter((p) => /体言止め|「状態」|です・ます調/u.test(p.message))
    .map((p) => `${p.at.slice(dir.length + 1)} ${p.message}`);
  assert.deepEqual(found, [
    "README.md:7 箇条書きが、述語の後ろに「状態」を足している（「…まない状態」）",
    "README.md:9 箇条書きがです・ます調で終わっている（「…を通します」）",
    "README.md:16 表のセルが体言止めになっていない（「…ーする」で終わる）",
  ]);
});

test("表のセルの末尾の句点を指摘し、ほかの節の見出しを含む見出しの節を注意に出す", () => {
  const dir = repo({
    "README.md": [
      "# 名前",
      "",
      "## インストール",
      "",
      "| 経路 | 入れ方 |",
      "| --- | --- |",
      "| npm | `npm install`での導入。 |",
      "| 手元 | フォルダのコピー。ほかの方法も可能 |",
      "",
      "## 使い方",
      "",
      "説明の文。",
      "",
      "## バージョンを指定したインストール",
      "",
      "説明の文。",
      "",
      "<!-- skills:list:begin（生成する） -->",
      "| 生成 | 句点で終わるセル。 |",
      "<!-- skills:list:end -->",
      "",
    ].join("\n"),
  });
  const r = run("--json", join(dir, "README.md"));
  assert.equal(r.status, 1);
  const found = r.json.problems.map((p) => `${p.severity} ${p.at.slice(dir.length + 1)} ${p.message}`);
  assert.deepEqual(found, [
    "error README.md:7 表のセルの末尾に句点がある",
    "warn README.md:14 節「バージョンを指定したインストール」は、節「インストール」と同じ話題なら、その中の節にする",
  ]);
});

// リポジトリの README の節へのリンクとして数えられないように、ほかのディレクトリの README を指すリンクの文字列は分けて書く。
const UP_README = "READ" + "ME";

// git のリポジトリを一時的なディレクトリに作り、files をコミットする。
function gitRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), "readme-stats-git-"));
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return dir;
}

// 指摘の場所を、dir からの / 区切りのパスにする。
const relAt = (dir, p) => {
  const at = p.at.split(sep).join("/");
  const base = dir.split(sep).join("/");
  return `${at.startsWith(base) ? at.slice(base.length + 1) : at} ${p.message}`;
};

test("引数のワイルドカードを展開し、名前の順に並べ、重なりと . で始まる名前を除く", () => {
  const broken = (name) => `# ${name}\n\n[切れた](missing-${name}.md)\n`;
  const dir = repo({ "README.md": "# 名前\n", "docs/b.md": broken("b"), "docs/a.md": broken("a"), "docs/.c.md": broken("c"), "docs/x.txt": broken("x") });
  const r = run("--json", "--no-config", join(dir, "README.md"), join(dir, "docs", "*.md"), join(dir, "docs", "a.md"), join(dir, "d?cs", "b.md"));
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(r.json.problems.map((p) => relAt(dir, p)), [
    "docs/a.md:3 リンク先「missing-a.md」が無い",
    "docs/b.md:3 リンク先「missing-b.md」が無い",
  ]);
});

test("ワイルドカードに一致するファイルが無ければ終了コード2", () => {
  const dir = repo({ "README.md": "# 名前\n" });
  const r = run("--no-config", join(dir, "README.md"), join(dir, "docs", "*.md"));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /\*\.md に一致するファイルが無い|\*\.mdに一致するファイルが無い/u);
});

test("ワイルドカードの文字を含む名前のファイルがあれば、展開せずにそのファイルを読む", { skip: process.platform === "win32" && "Windows のファイル名には * を使えない" }, () => {
  const dir = repo({ "README.md": "# 名前\n", "docs/*.md": "# 星\n\n[切れた](missing.md)\n", "docs/a.md": "# a\n" });
  const r = run("--json", "--no-config", join(dir, "README.md"), join(dir, "docs", "*.md"));
  assert.deepEqual(r.json.problems.map((p) => relAt(dir, p)), ["docs/*.md:3 リンク先「missing.md」が無い"]);
});

test("--moved-from-git で、リビジョンの README と照合し、書き換える前の行数を示す", () => {
  const dir = gitRepo({ "README.md": "# 名前\r\n\r\n説明。\r\n\r\n```sh\r\ntemoto sync\r\n```\r\n" });
  writeFileSync(join(dir, "README.md"), "# 名前\n\n説明。\n");
  let r = run("--json", "--no-config", "--moved-from-git", "HEAD", join(dir, "README.md"));
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.json.movedFrom.from, "HEAD:README.md");
  assert.deepEqual(r.json.movedFrom.stats, { lines: 7, proseLines: 1 });
  assert.deepEqual(r.json.problems.filter((p) => p.severity === "error").map((p) => `${p.at} ${p.message}`), [
    "HEAD:README.md:5 コードブロックの1行がどこにも無い（「temoto sync」など）",
  ]);
  r = run("--no-config", "--moved-from-git", "HEAD", join(dir, "README.md"));
  assert.match(r.stdout, /書き換える前（HEAD:README\.md）: 全体7行、地の文1行\n {2}全体: 3行/u);
});

test("--moved-from-git の使い方の誤りと、リビジョンや README が無いときは終了コード2", () => {
  const dir = gitRepo({ "other.md": "# ほか\n" });
  writeFileSync(join(dir, "README.md"), "# 名前\n");
  const readme = join(dir, "README.md");
  let r = run("--moved-from-git", "HEAD", "--moved-from", readme, readme);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /一緒に指定できない/u);
  r = run("--moved-from-git", "HEAD", readme);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /HEAD:README\.md が無い。新しく書いたときは、--moved-from-git を付けない/u);
  r = run("--moved-from-git", "no-such-rev", readme);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /リビジョン「no-such-rev」が無い/u);
  const plain = mkdtempSync(join(tmpdir(), "readme-stats-nogit-"));
  writeFileSync(join(plain, "README.md"), "# 名前\n");
  r = run("--moved-from-git", "HEAD", join(plain, "README.md"));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /git のリポジトリの中に無い|git を実行できない/u);
});

test("--moved-from を付けたときは、ほかのファイルから README の無くなった節へのリンクを指摘する", () => {
  const dir = gitRepo({
    "README.md": "# 名前\n\n## 使い方\n\n## 古い節\n",
    "src/main.go": `// 詳しくは ../${UP_README}#古い節 を見る\npackage main\n`,
    "sub/README.md": "# 別\n\n## 古い節\n",
    "sub/x.md": "[別のREADME](README.md#古い節)\n",
    "links.md": "[外](https://github.com/o/r/blob/main/README.md#古い節) [残る](README.md#使い方) [名前の違う](myREADME.md#古い節)\n",
  });
  writeFileSync(join(dir, "README.md"), "# 名前\n\n## 使い方\n");
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "docs", "new.md"), `# 新\n\n[戻る](../${UP_README}.md#古い節)\n`);
  writeFileSync(join(dir, "docs", "arg.md"), `# 引数\n\n[戻る](../${UP_README}.md#古い節)\n`);
  const r = run("--json", "--no-config", "--moved-from-git", "HEAD", join(dir, "README.md"), join(dir, "docs", "arg.md"));
  assert.equal(r.status, 1, r.stderr);
  const errors = r.json.problems.filter((p) => p.severity === "error").map((p) => relAt(dir, p).replace(/^.*?(docs|src)\//u, "$1/")).sort();
  assert.deepEqual(errors, [
    "docs/arg.md:3 アンカー「#古い節」が「../README.md」に無い",
    `docs/new.md:3 README の節へのリンク「../${UP_README}.md#古い節」のアンカーが、今の README に無い`,
    `src/main.go:1 README の節へのリンク「../${UP_README}#古い節」のアンカーが、今の README に無い`,
  ]);
});

test("README のパスが、git の返すパスと違う形（ジャンクションやシンボリックリンク、Windows の短い形）でも、ほかのファイルのリンクとリポジトリの中のリンクを確かめる", () => {
  const dir = gitRepo({ "README.md": "# 名前\n\n## 古い節\n", "src/main.go": `// ../${UP_README}#古い節\npackage main\n` });
  writeFileSync(join(dir, "README.md"), "# 名前\n\n[切れた](docs/missing.md)\n");
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "docs", "arg.md"), `# 引数\n\n[戻る](../${UP_README}.md#古い節)\n`);
  // 一時的なディレクトリの外から、リポジトリを指すジャンクション（Windows のほかではシンボリックリンク）を作る。
  const link = join(mkdtempSync(join(tmpdir(), "readme-stats-link-")), "repo");
  symlinkSync(dir, link, "junction");
  const r = run("--json", "--no-config", "--moved-from-git", "HEAD", join(link, "README.md"), join(link, "docs", "*.md"), join(dir, "docs", "arg.md"));
  assert.equal(r.status, 1, r.stderr);
  const errors = r.json.problems.filter((p) => p.severity === "error").map((p) => p.message).sort();
  assert.deepEqual(errors, [
    `README の節へのリンク「../${UP_README}#古い節」のアンカーが、今の README に無い`,
    "アンカー「#古い節」が「../README.md」に無い",
    "リンク先「docs/missing.md」が無い",
  ]);
});

test("--moved-from を付けないときは、ほかのファイルのリンクを見ない。git が無ければ注意だけを出す", () => {
  const dir = gitRepo({ "README.md": "# 名前\n\n## 古い節\n", "docs/a.md": `[戻る](../${UP_README}.md#古い節)\n` });
  writeFileSync(join(dir, "README.md"), "# 名前\n");
  let r = run("--json", "--no-config", join(dir, "README.md"));
  assert.equal(r.status, 0, JSON.stringify(r.json.problems));
  writeFileSync(join(dir, "old.md"), "# 名前\n\n## 古い節\n");
  r = spawnSync(process.execPath, [SCRIPT, "--json", "--no-config", "--moved-from", join(dir, "old.md"), join(dir, "README.md")], {
    encoding: "utf8",
    env: { ...process.env, PATH: "", Path: "" },
  });
  const problems = JSON.parse(r.stdout).problems;
  assert.ok(problems.some((p) => p.severity === "warn" && /ほかのファイルのリンクは確かめていない/u.test(p.message)), r.stdout);
  assert.ok(!problems.some((p) => p.severity === "error" && /README の節へのリンク/u.test(p.message)));
});
