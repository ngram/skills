// plan-review/scripts/plan_review.sh の動作確認。
// node --test tests/*.test.mjs で実行する。偽の codex、claude、copilot を PATH に置き、サブコマンドごとに bash で実行する。
// Windows では Git Bash を使い、見つからなければ飛ばす（WSL の bash.exe を避けるため）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "plan-review", "scripts", "plan_review.sh");
const REVIEW_DIR = "plan/.reviews/sample";

function findBash() {
  if (process.platform !== "win32") return "bash";
  const git = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
  return existsSync(git) ? git : null;
}
const BASH = findBash();
const skip = BASH ? false : "Git Bash が見つからない";

// 偽の codex と claude。受け取った引数と標準入力を記録し、FAKE_* の環境変数で決めた出力と終了コードを返す。
const FAKE_CODEX = `#!/bin/bash
if [ "$1 $2" = "login status" ]; then
  exit "\${FAKE_CODEX_LOGIN:-0}"
fi
printf '%s\\n' "$@" > "$FAKE_DIR/codex.args"
cat > "$FAKE_DIR/codex.stdin"
# 本物の codex と同じく、プロンプトを標準エラー出力に書けるようにする。
if [ -n "\${FAKE_ECHO_PROMPT:-}" ]; then
  echo "user" >&2
  cat "$FAKE_DIR/codex.stdin" >&2
fi
if [ -n "\${FAKE_STDERR:-}" ]; then
  printf '%s\\n' "$FAKE_STDERR" >&2
fi
OUT=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then OUT="$2"; shift; fi
  shift
done
echo "model: fake-codex-model" >&2
echo "reasoning effort: fake-effort" >&2
# 本物の codex と同じく、応答の末尾に改行を付けない。
printf '%s' "\${FAKE_CODEX_OUTPUT:-\${FAKE_OUTPUT:-指摘なし。}}" > "$OUT"
# FAKE_CODEX_STATUS は codex だけの終了コード（Claude への切り替えを確かめるため）。無ければ FAKE_STATUS を使う。
exit "\${FAKE_CODEX_STATUS:-\${FAKE_STATUS:-0}}"
`;
const FAKE_CLAUDE = `#!/bin/bash
printf '%s\\n' "$@" > "$FAKE_DIR/claude.args"
cat > "$FAKE_DIR/claude.stdin"
if [ -z "\${FAKE_EMPTY:-}" ]; then
  printf '%s\\n' "\${FAKE_OUTPUT:-指摘なし。}"
fi
exit "\${FAKE_STATUS:-0}"
`;

// 偽の copilot。受け取った引数を記録し、-p の値の「: 」の後ろのパスのファイル（プロンプトの写し）を読んで記録する。
// --usage-output-file のファイルに利用量のJSONを書き、FAKE_COPILOT_* か FAKE_* の環境変数で決めた出力と終了コードを返す。
const FAKE_COPILOT = `#!/bin/bash
printf '%s\\n' "$@" > "$FAKE_DIR/copilot.args"
USAGE=""
PROMPT=""
while [ $# -gt 0 ]; do
  case "$1" in
    -p) PROMPT="$2"; shift ;;
    --usage-output-file) USAGE="$2"; shift ;;
  esac
  shift
done
PROMPT_PATH="\${PROMPT##*: }"
if [ -f "$PROMPT_PATH" ]; then cp "$PROMPT_PATH" "$FAKE_DIR/copilot.prompt"; fi
if [ -n "$USAGE" ] && [ -z "\${FAKE_COPILOT_NO_USAGE:-}" ]; then
  printf '{\\n  "totalPremiumRequestCost": 1,\\n  "currentModel": "fake-copilot-model"\\n}\\n' > "$USAGE"
fi
printf '%s\\n' "\${FAKE_COPILOT_OUTPUT:-\${FAKE_OUTPUT:-指摘なし。}}"
exit "\${FAKE_COPILOT_STATUS:-\${FAKE_STATUS:-0}}"
`;

// 偽の code。受け取った引数を記録する。
const FAKE_CODE = `#!/bin/bash
printf '%s\\n' "$*" >> "$FAKE_DIR/code.calls"
`;

// 偽の uname。テストを動かす OS によらず、FAKE_UNAME（既定は Linux）を返す。
const FAKE_UNAME = `#!/bin/bash
echo "\${FAKE_UNAME:-Linux}"
`;
// 偽の git。受け取った引数を記録し、rev-parse は FAKE_GIT_INSIDE（既定は 0。リポジトリの中）、
// init は FAKE_GIT_INIT（既定は 0）の終了コードを返す。
const FAKE_GIT = `#!/bin/bash
printf '%s\\n' "$*" >> "$FAKE_DIR/git.calls"
case "$1" in
  rev-parse) exit "\${FAKE_GIT_INSIDE:-0}" ;;
  init) exit "\${FAKE_GIT_INIT:-0}" ;;
esac
exit 0
`;

// 一時的なディレクトリを作り、偽のコマンドを fakebin/ に置く。commands は置くコマンドの名前。uname と git は常に置く。
function workspace(commands) {
  const dir = mkdtempSync(join(tmpdir(), "plan-review-"));
  mkdirSync(join(dir, "fakebin"));
  mkdirSync(join(dir, "fake"));
  const always = ["uname", "git"];
  for (const [name, body] of [["codex", FAKE_CODEX], ["claude", FAKE_CLAUDE], ["copilot", FAKE_COPILOT], ["code", FAKE_CODE], ["uname", FAKE_UNAME], ["git", FAKE_GIT]]) {
    if (!always.includes(name) && !commands.includes(name)) continue;
    writeFileSync(join(dir, "fakebin", name), body);
    chmodSync(join(dir, "fakebin", name), 0o755);
  }
  return dir;
}

// スクリプトのサブコマンドを実行する。args は引数の配列、env は環境変数、script はスクリプトのパス。
// Windows の判定が、テストを動かす OS で変わらないよう、環境変数 OS は空にする（env で上書きできる）。
// Git Bash の bash.exe は起動のときに PATH を足すので、PATH は run.sh の中で決める。
const shellQuote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
function runScript(dir, args, { env = {}, script = SCRIPT } = {}) {
  const command = [script.replaceAll("\\", "/"), ...args].map(shellQuote).join(" ");
  writeFileSync(join(dir, "run.sh"), `export PATH="$PWD/fakebin:/usr/bin:/bin"\nexport FAKE_DIR="$PWD/fake"\nbash ${command}\n`);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PLAN_REVIEW_")));
  // Codexが使えなかった記録は、テストごとの一時的なディレクトリに置く（利用者の ~/.cache を使わない）。
  return spawnSync(BASH, ["run.sh"], { cwd: dir, encoding: "utf8", env: { ...clean, OS: "", PLAN_REVIEW_CACHE_DIR: join(dir, "cache"), ...env } });
}

const read = (dir, path) => readFileSync(join(dir, path), "utf8");

// prepare を実行し、選ばれた側と Plan を取り出す。plans は plan/ に置くファイルの名前。
const SECTIONS = "\n## 外部との入出力\n\n## 実現すること・しないこと\n";
function choose(args, { commands = ["codex", "claude"], env = {}, cache = null, plans = ["20250621_x.md"] } = {}) {
  const dir = workspace(commands);
  if (cache !== null) {
    mkdirSync(join(dir, "cache"), { recursive: true });
    writeFileSync(join(dir, "cache", "codex-unavailable"), cache);
  }
  mkdirSync(join(dir, "plan"));
  for (const name of plans) writeFileSync(join(dir, "plan", name), `# x\n${SECTIONS}`);
  const r = runScript(dir, ["prepare", args], { env });
  return {
    ...r, dir,
    reviewer: r.stdout.match(/^レビューする側: (\S+?)（/mu)?.[1],
    planArg: r.stdout.match(/^Plan: plan\/(.+)\.md（/mu)?.[1],
    next: r.stdout.match(/^次のコマンド: (.+)$/mu)?.[1],
  };
}

test("レビューする側は、引数、環境変数、auto の順に決まる", { skip }, () => {
  let r = choose("--reviewer claude 20250621_x");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.reviewer, "claude");
  assert.equal(r.planArg, "20250621_x");
  assert.match(r.stdout, /レビューする側: claude（引数）/u);

  r = choose("20250621_x --reviewer=codex");
  assert.equal(r.reviewer, "codex");
  assert.equal(r.planArg, "20250621_x");

  r = choose("", { env: { PLAN_REVIEW_REVIEWER: "claude" } });
  assert.equal(r.reviewer, "claude");
  assert.match(r.stdout, /環境変数PLAN_REVIEW_REVIEWER/u);

  r = choose("--reviewer claude", { env: { PLAN_REVIEW_REVIEWER: "codex" } });
  assert.equal(r.reviewer, "claude", "引数が環境変数より優先される");
});

test("auto は、codex がありログイン済みなら Codex、そうでなければ Claude を選ぶ", { skip }, () => {
  let r = choose("");
  assert.equal(r.reviewer, "codex");
  assert.match(r.stdout, /既定のauto（codexにログイン済み）/u);

  r = choose("", { env: { FAKE_CODEX_LOGIN: "1" } });
  assert.equal(r.reviewer, "claude");
  assert.match(r.stdout, /既定のauto（codexにログインしていない）/u);

  r = choose("", { commands: ["claude"] });
  assert.equal(r.reviewer, "claude");
  assert.match(r.stdout, /既定のauto（codexが無い）/u);

  r = choose("", { env: { PLAN_REVIEW_REVIEWER: "auto" }, commands: ["claude"] });
  assert.equal(r.reviewer, "claude");
});

test("不正な値、値の無い --reviewer、明示した側のコマンドが無いときは中断する", { skip }, () => {
  let r = choose("--reviewer gemini");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /「gemini」（引数）は使えません/u);

  r = choose("x --reviewer");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--reviewerの後に/u);

  r = choose("--reviewer=");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--reviewerの後に/u);

  r = choose("--reviewer codex", { commands: ["claude"] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /codexコマンドが見つかりません/u);

  r = choose("--reviewer claude", { commands: ["codex"] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /claudeコマンドが見つかりません/u);

});

test("Codex を明示したときは、codex login status が失敗しても中断せず、注意を出す", { skip }, () => {
  const r = choose("--reviewer codex", { env: { FAKE_CODEX_LOGIN: "1" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.reviewer, "codex");
  assert.match(r.stdout, /注意: codex login statusが失敗しました/u);
});

test("Codex でレビューするときは、git のリポジトリでなければ git init -b main で作る", { skip }, () => {
  const calls = (r) => (existsSync(join(r.dir, "fake", "git.calls")) ? read(r.dir, "fake/git.calls") : "");
  let r = choose("--reviewer codex", { env: { FAKE_GIT_INSIDE: "128" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(calls(r), /^init -b main$/mu);
  assert.match(r.stdout, /注意: このフォルダはgitのリポジトリではないので、git init -b mainで作ります/u);

  r = choose("--reviewer codex");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(calls(r), /^init/mu, "リポジトリの中なら作らない");
  assert.doesNotMatch(r.stdout, /git init/u);

  r = choose("--reviewer claude", { env: { FAKE_GIT_INSIDE: "128" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(calls(r), /^init/mu, "Claude のときは作らない");

  r = choose("--reviewer codex", { env: { FAKE_GIT_INSIDE: "128", FAKE_GIT_INIT: "1" } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /エラー: git init -b mainに失敗しました/u);
});

test("前のバージョンの PLAN_REVIEW_MODEL と PLAN_REVIEW_EFFORT は読まず、新しい名前を示す", { skip }, () => {
  const r = choose("--reviewer claude", { env: { PLAN_REVIEW_MODEL: "old", PLAN_REVIEW_EFFORT: "old" } });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /PLAN_REVIEW_MODELは読みません。PLAN_REVIEW_CODEX_MODELかPLAN_REVIEW_CLAUDE_MODEL/u);
  assert.match(r.stdout, /PLAN_REVIEW_EFFORTは読みません/u);
});

// prepare に、plan/sample.md の必須の節を確かめさせる。
function sections(plan) {
  const dir = workspace(["claude"]);
  mkdirSync(join(dir, "plan"));
  writeFileSync(join(dir, "plan", "sample.md"), plan);
  const r = runScript(dir, ["prepare", "sample"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout.match(/^必須の節: (.+)$/mu)?.[1];
}

test("必須の節は、2つの節か、前のバージョンの「保証の水準」があればそろっているとする", { skip }, () => {
  assert.equal(sections(`# sample\n${SECTIONS}`), "そろっている");
  assert.equal(sections("# sample\n\n## 目的・背景\n\n## 保証の水準\n"), "そろっている");
  assert.match(sections("# sample\n\n## 外部との入出力\n"), /^「実現すること・しないこと」が無い/u);
  // 見出しでない行や、深い見出しは数えない。
  assert.match(sections("# sample\n\n外部との入出力の説明\n\n### 実現すること・しないこと\n"), /^「外部との入出力」、「実現すること・しないこと」が無い/u);
});

// plan/sample.md と、files の履歴を置く。
function history(commands, files = {}, plan = "") {
  const dir = workspace(commands);
  mkdirSync(join(dir, REVIEW_DIR), { recursive: true });
  writeFileSync(join(dir, "plan", "sample.md"), `# sample\n\n## 外部との入出力\n\n## 実現すること・しないこと\n\n- 実現すること：Planの本文\n${plan}`);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, REVIEW_DIR, name), text);
  return dir;
}

// run で plan/sample.md をレビューさせる。round は、files の履歴から決まるはずの回の番号。
function review(reviewer, { round = "01", env = {}, files = {}, plan = "", commands = ["codex", "claude"] } = {}) {
  const dir = history(commands, files, plan);
  const r = runScript(dir, ["run", "plan/sample.md", "--reviewer", reviewer], { env });
  const log = join(dir, REVIEW_DIR, `r${round}_review.log`);
  assert.ok(existsSync(log), `r${round}の実行ログが無い: ${r.stdout}${r.stderr}`);
  return { ...r, dir, out: join(dir, REVIEW_DIR, `r${round}_review.md`), log: readFileSync(log, "utf8") };
}

test("Claude には、読むツールだけを渡し、既定の opus と high でプロンプトを標準入力から渡す", { skip }, () => {
  const r = review("claude", { env: { FAKE_OUTPUT: "1. 指摘\nVERDICT: APPROVED" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(read(r.dir, "fake/claude.args").trim().split("\n"), [
    "-p", "--model", "opus", "--effort", "high", "--tools", "Read,Grep,Glob", "--restricted", "--strict-mcp-config",
    "--no-session-persistence",
  ]);
  const prompt = read(r.dir, "fake/claude.stdin");
  assert.match(prompt, /変更はできません/u);
  assert.match(prompt, /実現すること：Planの本文/u);
  assert.equal(readFileSync(r.out, "utf8"), "1. 指摘\nVERDICT: APPROVED\n");
  assert.match(r.log, /^plan-review reviewer: claude\nplan-review model: opus\nplan-review effort: high\n/u);
});

test("Claude のモデルと推論の強さは PLAN_REVIEW_CLAUDE_* で変わり、前の版の環境変数は渡さない", { skip }, () => {
  const r = review("claude", {
    env: { PLAN_REVIEW_CLAUDE_MODEL: "fable", PLAN_REVIEW_CLAUDE_EFFORT: "max", PLAN_REVIEW_MODEL: "old-model" },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const args = read(r.dir, "fake/claude.args");
  assert.match(args, /^--model\nfable\n--effort\nmax\n/mu);
  assert.doesNotMatch(args, /old-model/u);
});

test("Codex には、-s read-only と -o で呼び、PLAN_REVIEW_CODEX_* を渡す", { skip }, () => {
  const r = review("codex", { env: { PLAN_REVIEW_CODEX_MODEL: "m1", PLAN_REVIEW_CODEX_EFFORT: "xhigh", FAKE_OUTPUT: "VERDICT: REVISE" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(read(r.dir, "fake/codex.args").trim().split("\n"), [
    "exec", "-s", "read-only", "-m", "m1", "-c", "model_reasoning_effort=xhigh", "-o", "plan/.reviews/sample/r01_review.md.tmp", "-",
  ]);
  assert.equal(readFileSync(r.out, "utf8"), "VERDICT: REVISE");
  assert.match(r.stdout, /^VERDICT: REVISE\n=== 使ったモデル ===\nmodel: fake-codex-model$/mu, "応答の末尾に改行が無くても、見出しを次の行に書く");
  assert.match(r.log, /^plan-review reviewer: codex\nplan-review model: m1\nplan-review effort: xhigh\n/u);
});

test("Codex は、PLAN_REVIEW_CODEX_* が無ければ既定の gpt-6.1-sol と high を渡す", { skip }, () => {
  const r = review("codex", { env: { PLAN_REVIEW_CODEX_MODEL: "", PLAN_REVIEW_CODEX_EFFORT: "" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(read(r.dir, "fake/codex.args").trim().split("\n"), [
    "exec", "-s", "read-only", "-m", "gpt-6.1-sol", "-c", "model_reasoning_effort=high", "-o", "plan/.reviews/sample/r01_review.md.tmp", "-",
  ]);
  assert.match(r.log, /^plan-review reviewer: codex\nplan-review model: gpt-6\.1-sol\nplan-review effort: high\n/u);
});

test("Windows では、Codex のサンドボックスを unelevated にし、PLAN_REVIEW_CODEX_WINDOWS_SANDBOX で変えられる", { skip }, () => {
  const sandboxArgs = (r) => read(r.dir, "fake/codex.args").split("\n").filter((a) => a.startsWith("windows.sandbox="));
  let r = review("codex", { env: { OS: "Windows_NT" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(sandboxArgs(r), ['windows.sandbox="unelevated"']);
  assert.match(r.log, /^plan-review args: exec -s read-only -m gpt-6\.1-sol -c model_reasoning_effort=high -c windows\.sandbox="unelevated"$/mu);

  r = review("codex", { env: { FAKE_UNAME: "MINGW64_NT-10.0-26300" } });
  assert.deepEqual(sandboxArgs(r), ['windows.sandbox="unelevated"'], "OS が空でも uname で見分ける");

  r = review("codex", { env: { OS: "Windows_NT", PLAN_REVIEW_CODEX_WINDOWS_SANDBOX: "elevated" } });
  assert.deepEqual(sandboxArgs(r), ['windows.sandbox="elevated"']);

  r = review("codex", { env: { OS: "Windows_NT", PLAN_REVIEW_CODEX_WINDOWS_SANDBOX: "config" } });
  assert.deepEqual(sandboxArgs(r), [], "config のときは config.toml に従う");

  r = review("codex", { env: { PLAN_REVIEW_CODEX_WINDOWS_SANDBOX: "elevated" } });
  assert.deepEqual(sandboxArgs(r), [], "Windows でなければ渡さない");
});

// Windows で elevated のサンドボックスの準備に失敗したときの、codex の出力（利用者の実行ログから）。
const TOOL_FAILURE_LOG = [
  "exec",
  `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command 'rg -n "x" main.go' in C:\\work\\temoto`,
  " exited -1 in 0ms:",
  "Failed to create unified exec process: helper_unknown_error: setup refresh had errors",
  'ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(\\"Failed to create unified exec process: helper_unknown_error: setup refresh had errors\\")" }',
].join("\n");

test("Codex がコマンドを起動できなかった跡があれば、実行ログに印を書き、注意を出す", { skip }, () => {
  // claude が無いので、Claude に切り替えずに Codex の応答を残す（切り替えは別のテスト）。
  let r = review("codex", { commands: ["codex"], env: { OS: "Windows_NT", FAKE_STDERR: TOOL_FAILURE_LOG, FAKE_OUTPUT: "読めなかった。\nVERDICT: APPROVED" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(r.out), "応答は残す");
  assert.match(r.log, /^plan-review tool-failure: Failed to create unified exec process: helper_unknown_error: setup refresh had errors$/mu);
  assert.match(r.stdout, /注意: Codexがコマンドを起動できず、リポジトリを読めていません/u);
  assert.match(r.stdout, /PLAN_REVIEW_CODEX_WINDOWS_SANDBOX: （未設定。Windowsではunelevatedを使った）/u);

  r = review("codex", { commands: ["codex"], env: { FAKE_STDERR: TOOL_FAILURE_LOG.split("\n").at(-1) } });
  assert.match(r.log, /^plan-review tool-failure: ERROR codex_core::tools::router: error=exec_command failed/mu, "ERROR の行だけでも見つける");

  r = review("codex", {
    plan: "\n## 背景\n\nFailed to create unified exec process: helper_unknown_error\n",
    env: { FAKE_ECHO_PROMPT: "1", FAKE_STDERR: "exec\nrg -n x main.go\n succeeded in 10ms:" },
  });
  assert.match(r.log, /^Failed to create unified exec process/mu, "プロンプトの写しが実行ログにある");
  assert.doesNotMatch(r.log, /^plan-review tool-failure:/mu, "プロンプトの中のエラーの文面は跡とみなさない");
  assert.doesNotMatch(r.stdout, /注意: Codexがコマンドを起動できず/u);
});

// verdict を実行し、判定、次の行動、出力を返す。
function judge(files) {
  const dir = history([], files);
  const r = runScript(dir, ["verdict", "sample"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { ...r, verdict: r.stdout.match(/^判定: (\S+?)（/mu)?.[1], next: r.stdout.match(/^次の行動: (\S+)$/mu)?.[1] };
}
function verdict(response, log = "") {
  return judge({ "r01_review.log": log, ...(response === null ? {} : { "r01_review.md": response }) }).verdict;
}

test("判定は APPROVED、REVISE、UNVERIFIED を読み、実行ログに印があれば UNVERIFIED にする", { skip }, () => {
  assert.equal(verdict("指摘\nVERDICT: APPROVED\n\n補足\n"), "APPROVED");
  assert.equal(verdict("指摘\r\nVERDICT: REVISE\r\n"), "REVISE");
  assert.equal(verdict("読めなかった。\nVERDICT: UNVERIFIED\n"), "UNVERIFIED");
  assert.equal(verdict("VERDICT: APPROVED_UNKNOWN\n"), "UNKNOWN");
  assert.equal(verdict("指摘のみ\n"), "UNKNOWN");
  const marked = "plan-review reviewer: codex\n----\nplan-review tool-failure: Failed to create unified exec process: x\n";
  assert.equal(verdict("VERDICT: APPROVED\n", marked), "UNVERIFIED");
  assert.equal(verdict(null, marked), "UNKNOWN", "応答が無ければ UNKNOWN のまま");
});

test("レビューする側が0以外で終わると、応答を残さず、出力を実行ログに移す", { skip }, () => {
  for (const reviewer of ["claude", "codex"]) {
    // codex は、claude が無いとき（Claude に切り替えないとき）の動き。
    const r = review(reviewer, { commands: [reviewer], env: { FAKE_STATUS: "1", FAKE_OUTPUT: "You've hit your monthly spend limit" } });
    assert.ok(!existsSync(r.out), `${reviewer}: 失敗したのに応答が残った`);
    assert.ok(!existsSync(`${r.out}.tmp`), `${reviewer}: 一時ファイルが残った`);
    assert.match(r.log, /終了コード1。0以外で終わったか、応答が空のため、レビュー結果として扱わない）\nYou've hit your monthly spend limit/u, reviewer);
    assert.match(r.stdout, new RegExp(`${reviewer}が終了コード1で終わりました`, "u"));
  }
});

test("0で終わっても応答が空なら、応答を残さない", { skip }, () => {
  const r = review("claude", { env: { FAKE_EMPTY: "1" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(r.out), "空の応答が残った");
  assert.match(r.log, /終了コード0。0以外で終わったか、応答が空のため/u);
  assert.match(r.stdout, /応答がありません/u);
});

test("2回目以降は前の回の応答を添付し、rNN_review.md が無ければ前の版の rNN_codex.md を使う", { skip }, () => {
  let r = review("claude", { round: "02", files: { "r01_codex.md": "前の版の指摘\nVERDICT: REVISE\n" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(read(r.dir, "fake/claude.stdin"), /【前回のレビュー結果】\n前の版の指摘/u);

  r = review("claude", {
    round: "02",
    files: { "r01_codex.md": "前の版の指摘\n", "r01_review.md": "新しい名前の指摘\n" },
  });
  assert.match(read(r.dir, "fake/claude.stdin"), /【前回のレビュー結果】\n新しい名前の指摘/u);

  r = review("claude", { round: "03", files: { "r01_review.md": "1回目の指摘\n", "r02_before.md": "" } });
  assert.match(read(r.dir, "fake/claude.stdin"), /【前回のレビュー結果】\n1回目の指摘/u, "失敗した2回目を飛ばして1回目を添付する");

  r = review("claude");
  assert.doesNotMatch(read(r.dir, "fake/claude.stdin"), /【前回のレビュー結果】/u);
});

// Codex が使えなかったときの、Claude への切り替えと、その日の記録。
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

test("Codex が0以外で終わると、今日は使えないと記録し、同じ回のまま Claude でレビューし直し、Codex の実行ログを残す", { skip }, () => {
  const r = review("codex", { env: { FAKE_CODEX_STATUS: "1", FAKE_CODEX_OUTPUT: "You've hit your usage limit", FAKE_OUTPUT: "1. 指摘\nVERDICT: APPROVED" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(r.out, "utf8"), "1. 指摘\nVERDICT: APPROVED\n", "Claude の応答が残る");
  assert.match(r.stdout, /=== Codexが使えなかったので（終了コード1）、Claudeでレビューし直します（Codexの実行ログ: plan\/\.reviews\/sample\/r01_review\.codex\.log） ===/u);
  assert.match(r.stdout, /=== レビュー結果（r01、claude） ===/u);
  assert.match(r.log, /^plan-review reviewer: claude\n/u, "rNN_review.log は Claude の実行ログになる");
  assert.match(r.log, /^plan-review fallback: codexが使えなかった（終了コード1）ので、claudeでレビューし直した。/mu);
  const codexLog = read(r.dir, "plan/.reviews/sample/r01_review.codex.log");
  assert.match(codexLog, /^plan-review reviewer: codex\n/u);
  assert.match(codexLog, /You've hit your usage limit/u);
  assert.equal(read(r.dir, "cache/codex-unavailable"), `${today()}\t終了コード1\n`);
});

test("Codex がコマンドを起動できなかったときも、応答を採らずに Claude でレビューし直す", { skip }, () => {
  const r = review("codex", { env: { FAKE_STDERR: TOOL_FAILURE_LOG.split("\n").at(-1), FAKE_CODEX_OUTPUT: "読めなかった。\nVERDICT: APPROVED", FAKE_OUTPUT: "1. 指摘\nVERDICT: REVISE" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(r.out, "utf8"), "1. 指摘\nVERDICT: REVISE\n");
  assert.doesNotMatch(r.log, /^plan-review tool-failure:/mu, "Claude の実行ログには印を書かない（判定が UNVERIFIED にならない）");
  const codexLog = read(r.dir, "plan/.reviews/sample/r01_review.codex.log");
  assert.match(codexLog, /^plan-review tool-failure:/mu);
  assert.match(codexLog, /---- 応答（Codexがコマンドを起動できなかったため、レビュー結果として扱わない）\n読めなかった。/u);
  assert.match(read(r.dir, "cache/codex-unavailable"), /\tコマンドを起動できず、リポジトリを読めなかった\n$/u);
});

test("Codex が成功すれば切り替えず、記録も書かない", { skip }, () => {
  const r = review("codex", { env: { FAKE_OUTPUT: "VERDICT: APPROVED" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /Claudeでレビューし直します/u);
  assert.ok(!existsSync(join(r.dir, "cache", "codex-unavailable")));
  assert.ok(!existsSync(join(r.dir, "plan/.reviews/sample/r01_review.codex.log")));
});

test("auto は、今日 Codex が使えなかった記録があれば、Codex を呼ばずに Claude を選ぶ。日付が違えば記録を使わない", { skip }, () => {
  let r = choose("", { cache: `${today()}\t終了コード1\n` });
  assert.equal(r.reviewer, "claude");
  assert.match(r.stdout, /既定のauto（今日はcodexが使えなかった: 終了コード1。確かめ直すときは--recheckを付ける）/u);
  r = choose("", { cache: "2000-01-01\t終了コード1\n" });
  assert.equal(r.reviewer, "codex", "前の日の記録は使わない");
});

test("--recheck は記録を消して確かめ直し、明示した codex は記録があっても試す", { skip }, () => {
  let r = choose("--recheck 20250621_x", { cache: `${today()}\t終了コード1\n` });
  assert.equal(r.reviewer, "codex");
  assert.equal(r.planArg, "20250621_x", "--recheck を Plan の名前と取り違えない");
  assert.ok(!existsSync(join(r.dir, "cache", "codex-unavailable")), "記録を消していない");
  r = choose("--reviewer codex", { cache: `${today()}\t終了コード1\n` });
  assert.equal(r.reviewer, "codex");
  assert.match(r.stdout, /注意: 今日はcodexが使えなかった記録があります（終了コード1）。明示して選んだので試し/u);
});
// Copilot をレビューする側にする（--reviewer copilot）。
test("copilot は、引数か環境変数で明示したときだけ選び、auto では選ばない。copilot が無ければ中断する", { skip }, () => {
  let r = choose("--reviewer copilot 20250621_x", { commands: ["codex", "claude", "copilot"] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.reviewer, "copilot");
  r = choose("", { commands: ["codex", "claude", "copilot"], env: { PLAN_REVIEW_REVIEWER: "copilot" } });
  assert.equal(r.reviewer, "copilot");
  r = choose("", { commands: ["claude", "copilot"] });
  assert.equal(r.reviewer, "claude", "auto は copilot を選ばない");
  r = choose("--reviewer copilot", { commands: ["claude"] });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /copilotコマンドが見つかりません/u);
  r = choose("--reviewer gemini");
  assert.match(r.stdout, /codex、claude、copilot、autoのどれかにしてください/u);
});

test("Copilot には、プロンプトの写しのパスを -p で渡し、読むツールだけに絞り、実行のあとに写しを消す", { skip }, () => {
  const r = review("copilot", { commands: ["copilot", "claude"], env: { FAKE_OUTPUT: "1. 指摘\nVERDICT: APPROVED" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const args = read(r.dir, "fake/copilot.args").trim().split("\n");
  assert.equal(args[0], "-p");
  assert.equal(args[1], "次のファイルを読み、その指示に従ってください: plan/.reviews/sample/r01_prompt.copilot.md");
  for (const a of ["-s", "--no-custom-instructions", "--no-auto-update", "--disallow-temp-dir", "--disable-builtin-mcps"]) assert.ok(args.includes(a), a);
  assert.deepEqual(args.slice(args.indexOf("--available-tools"), args.indexOf("--available-tools") + 4), ["--available-tools", "view", "grep", "glob"]);
  assert.match(args.join(" "), /--deny-tool shell --deny-tool write/u);
  assert.ok(!args.includes("--model") && !args.includes("--reasoning-effort"), "環境変数が無ければ、モデルと推論の強さを渡さない");
  assert.match(read(r.dir, "fake/copilot.prompt"), /実現すること：Planの本文/u, "プロンプトの写しを読める");
  assert.ok(!existsSync(join(r.dir, "plan/.reviews/sample/r01_prompt.copilot.md")), "プロンプトの写しが残っている");
  assert.equal(readFileSync(r.out, "utf8"), "1. 指摘\nVERDICT: APPROVED\n");
  assert.match(r.stdout, /=== 使ったモデル ===\nmodel: fake-copilot-model\npremium requests: 1/u);
  assert.match(r.log, /^plan-review copilot model: fake-copilot-model$/mu);
  assert.match(r.log, /^plan-review copilot premium requests: 1$/mu);
});

test("Copilot のモデルと推論の強さは PLAN_REVIEW_COPILOT_* で渡す。利用量のファイルが無ければその旨を示す", { skip }, () => {
  const r = review("copilot", { commands: ["copilot", "claude"], env: { PLAN_REVIEW_COPILOT_MODEL: "claude-sonnet-5.5", PLAN_REVIEW_COPILOT_EFFORT: "high", FAKE_COPILOT_NO_USAGE: "1" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const args = read(r.dir, "fake/copilot.args");
  assert.match(args, /^--model\nclaude-sonnet-5\.5\n--reasoning-effort\nhigh$/mu);
  assert.match(r.stdout, /（利用量のファイルがありません: plan\/\.reviews\/sample\/r01_usage\.copilot\.json）/u);
});

test("Copilot が失敗すると、同じ回のまま Claude でレビューし直し、Copilot の実行ログを残し、Codex の記録は書かない", { skip }, () => {
  const r = review("copilot", { commands: ["copilot", "claude"], env: { FAKE_COPILOT_STATUS: "1", FAKE_COPILOT_OUTPUT: "Model is not available", FAKE_OUTPUT: "1. 指摘\nVERDICT: REVISE" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(r.out, "utf8"), "1. 指摘\nVERDICT: REVISE\n");
  assert.match(r.stdout, /=== Copilotが使えなかったので（終了コード1）、Claudeでレビューし直します（Copilotの実行ログ: plan\/\.reviews\/sample\/r01_review\.copilot\.log） ===/u);
  assert.match(r.stdout, /PLAN_REVIEW_COPILOT_MODEL : （未設定。Copilotの自動の選択）/u);
  assert.doesNotMatch(r.stdout, /今日はCodexが使えないと記録しました/u);
  assert.match(r.log, /^plan-review fallback: copilotが使えなかった（終了コード1）ので、claudeでレビューし直した。copilotの実行ログ: /mu);
  assert.match(read(r.dir, "plan/.reviews/sample/r01_review.copilot.log"), /Model is not available/u);
  assert.ok(!existsSync(join(r.dir, "cache", "codex-unavailable")), "Copilot の失敗で Codex の記録を書いた");
});

test("claude が無ければ、Copilot が失敗しても切り替えずに注意を出す", { skip }, () => {
  const r = review("copilot", { commands: ["copilot"], env: { FAKE_COPILOT_STATUS: "1" } });
  assert.match(r.stdout, /注意: Copilotが使えませんでした（終了コード1）。claudeコマンドが見つからないので/u);
  assert.match(r.stdout, /copilotが終了コード1で終わりました/u);
  assert.ok(!existsSync(r.out));
});
// 回の番号。
const rounds = (dir) => readdirSync(join(dir, REVIEW_DIR)).filter((n) => n.endsWith("_before.md")).sort();

test("回の番号は、最も大きい番号に1を足す。途中が欠けていても、既にある回と重ならない", { skip }, () => {
  for (const [files, round] of [
    [{}, "01"],
    [{ "r01_before.md": "1", "r02_before.md": "2" }, "03"],
    [{ "r01_before.md": "1", "r03_before.md": "3", "r03_review.log": "前のログ" }, "04"],
    [{ "r09_before.md": "9" }, "10"],
    [{ "r01_codex.md": "前のバージョンの応答", "r02_codex.md": "前のバージョンの応答" }, "03"],
    [{ "r01_before.md": "1", "r02_review.log": "ログだけの回" }, "03"],
  ]) {
    const r = review("claude", { round, files });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`^今回の回: r${round}（`, "mu"));
    assert.equal(read(r.dir, `${REVIEW_DIR}/r${round}_before.md`), read(r.dir, "plan/sample.md"));
    for (const [name, text] of Object.entries(files)) assert.equal(read(r.dir, `${REVIEW_DIR}/${name}`), text, `${name} が変わった`);
  }
  const dir = history(["claude"], { "r99_before.md": "" });
  const r = runScript(dir, ["run", "sample", "--reviewer", "claude"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /回の番号が99に達しています/u);
});

test("失敗した回のあとに run を実行すると、新しい回になり、前のログが残る", { skip }, () => {
  const dir = history(["claude"]);
  let r = runScript(dir, ["run", "sample"], { env: { FAKE_STATUS: "1", FAKE_OUTPUT: "limit" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^次の行動: ask-unknown$/mu);
  const log = read(dir, `${REVIEW_DIR}/r01_review.log`);
  r = runScript(dir, ["run", "sample"], { env: { FAKE_OUTPUT: "VERDICT: APPROVED" } });
  assert.match(r.stdout, /^次の行動: finish$/mu);
  assert.deepEqual(rounds(dir), ["r01_before.md", "r02_before.md"]);
  assert.equal(read(dir, `${REVIEW_DIR}/r01_review.log`), log);
});

test("2回目の run は、auto なら使えなかった記録に従って Claude を選び、codex を明示していればもう一度試す", { skip }, () => {
  const env = { FAKE_CODEX_STATUS: "1", FAKE_OUTPUT: "VERDICT: REVISE" };
  for (const [args, second] of [[[], "claude"], [["--reviewer", "codex"], "codex"]]) {
    const dir = history(["codex", "claude"]);
    let r = runScript(dir, ["run", "sample", ...args], { env });
    assert.match(r.stdout, /^レビューする側: codex（/mu);
    assert.equal(/ --reviewer codex$/mu.test(r.stdout), args.length > 0, "明示した側だけを次のコマンドに引き継ぐ");
    r = runScript(dir, ["run", "sample", ...args], { env });
    assert.match(r.stdout, new RegExp(`^レビューする側: ${second}（`, "mu"));
  }
});

test("必須の節が無い Plan では、run はレビューする側を呼ばず、回も作らない", { skip }, () => {
  const dir = workspace(["codex", "claude"]);
  mkdirSync(join(dir, "plan"));
  writeFileSync(join(dir, "plan", "sample.md"), "# sample\n\n## 外部との入出力\n");
  const r = runScript(dir, ["run", "sample"], { env: { FAKE_GIT_INSIDE: "128" } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /必須の節の「実現すること・しないこと」がありません/u);
  assert.deepEqual(readdirSync(join(dir, "fake")), [], "CLI か git を呼んだ");
  assert.ok(!existsSync(join(dir, REVIEW_DIR)));
});

// 次の行動。
const triage = (answer) => `# r01 指摘の仕分け\n\n## 足した仕組み\n\n- ロックのファイル\n\n## 削った仕組み\n\n- 再試行\n\n## 集計\n\n- 足した仕組みの数：1\n${answer}`;
const TALLY = "- 「重大」の指摘が、どれも直前の修正で足した仕組みの細部か：";
const REVISE = "1. 指摘\nVERDICT: REVISE\n";

test("次の行動は、判定、応答のあった回の数、前回の仕分けの集計から決まる", { skip }, () => {
  const next = (files) => judge(files).next;
  assert.equal(next({ "r01_review.md": "VERDICT: APPROVED\n" }), "finish");
  assert.equal(next({ "r01_review.md": "VERDICT: UNVERIFIED\n" }), "ask-unverified");
  assert.equal(next({ "r01_review.log": "失敗" }), "ask-unknown");
  assert.equal(next({ "r01_review.md": REVISE }), "triage", "1回目");
  assert.equal(next({ "r01_review.md": REVISE, "r02_review.md": REVISE }), "triage", "前回の仕分けが無い");

  // 3回目以降は、集計より先に当てはめる。失敗した回は数えない。
  const three = { "r01_codex.md": REVISE, "r02_review.md": REVISE, "r02_triage.md": triage(`${TALLY}はい\n`), "r03_review.md": REVISE };
  assert.equal(next(three), "ask-limit");
  assert.equal(next({ ...three, "r03_review.md": "VERDICT: APPROVED\n" }), "finish", "3回目でも APPROVED なら終える");
  assert.equal(next({ "r01_review.md": REVISE, "r02_before.md": "", "r03_review.md": REVISE }), "triage");
});

test("前回の仕分けの集計は、注記が付いていても読み、読み取れなければ Claude に判断させる", { skip }, () => {
  const second = (text) => judge({ "r01_review.md": REVISE, "r01_triage.md": text, "r02_review.md": REVISE });
  assert.equal(second(triage(`${TALLY}はい\n`)).next, "judge-convergence");
  assert.equal(second(triage(`${TALLY}はい（2件とも）\r\n`)).next, "judge-convergence");
  assert.equal(second(triage(`${TALLY}いいえ\n`)).next, "triage");
  assert.equal(second(triage(`${TALLY}いいえ（1回目のため）\n`)).next, "triage");
  for (const answer of [`${TALLY}<はい／いいえ>\n`, `${TALLY}はい／いいえ\n`, `${TALLY}\n`, ""]) {
    const r = second(triage(answer));
    assert.equal(r.next, "judge-convergence", answer);
    assert.match(r.stdout, /集計を読み取れません/u);
  }
  const yes = second(triage(`${TALLY}はい\n`)).stdout;
  assert.match(yes, /--- 前回足した仕組み ---\n\n- ロックのファイル\n/u);
  assert.doesNotMatch(yes, /再試行|集計を読み取れません/u);

  // 失敗した2回目をはさんでも、1回目の仕分けを読む。
  const skipped = judge({ "r01_review.md": REVISE, "r01_triage.md": triage(`${TALLY}はい\n`), "r02_before.md": "", "r03_review.md": REVISE });
  assert.equal(skipped.next, "judge-convergence");
});

test("finish は、差分と最後の回のファイルを示し、code があればエディタで開く", { skip }, () => {
  const files = { "r01_before.md": "# 最初\n", "r01_review.md": REVISE, "r02_before.md": "# 途中\n", "r02_review.md": "VERDICT: APPROVED\n", "r02_review.log": "plan-review reviewer: codex\nplan-review model: m1\nplan-review effort: high\n----\nmodel: used\nreasoning effort: high\n" };
  let dir = history(["code"], files);
  let r = runScript(dir, ["finish", "sample"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /=== 差分（r02_before → 今のPlan） ===\n1c1/u);
  assert.match(r.stdout, /^レビューする側  : codex$/mu);
  assert.match(r.stdout, /^指定した model: m1$/mu);
  assert.match(r.stdout, /^Codexが使った model: used$/mu);
  assert.equal(read(dir, "fake/code.calls"), `-r ${REVIEW_DIR}/r02_review.md\n--diff ${REVIEW_DIR}/r01_before.md plan/sample.md\n`);

  // code が無く、Plan を変えていないとき。
  dir = history([], files);
  writeFileSync(join(dir, REVIEW_DIR, "r02_before.md"), read(dir, "plan/sample.md"));
  r = runScript(dir, ["finish", "sample"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /差は無い/u);

  r = runScript(history([]), ["finish", "sample"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /レビューの履歴がありません/u);
});

test("Plan を指定しなければ最も新しいものを選び、候補の数を示す。無ければ中断する", { skip }, () => {
  let r = choose("--reviewer claude", { plans: ["20250621_a.md", "20250622_b.md", "memo.md"] });
  assert.match(r.stdout, /^Plan: plan\/2025062\d_[ab]\.md（最も新しいもの。候補は2件）$/mu);
  assert.match(r.next, / run 'plan\/2025062\d_[ab]\.md' --reviewer claude$/u);
  r = choose("plan/20250621_x.md");
  assert.equal(r.planArg, "20250621_x");
  assert.doesNotMatch(r.next, /--reviewer/u, "指定していない側を次のコマンドに書かない");
  r = choose("", { plans: ["memo.md"] });
  assert.equal(r.status, 1);
  r = choose("20250101_none");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Planが見つかりません: plan\/20250101_none\.md/u);
  r = runScript(workspace(["claude"]), ["prepare", ""]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /plan\/ディレクトリが見つかりません/u);
});

test("空白、日本語、引用符を含む Plan の名前と、空白を含む Skill のディレクトリでも、示したコマンドをそのまま実行できる", { skip }, () => {
  const dir = workspace(["claude"]);
  const skill = join(dir, "my skills", "plan-review");
  mkdirSync(skill, { recursive: true });
  const script = join(skill, "plan_review.sh");
  copyFileSync(SCRIPT, script);
  mkdirSync(join(dir, "plan"));
  const name = "20250621_計画 it's $(touch pwned)";
  writeFileSync(join(dir, "plan", `${name}.md`), `# x\n${SECTIONS}`);
  let r = runScript(dir, ["prepare", ""], { script });
  const next = r.stdout.match(/^次のコマンド: (.+)$/mu)?.[1];
  assert.ok(next, r.stdout + r.stderr);
  const file = join(dir, "run.sh");
  writeFileSync(file, readFileSync(file, "utf8").replace(/^bash .+$/mu, () => next));
  r = spawnSync(BASH, ["run.sh"], { cwd: dir, encoding: "utf8", env: { ...process.env, PLAN_REVIEW_CACHE_DIR: join(dir, "cache") } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(join(dir, "plan", ".reviews", name, "r01_review.md")));
  assert.ok(!existsSync(join(dir, "pwned")), "Plan の名前がシェルで展開された");
});

test("呼び出し方の誤りは終了コード2、使えない値は1で終わる", { skip }, () => {
  const dir = history(["claude"]);
  for (const args of [[], ["unknown"], ["run"], ["run", "sample", "--unknown"], ["run", "sample", "other"], ["prepare", "a", "b"]]) {
    const r = runScript(dir, args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /plan_review\.sh prepare/u);
  }
  for (const args of [["run", "sample", "--reviewer"], ["run", "sample", "--reviewer="], ["verdict", "sample", "--reviewer", "gemini"]]) {
    assert.equal(runScript(dir, args).status, 1, args.join(" "));
  }
});

test("SKILL.md に書いたサブコマンドと次の行動が、スクリプトにある", () => {
  const skill = readFileSync(join(ROOT, "plan-review", "SKILL.md"), "utf8");
  const script = readFileSync(SCRIPT, "utf8");
  const commands = [...skill.matchAll(/plan_review\.sh" (\w+)/gu)].map((m) => m[1]);
  assert.deepEqual([...new Set(commands)].sort(), ["finish", "prepare", "run", "verdict"]);
  for (const c of commands) assert.match(script, new RegExp(`^cmd_${c}\\(\\) \\{$`, "mu"));

  const written = [...skill.matchAll(/^\| `([a-z-]+)` \|/gmu)].map((m) => m[1]).sort();
  const actions = [...script.matchAll(/NEXT="([a-z-]+)"/gu)].map((m) => m[1]);
  assert.deepEqual(written, [...new Set(actions)].sort());
});
