// plan-dispatch/scripts/team_file.mjs（チームのファイルの読み書きと判定の共有のモジュール）の動作確認。
// node --test tests/*.test.mjs で実行する。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  activeTasksOf,
  choiceTarget,
  compactTimes,
  currentSessionId,
  isFreeWorker,
  rankWorkers,
  asksOf,
  changedPaths,
  copilotLegend,
  covers,
  editablePaths,
  formatId,
  formatWorkerId,
  freeWorkerIds,
  isActiveTask,
  isOpenAsk,
  listReports,
  nextNumber,
  overlaps,
  pathsOfBullet,
  prFiles,
  prState,
  readPaths,
  readTeam,
  readTodo,
  retryTransient,
  todoPath,
  summaryLines,
  taskRef,
  tasksOf,
  withLock,
  workerLabel,
  writeJsonAtomic,
} from "../plan-dispatch/scripts/team_file.mjs";

const MODULE = join(dirname(fileURLToPath(import.meta.url)), "..", "plan-dispatch", "scripts", "team_file.mjs");
const temp = () => mkdtempSync(join(tmpdir(), "plan-dispatch-team-file-"));

// 報告の書き方の決まりの例。mod の register.tsx の書き方も、同じ例で同じ結果になる（段3でそろえる）。
const TEAM = {
  workers: [
    { id: "WA01", session: "WA01", status: "working", task: "T01" },
    { id: "WA02", session: "skills-35", status: "gone", task: "T02" },
    { id: "WA03", session: "copilot", status: "idle", task: "" },
    { id: "WA05", session: "copilot", status: "gone", task: "T05" },
  ],
  tasks: [
    { id: "T01", status: "assigned", worker: "WA01" },
    { id: "T02", status: "assigned", worker: "WA02" },
    { id: "T03", status: "pending", worker: null },
    { id: "T04", status: "blocked", worker: "WA09" },
    { id: "T05", status: "assigned", worker: "WA05" },
    { id: "T06", status: "done", worker: "WA01" },
    { id: "T07", status: "blocked", worker: "WA03", closed: true },
  ],
};

test("ワーカー名の書き方：ワーカーID、未割り当て、いなくなった、Copilot、要再接続、記録に無いワーカー", () => {
  assert.deepEqual(
    tasksOf(TEAM).map((t) => taskRef(TEAM, t)),
    ["T01（WA01）", "T02（WA02、いなくなった）", "T03（未割り当て）", "T04（WA09、記録に無いワーカー）", "T05（Copilot、要再接続）", "T06（WA01）", "T07（Copilot）"],
  );
  // セッション名（skills-35）ではなく、ワーカーIDを使う。
  assert.equal(workerLabel(TEAM, "WA02"), "WA02、いなくなった");
  assert.equal(workerLabel(TEAM, ""), "未割り当て");
  assert.equal(taskRef(TEAM, "T01"), "T01（WA01）");
  assert.equal(taskRef(TEAM, "T99"), "T99（未割り当て）");
  assert.equal(copilotLegend(TEAM), "Copilot：WA03、WA05");
  assert.equal(copilotLegend({ workers: [{ id: "WA01", session: "WA01" }] }), null);
});

test("担当中のタスクは、worker があり assigned か blocked で、closed でないもの", () => {
  assert.deepEqual(tasksOf(TEAM).filter(isActiveTask).map((t) => t.id), ["T01", "T02", "T04", "T05"]);
  assert.deepEqual(activeTasksOf(TEAM, "WA03").map((t) => t.id), [], "closed のタスクは数えない");
  assert.deepEqual(activeTasksOf(TEAM, "WA01").map((t) => t.id), ["T01"]);
});

test("答えを待っている事項は、答えが空で、保留にしていないもの。asks の無い team.json は空として読む", () => {
  const asks = asksOf({ asks: [{ id: "Q01" }, { id: "Q02", answer: "" }, { id: "Q03", answer: "A" }, { id: "Q04", heldAs: "H01" }, null, { text: "id が無い" }] });
  assert.deepEqual(asks.filter(isOpenAsk).map((a) => a.id), ["Q01", "Q02"]);
  assert.deepEqual(asksOf({}), []);
  assert.deepEqual(tasksOf({ tasks: "壊れている" }), []);
});

test("結果の節の要約は、雛形の括弧の文と箇条書きの記号だけの行を数えない", () => {
  assert.deepEqual(summaryLines("## 結果\n\n（ワーカーが…）\n\n### 要約\n\n（ワーカーが…）\n- \n\n### 変えたファイル\n\n- a.md\n"), []);
  assert.deepEqual(summaryLines("# T\r\n\r\n## 結果\r\n\r\n### 要約\r\n\r\n直した。\r\n- 2行目\r\n\r\n### 変えたファイル\r\n"), ["直した。", "2行目"]);
});

test("team.json は書き換えずに読み、知らないキーも残す。読めなければ、パスを含む例外を投げる", () => {
  const root = temp();
  const dir = join(root, "plan", ".dispatch", "T1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "team.json"), JSON.stringify({ version: 1, extra: { a: 1 } }));
  assert.deepEqual(readTeam(root, "T1"), { version: 1, extra: { a: 1 } });
  writeFileSync(join(dir, "team.json"), "{書きかけ");
  assert.throws(() => readTeam(root, "T1"), /team\.json を読めない/u);
  writeFileSync(join(dir, "team.json"), "[]");
  assert.throws(() => readTeam(root, "T1"), /オブジェクトでない/u);
  rmSync(root, { recursive: true, force: true });
});

test("todo.json が無ければ空の雛形、読めなければ例外。保留から入った ToDo の from と fromTeam と知らないキーを残す", () => {
  const root = temp();
  assert.equal(todoPath(root), join(root, "plan", ".dispatch", "todo.json"));
  // 雛形は、Skill の assets/todo.json と同じ形にする。
  const template = JSON.parse(readFileSync(join(dirname(MODULE), "..", "assets", "todo.json"), "utf8"));
  assert.deepEqual(readTodo(root), template);
  mkdirSync(join(root, "plan", ".dispatch"), { recursive: true });
  const held = { id: "TD08", title: "保留した確認", from: "Q03", fromTeam: "202611290003", extra: { a: 1 } };
  const plain = { id: "TD09", title: "今は割り当てない作業" };
  writeFileSync(todoPath(root), JSON.stringify({ version: 1, todos: [held, { title: "id が無い" }, null, plain], updatedAt: "2026-12-07T00:00:00Z", other: 1 }));
  const todo = readTodo(root);
  assert.deepEqual(todo.todos, [held, plain], "id の無い項目は無いものとし、項目は書き換えない");
  assert.equal(todo.other, 1, "知らないキーを残す");
  writeFileSync(todoPath(root), JSON.stringify({ version: 1 }));
  assert.deepEqual(readTodo(root).todos, [], "todos が無ければ空として読む");
  writeFileSync(todoPath(root), "{");
  assert.throws(() => readTodo(root), /todo\.json を読めない/u);
  rmSync(root, { recursive: true, force: true });
});

test("報告のファイルを、受け取った順に、名前から対象と種類を読み取って返す", () => {
  const root = temp();
  const dir = join(root, "plan", ".dispatch", "T1", "reports");
  assert.deepEqual(listReports(root, "T1"), [], "reports/ が無ければ空");
  mkdirSync(join(dir, "done"), { recursive: true });
  writeFileSync(join(dir, "20261207T2-WA02-join.json"), "{");
  writeFileSync(join(dir, "20261207T1-T01-blocked.json"), JSON.stringify({ word: "判断に迷う", from: "WA01" }));
  writeFileSync(join(dir, "20261207T3-T01-stop.json"), "{}");
  writeFileSync(join(dir, "done", "20261207T0-T01-done.json"), "{}");
  assert.deepEqual(listReports(root, "T1"), [
    { name: "20261207T1-T01-blocked.json", receivedAt: "20261207T1", target: "T01", kind: "blocked", word: "判断に迷う", from: "WA01" },
    { name: "20261207T2-WA02-join.json", receivedAt: "20261207T2", target: "WA02", kind: "join", word: "", from: "" },
  ]);
  rmSync(root, { recursive: true, force: true });
});

test("書き出しは一時ファイルからのリネームで、一時ファイルを残さない", () => {
  const root = temp();
  const path = join(root, "team.json");
  writeJsonAtomic(path, { version: 1, tasks: [] });
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: 1, tasks: [] });
  writeJsonAtomic(path, { version: 1, tasks: [{ id: "T01" }] });
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).tasks, [{ id: "T01" }]);
  assert.deepEqual(readdirSync(root), ["team.json"]);
  rmSync(root, { recursive: true, force: true });
});

test("ロックは使い終えたら外し、例外でも外す。新しいロックは待ってから諦め、古いロックは消して取る", () => {
  const root = temp();
  const path = join(root, "team.json");
  assert.equal(withLock(path, () => 42), 42);
  assert.equal(existsSync(`${path}.lock`), false);
  assert.throws(() => withLock(path, () => { throw new Error("失敗"); }), /失敗/u);
  assert.equal(existsSync(`${path}.lock`), false);

  writeFileSync(`${path}.lock`, "{}");
  const started = Date.now();
  assert.throws(() => withLock(path, () => 1, { waitMs: 200 }), /team\.json\.lock を取れない/u);
  assert.ok(Date.now() - started >= 200, "待たずに諦めた");

  const old = new Date(Date.now() - 60 * 1000);
  utimesSync(`${path}.lock`, old, old);
  assert.equal(withLock(path, () => "取れた"), "取れた");
  assert.equal(existsSync(`${path}.lock`), false);
  rmSync(root, { recursive: true, force: true });
});

// Windows で、外している途中のロックを開いたときの EPERM を、偶然の競合に頼らずに起こす。
const transient = (code) => Object.assign(new Error(`${code}: operation not permitted`), { code });

test("ロックの取得が一時的な EPERM、EBUSY、EACCES で失敗しても、待って取り直す。続けば期限で終わり、元のエラーを示す", () => {
  const root = temp();
  const path = join(root, "team.json");
  for (const code of ["EPERM", "EBUSY", "EACCES"]) {
    let calls = 0;
    const openLock = (p) => {
      calls += 1;
      if (calls <= 2) throw transient(code);
      return openSync(p, "wx");
    };
    assert.equal(withLock(path, () => "取れた", { openLock }), "取れた", code);
    assert.equal(calls, 3, code);
    assert.equal(existsSync(`${path}.lock`), false, code);
  }
  const started = Date.now();
  assert.throws(() => withLock(path, () => 1, { waitMs: 200, openLock: () => { throw transient("EPERM"); } }), /team\.json\.lock を取れない（200ミリ秒待った。最後のエラー: EPERM: EPERM: operation not permitted）/u);
  assert.ok(Date.now() - started >= 200, "待たずに諦めた");
  // 一時的でないエラーは、待たずに投げる。
  assert.throws(() => withLock(path, () => 1, { openLock: () => { throw transient("ENOENT"); } }), /ENOENT/u);
  rmSync(root, { recursive: true, force: true });
});

test("ロックを外すのが一時的なエラーで失敗しても取り直し、外せなくても fn の結果を返す", () => {
  const root = temp();
  const path = join(root, "team.json");
  let calls = 0;
  const removeLock = (p) => {
    calls += 1;
    if (calls === 1) throw transient("EBUSY");
    rmSync(p, { force: true });
  };
  assert.equal(withLock(path, () => 7, { removeLock }), 7);
  assert.equal(calls, 2);
  assert.equal(existsSync(`${path}.lock`), false);
  // 外せないまま。ロックは残り、古くなれば次の取得で消される。
  const write = process.stderr.write;
  let warned = "";
  process.stderr.write = (s) => ((warned += s), true);
  try {
    assert.equal(withLock(path, () => 8, { removeLock: () => { throw transient("EPERM"); } }), 8);
  } finally {
    process.stderr.write = write;
  }
  assert.match(warned, /team\.json\.lock を外せなかった（EPERM/u);
  assert.equal(existsSync(`${path}.lock`), true);
  rmSync(root, { recursive: true, force: true });
});

test("retryTransient：一時的なエラーは回数まで試し、ほかのエラーはすぐに投げる", () => {
  let n = 0;
  assert.equal(retryTransient(() => { if (++n < 3) throw transient("EPERM"); return "ok"; }, { waitMs: 1 }), "ok");
  assert.equal(n, 3);
  n = 0;
  assert.throws(() => retryTransient(() => { n += 1; throw transient("EBUSY"); }, { tries: 4, waitMs: 1 }), /EBUSY/u);
  assert.equal(n, 4);
  n = 0;
  assert.throws(() => retryTransient(() => { n += 1; throw transient("ENOENT"); }, { waitMs: 1 }), /ENOENT/u);
  assert.equal(n, 1);
});

test("2つのプロセスが同時にロックを取って書いても、両方の変更が残る", async () => {
  const root = temp();
  const path = join(root, "team.json");
  writeJsonAtomic(path, { count: 0, by: [] });
  const child = (name) =>
    new Promise((resolve, reject) => {
      const code =
        `const m = await import(${JSON.stringify(pathToFileURL(MODULE).href)});\n` +
        `const fs = await import("node:fs");\n` +
        `for (let i = 0; i < 20; i++) m.withLock(${JSON.stringify(path)}, () => {\n` +
        `  const d = JSON.parse(fs.readFileSync(${JSON.stringify(path)}, "utf8"));\n` +
        `  d.count += 1; d.by.push(${JSON.stringify(name)});\n` +
        `  m.writeJsonAtomic(${JSON.stringify(path)}, d);\n` +
        `});\n`;
      const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      p.stderr.on("data", (d) => (err += d));
      p.on("exit", (c) => (c === 0 ? resolve() : reject(new Error(err))));
    });
  await Promise.all([child("a"), child("b")]);
  const d = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(d.count, 40);
  assert.equal(d.by.filter((x) => x === "a").length, 20);
  assert.equal(existsSync(`${path}.lock`), false);
  rmSync(root, { recursive: true, force: true });
});

test("pathsOfBullet：1行の複数のファイル、括弧の注記、コマンド、インラインコードの無い行からパスを取り出す", () => {
  const cases = [
    ["`src/a.mjs`、`src/b.mjs`", ["src/a.mjs", "src/b.mjs"]],
    ["`plugin.json`（`0.5.6`から`0.5.7`に、`old/x.json`は消した）", ["plugin.json"]],
    ["`plugin.json`の`version`を`0.5.8`にした", ["plugin.json"]],
    ["`src/a.mjs`（入れ子（`b.mjs`）の注記、`c.mjs`）と`src/d.mjs`", ["src/a.mjs", "src/d.mjs"]],
    ["`app/(group)/page.tsx`", ["app/(group)/page.tsx"]],
    ["`node scripts/sync-skills.mjs`で生成した`README.md`", ["README.md"]],
    ["`C:/My Work/repo/src/a.mjs`", ["C:/My Work/repo/src/a.mjs"]],
    ["README.md、docs/design.md（1節）, src/x.mjs", ["README.md", "docs/design.md", "src/x.mjs"]],
    ["生成し直すファイル（`README.md`、`npm run build`）", ["README.md"]],
    ["`src/*.mjs`", []],
    ["このタスクのファイルの結果の節", []],
  ];
  for (const [line, want] of cases) assert.deepEqual(pathsOfBullet(line), want, line);
});

test("readPaths：ルートからの相対パスにそろえ、「なし」、雛形の行、読み取れない行、ルートの外を分ける", () => {
  const root = temp();
  const slash = (p) => p.replace(/\\/gu, "/");
  const r = readPaths(root, [`\`${join(root, "src", "a.mjs")}\``, "`src/a.mjs`", "なし（調査だけ）", "（ワーカーが、1行に1つずつ書く）", "一時的なフォルダー", `\`${slash(join(root, "..", "outside.txt"))}\``, `\`${slash(root)}/\``]);
  assert.deepEqual(r, { paths: ["src/a.mjs", slash(join(root, "..", "outside.txt")), "."], unparsed: ["一時的なフォルダー"], none: true });
  const md = "## 編集してよいファイル\n\n- `src/`\n\n## 結果\n\n### 変えたファイル\n\n- `src/a.mjs`\n- 不明\n";
  assert.deepEqual(editablePaths(root, md).paths, ["src"]);
  assert.deepEqual(changedPaths(root, md), { paths: ["src/a.mjs"], unparsed: ["不明"], none: false });
  rmSync(root, { recursive: true, force: true });
});

test("covers と overlaps：同じパスか、その下。大文字と小文字は Windows だけ区別しない", () => {
  assert.equal(covers("src/", "src/a.mjs"), true);
  assert.equal(covers("src", "src2/a.mjs"), false);
  assert.equal(covers("src/a.mjs", "src"), false);
  assert.equal(overlaps("src/a.mjs", "src"), true);
  assert.equal(covers(".", "src/a.mjs"), true);
  assert.equal(covers("SRC", "src/a.mjs"), process.platform === "win32");
});

test("nextNumber と formatId：最大の番号の次を、2桁か3桁で書く", () => {
  assert.equal(nextNumber(["T01", "T09", "TD03", "x"], "T"), 10);
  assert.equal(nextNumber([], "WA"), 1);
  assert.equal(formatId("T", 7, ["T01"]), "T07");
  assert.equal(formatId("T", 100, ["T99"]), "T100");
  assert.equal(formatId("T", 7, ["T001"]), "T007", "3桁のIDがあれば3桁にそろえる");
});

test("freeWorkerIds：gone のワーカーのIDを小さい順に使い直し、足りなければ最大の番号の次から振る。Copilot と except は使わない", () => {
  const team = {
    teamLetter: "B",
    workers: [
      { id: "WB01", status: "idle" },
      { id: "WB04", status: "gone", session: "s4" },
      { id: "WB02", status: "gone", session: "s2" },
      { id: "WB05", status: "gone", session: "copilot" },
    ],
  };
  assert.deepEqual(freeWorkerIds(team, 4), ["WB02", "WB04", "WB06", "WB07"]);
  assert.deepEqual(freeWorkerIds(team, 3, ["WB02", "WB06"]), ["WB04", "WB07", "WB08"]);
  assert.deepEqual(freeWorkerIds({ workers: [] }, 1), ["WA01"], "teamLetter が無ければ A");
  assert.deepEqual(freeWorkerIds(team, 0), []);
  // 上限が100以上なら、新しく振るIDを3桁にする。使い直す gone のIDは書き換えない。
  assert.deepEqual(freeWorkerIds({ ...team, maxAgents: 100 }, 4), ["WB02", "WB04", "WB006", "WB007"]);
});

test("formatWorkerId：上限（maxAgents）が100以上なら3桁、99以下か無ければ formatId と同じ", () => {
  assert.equal(formatWorkerId({ maxAgents: 100 }, "WA", 3, ["WA01"]), "WA003");
  assert.equal(formatWorkerId({ maxAgents: 1000 }, "WA", 1234, []), "WA1234");
  assert.equal(formatWorkerId({ maxAgents: 99 }, "WA", 3, ["WA01"]), "WA03");
  assert.equal(formatWorkerId({}, "WA", 3, ["WA01"]), "WA03");
  assert.equal(formatWorkerId({ maxAgents: 10 }, "WA", 100, ["WA99"]), "WA100");
});

test("prState と prFiles：gh pr view の結果を読み、読めなければ null", () => {
  const dir = temp();
  const gh = join(dir, "gh.mjs");
  writeFileSync(gh, [
    "const [, , , , n, , field] = process.argv;",
    "if (n !== '7') process.exit(1);",
    "console.log(JSON.stringify(field === 'state' ? { state: 'MERGED' } : { files: [{ path: 'a.md' }, { path: 'src/b.mjs' }, {}] }));",
  ].join("\n"));
  const before = process.env.PLAN_DISPATCH_GH;
  process.env.PLAN_DISPATCH_GH = gh;
  try {
    assert.equal(prState(7), "MERGED");
    assert.deepEqual(prFiles(7, dir), ["a.md", "src/b.mjs"]);
    assert.equal(prState(8), null);
    assert.equal(prFiles(8), null);
  } finally {
    if (before === undefined) delete process.env.PLAN_DISPATCH_GH;
    else process.env.PLAN_DISPATCH_GH = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- ワーカーの選択 ----

// ルートに、チームのタスクのファイルを書く。files は { タスクID: { edit, changed, plan } }。
function choiceRoot(files) {
  const root = temp();
  const dir = join(root, "plan", ".dispatch", "TC", "tasks");
  mkdirSync(dir, { recursive: true });
  for (const [id, f] of Object.entries(files)) {
    const lines = [`# ${id}：題名`, "", "## 目的", "", f.plan ? `plan/${f.plan}.md のとおりに実装する。` : "作業する。", "", "## 編集してよいファイル", "", ...(f.edit ?? []).map((x) => `- \`${x}\``), "", "## 結果", "", "### 要約", "", "済んだ。", "", "### 変えたファイル", "", ...(f.changed ?? []).map((x) => `- ${x}`), ""];
    writeFileSync(join(dir, `${id}.md`), lines.join("\n"));
  }
  return root;
}
const noCompact = () => [];

test("rankWorkers：同じセッションが終えたタスクとの関係の重み（dependsOn 4、chain 3、ファイル 2、Plan 1）の最大で並べる", () => {
  const root = choiceRoot({
    T01: { edit: ["src/a.mjs"], changed: ["src/a.mjs"] },
    T02: { edit: ["src/b.mjs"], changed: ["src/b.mjs"], plan: "20261224_x" },
    T03: { edit: ["src/c.mjs"], changed: ["src/c.mjs"] },
    T04: { edit: ["src/d.mjs"], changed: ["src/d.mjs"] },
    T09: { edit: ["src/a.mjs", "src/z.mjs"], plan: "20261224_x" },
  });
  const team = {
    workers: [
      { id: "WA01", session: "WA01", sessionId: "s1", status: "idle" },
      { id: "WA02", session: "WA02", sessionId: "s2", status: "idle" },
      { id: "WA03", session: "WA03", sessionId: "s3", status: "idle" },
      { id: "WA04", session: "WA04", sessionId: "s4", status: "idle" },
      { id: "WA05", session: "copilot", status: "idle" },
    ],
    tasks: [
      { id: "T01", status: "done", worker: "WA01", sessionId: "s1" },
      { id: "T02", status: "done", worker: "WA02", sessionId: "s2" },
      { id: "T03", status: "done", worker: "WA03", sessionId: "s3", chain: "T03" },
      { id: "T04", status: "done", worker: "WA04", sessionId: "s4" },
      { id: "T09", status: "pending", dependsOn: ["T04"], chain: "T03" },
    ],
  };
  const r = rankWorkers(root, "TC", team, choiceTarget(root, "TC", team, team.tasks[4]), team.workers, { compacts: noCompact, sessions: [] });
  assert.deepEqual(r.map((x) => [x.worker, x.score, x.from]), [["WA04", 4, "T04"], ["WA03", 3, "T03"], ["WA01", 2, "T01"], ["WA02", 1, "T02"], ["WA05", 0, ""]]);
  assert.equal(r[0].reason, "WA04：T04（先に終わる必要があるタスク）を終えた同じセッション。その後の圧縮は無い");
  assert.equal(r[4].copilot, true, "Copilot は点数を付けずに最後");
  rmSync(root, { recursive: true, force: true });
});

test("rankWorkers：圧縮のあとは半分、同じ点数は新しく終えた順とID順。sessionId の無いタスクは使わず、IDを付け替えてもセッションのIDで結び付ける", () => {
  const root = choiceRoot({ T01: { changed: ["src/a.mjs"] }, T02: { changed: ["src/a.mjs"] }, T03: { changed: ["src/a.mjs"] }, T09: { edit: ["src/a.mjs"] } });
  const team = {
    workers: [
      { id: "WA01", session: "WA01", sessionId: "s1", status: "idle" },
      // 以前 WA04 として T02 を受けたセッションを、WA03 として登録し直した。
      { id: "WA03", session: "WA03", sessionId: "s4", status: "idle" },
      { id: "WA05", session: "WA05", sessionId: "s5", status: "idle" },
    ],
    tasks: [
      { id: "T01", status: "done", worker: "WA01", sessionId: "s1" },
      { id: "T02", status: "done", worker: "WA04", sessionId: "s4" },
      // 今までの team.json のタスク（sessionId が無い）。worker が WA05 でも結び付けない。
      { id: "T03", status: "done", worker: "WA05" },
      { id: "T09", status: "pending" },
    ],
  };
  const target = choiceTarget(root, "TC", team, team.tasks[3]);
  const same = rankWorkers(root, "TC", team, target, team.workers, { compacts: noCompact, sessions: [] });
  assert.deepEqual(Object.fromEntries(same.map((x) => [x.worker, x.score])), { WA01: 2, WA03: 2, WA05: 0 });
  assert.equal(same.find((x) => x.worker === "WA03").from, "T02");
  assert.equal(same.find((x) => x.worker === "WA05").reason, "WA05：関係するタスクを終えていない");
  // s1 だけが、T01 を終えたあとに圧縮された。
  const half = rankWorkers(root, "TC", team, target, team.workers, { compacts: (sid) => (sid === "s1" ? [Date.now() + 60000] : []), sessions: [] });
  assert.deepEqual(half.map((x) => [x.worker, x.score, x.compacted]), [["WA03", 2, false], ["WA01", 1, true], ["WA05", 0, null]]);
  assert.match(half[1].reason, /その後に会話が圧縮された/u);
  // 会話の記録を読めなければ、圧縮を数えず、理由に書く。
  const unknown = rankWorkers(root, "TC", team, target, team.workers, { compacts: () => null, sessions: [] });
  assert.match(unknown.find((x) => x.worker === "WA01").reason, /圧縮は確かめていない/u);
  // /clear で今のセッションのIDが変わったワーカーは、前のセッションのタスクと結び付けない。
  const cleared = rankWorkers(root, "TC", team, target, team.workers, { compacts: noCompact, sessions: [{ session: "WA01", sessionId: "s1-new" }] });
  assert.equal(cleared.find((x) => x.worker === "WA01").score, 0);
  rmSync(root, { recursive: true, force: true });
});

test("rankWorkers：同じ点数なら、関係するタスクを新しく終えたワーカー、それも同じならIDの小さいワーカーを先にする", () => {
  const root = choiceRoot({ T01: { changed: ["src/a.mjs"] }, T02: { changed: ["src/a.mjs"] }, T09: { edit: ["src/a.mjs"] } });
  const dir = join(root, "plan", ".dispatch", "TC", "reports", "done");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "20261201T000000000Z-T01-done.json"), "{}");
  writeFileSync(join(dir, "20261202T000000000Z-T02-done.json"), "{}");
  const team = {
    workers: [
      { id: "WA01", session: "WA01", sessionId: "s1", status: "idle" },
      { id: "WA02", session: "WA02", sessionId: "s2", status: "idle" },
      { id: "WA03", session: "WA03", sessionId: "s3", status: "idle" },
      { id: "WA04", session: "WA04", sessionId: "s4", status: "idle" },
    ],
    tasks: [
      { id: "T01", status: "done", sessionId: "s1" },
      { id: "T02", status: "done", sessionId: "s2" },
      { id: "T09", status: "pending" },
    ],
  };
  const r = rankWorkers(root, "TC", team, choiceTarget(root, "TC", team, team.tasks[2]), [...team.workers].reverse(), { compacts: noCompact, sessions: [] });
  assert.deepEqual(r.map((x) => x.worker), ["WA02", "WA01", "WA03", "WA04"]);
  rmSync(root, { recursive: true, force: true });
});

test("currentSessionId と isFreeWorker：名前が1つだけ一致するセッションの記録のID、無ければ join のときのID。割り当てられないワーカーの理由", () => {
  const w = { id: "WA01", session: "WA01", sessionId: "old", status: "idle" };
  assert.equal(currentSessionId([{ session: "WA01", sessionId: "new" }], w), "new");
  assert.equal(currentSessionId([{ session: "WA01", sessionId: "a" }, { session: "WA01", sessionId: "b" }], w), "old", "同じ名前が2つなら決めない");
  assert.equal(currentSessionId(null, w), "old");
  assert.equal(currentSessionId([], { id: "WA02", session: "x" }), "");
  const team = { workers: [w], tasks: [{ id: "T01", status: "assigned", worker: "WA02" }] };
  assert.equal(isFreeWorker(team, w), null);
  assert.match(isFreeWorker(team, { ...w, lastRequest: { kind: "assign", task: "T01", answered: false } }), /報告を処理していない/u);
  assert.match(isFreeWorker(team, { ...w, id: "WA02" }), /担当中のタスク（T01）/u);
  assert.match(isFreeWorker(team, { ...w, status: "gone" }), /参加していない/u);
});

test("compactTimes：会話の記録の compact_boundary の行の日時を返し、記録が無ければ null", () => {
  const config = temp();
  const dir = join(config, "projects", "c--work-repo");
  mkdirSync(dir, { recursive: true });
  const lines = [
    JSON.stringify({ type: "user", message: { content: "compact_boundary という語だけの行" }, timestamp: "2026-12-01T00:00:00.000Z" }),
    JSON.stringify({ type: "system", subtype: "compact_boundary", timestamp: "2026-12-03T00:00:00.000Z" }),
    '{"type":"system","subtype":"compact_boundary",',
    JSON.stringify({ type: "system", subtype: "compact_boundary", timestamp: "2026-12-02T00:00:00.000Z" }),
  ];
  writeFileSync(join(dir, "sid-1.jsonl"), lines.join("\n"));
  assert.deepEqual(compactTimes("sid-1", config), [Date.parse("2026-12-02T00:00:00.000Z"), Date.parse("2026-12-03T00:00:00.000Z")]);
  assert.equal(compactTimes("sid-2", config), null);
  assert.equal(compactTimes("../x", config), null, "パスの区切りを含むIDは読まない");
  assert.equal(compactTimes("sid-1", join(config, "none")), null);
  rmSync(config, { recursive: true, force: true });
});
