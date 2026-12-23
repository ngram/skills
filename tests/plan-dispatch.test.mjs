// plan-dispatch の SKILL.md と雛形（assets/）の確認。node --test tests/*.test.mjs で実行する。
// Skill はスクリプトを持たず、手順は SKILL.md と worker.md に書くので、手順で参照する節やキーが揃っているかを見る。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_DIR = join(ROOT, "plan-dispatch");
const read = (...p) => readFileSync(join(...p), "utf8").replace(/\r\n/g, "\n");
const skill = read(SKILL_DIR, "SKILL.md");
const worker = read(SKILL_DIR, "assets", "worker.md");
const task = read(SKILL_DIR, "assets", "task.md");

// 見出し（## か ###）の本文を、次の同じ深さ以上の見出しまで取り出す。
function section(text, heading) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.replace(/^#+\s*/u, "") === heading && /^#{2,3}\s/u.test(l));
  assert.notEqual(start, -1, `「${heading}」の節が無い`);
  const depth = lines[start].match(/^#+/u)[0].length;
  const end = lines.findIndex((l, i) => i > start && /^#+\s/u.test(l) && l.match(/^#+/u)[0].length <= depth);
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

const KINDS = ["invite", "join", "decline", "assign", "done", "blocked", "answer", "stop", "leader"];

test("SKILL.md が、リーダーとワーカーの手順と、守る決まりの節を持つ", () => {
  for (const h of ["引数", "チームのファイル", "メッセージの形式", "リーダーの手順", "ワーカーの手順", "呼び出しの重なりの決まり", "新しいタブの見つけ方と招待", "通知の見分け方", "ワーカーがいなくなったとき", "完了の確認", "タスクの作成", "セッションの同期", "引き継ぎ", "守る決まり", "メッセージが届かないとき", "進捗のペイン（mod）", "ToDoの管理"]) {
    section(skill, h);
  }
  // ワーカーの手順は worker.md だけに書き、SKILL.md はそれを指す。
  assert.match(section(skill, "ワーカーの手順"), /worker\.md/u);
});

test("メッセージの9つの種類が、SKILL.md の表と worker.md にある", () => {
  const table = section(skill, "メッセージの形式");
  const kinds = [...table.matchAll(/^\| `([a-z]+)` \|/gmu)].map((m) => m[1]);
  assert.deepEqual(kinds, KINDS);
  assert.match(table, /plan-dispatch <チームID> <種類> <対象>/u);
  for (const k of KINDS) assert.match(worker, new RegExp(`\`${k}\``, "u"), `worker.md に ${k} が無い`);
});

test("呼び出しの重なりの決まりが、7つの場合を順に持つ", () => {
  const rules = section(skill, "呼び出しの重なりの決まり");
  const items = rules.split("\n").filter((l) => /^\d+\. /u.test(l));
  assert.equal(items.length, 7);
  assert.match(items[0], /ワーカーとして参加中/u);
  assert.match(items[1], /続きから進める/u);
  assert.match(items[3], /引き継ぐか/u);
  // 自分がリーダーの別のチームが進行中なら、断らずに今のチームにタスクを足す。
  assert.match(items[5], /断らずに、今のチームにタスクを足す/u);
  assert.doesNotMatch(items[5], /：断る/u);
});

test("進行中のチームに頼まれた作業は、テーマが違っても今のチームのタスクとして足す", () => {
  const add = section(skill, "進行中のチームへのタスクの追加");
  assert.match(add, /`\/plan-dispatch`を付けたかどうかにかかわらず、今のチームのタスクとして足す/u);
  assert.match(add, /テーマが違っていても、そのことで新しいチームに分けることを勧めない/u);
  assert.match(add, /新しいチームに分けるのは、利用者が明示的に頼んだとき/u);
  assert.match(section(skill, "リーダーの手順"), /「進行中のチームへのタスクの追加」に従う/u);
});

test("リーダーはタスクを自分で実行せず、プロジェクトのファイルを編集しない", () => {
  const rules = section(skill, "守る決まり");
  assert.match(rules, /リーダーは、タスクを自分で実行しない/u);
  assert.match(rules, /プロジェクトのファイルは編集しない/u);
  assert.match(rules, /作業が小さくても、ワーカーに割り当てる/u);
});

test("セッションの数の上限を、引数、環境変数、既定の10の順に決める", () => {
  const steps = section(skill, "リーダーの手順");
  // 上限は create が決める（リーダーの手順の4と、team_update.mjs の create）。
  const m = steps.match(/`create`は、引数`--max-agents`、環境変数`PLAN_DISPATCH_MAX_AGENTS`、既定の10の順に、1以上の整数である最初の値を上限にする/u);
  assert.ok(m, "上限の決め方が、引数、環境変数、既定の10の順で書かれていない");
});

test("ワーカーIDにチームの文字を入れ（WA01、WB01）、タスクIDは T01 の形で、100件目から3桁にする", () => {
  const files = section(skill, "チームのファイル");
  assert.match(files, /ほかの進行中のチームの`teamLetter`と重ならない最初の文字を、`A`、`B`…`Z`の順に選ぶ/u);
  assert.match(files, /`W`、チームの文字、1から始まる番号をつなげる（`WA01`、`WA02`…、2つ目のチームなら`WB01`…）/u);
  assert.match(files, /番号は2桁に0で埋め、上限（`maxAgents`）が100以上なら3桁（`WA001`）にする/u);
  assert.doesNotMatch(skill, /`W[A-Z]\d`/u);
  assert.match(files, /100件目からは`T100`のように3桁になり、それまでの番号は変えない/u);
  // 古い形（worker01、W01）が残っていない。
  assert.doesNotMatch(skill, /worker0\d|`W0\d`/u);
  assert.doesNotMatch(read(SKILL_DIR, "README.md"), /`W0\d`|join <チームID> W0\d/u);
});

test("チームのファイルを、gitのメインの作業ツリーのルートの plan/.dispatch に置き、メッセージのパスを絶対パスにする", () => {
  const files = section(skill, "チームのファイル");
  assert.match(files, /メインの作業ツリーのルート（`git worktree list --porcelain`の最初の`worktree`の行のパス）/u);
  assert.match(files, /メッセージに書くパスは、絶対パスにする/u);
  assert.match(worker, /`git worktree list --porcelain`の最初の`worktree`の行のパス/u);
});

test("日時から作るチームIDは、ハイフンの無い YYYYMMDDHHMM にする", () => {
  assert.match(section(skill, "チームのファイル"), /日時（`YYYYMMDDHHMM`）/u);
  assert.doesNotMatch(skill, /YYYYMMDD-HHMM/u);
});

test("リーダーとワーカーのセッションのIDを team.json に書き、mod がそれでこのタブのチームを選ぶ", () => {
  const files = section(skill, "チームのファイル");
  for (const key of ["leaderSessionId", "sessionId"]) assert.match(files, new RegExp(`\`${key}\``, "u"));
  assert.match(section(skill, "参加の受け付け"), /`sessionId`と`status`の書き方.*は、この操作が行う/u);
  assert.match(section(worker, "参加する"), /`printenv CLAUDE_CODE_SESSION_ID`/u);
  const mod = read(ROOT, "mods", "plan-dispatch-view", "hooks", "register.tsx");
  assert.match(mod, /record\.leaderSessionId === sessionId/u);
  assert.match(mod, /\.sessionId === sessionId/u);
});

test("名前と参照が変わったら、ListAgents の出力を sync に渡して書き直し、出力の値ごとに扱う", () => {
  const sync = section(skill, "セッションの同期");
  assert.match(sync, /参照はVS Codeのウィンドウを読み込み直すと変わる/u);
  assert.match(sync, /`sync --agents -`の標準入力に渡す/u);
  // スクリプトが出す値を、すべて表に持つ。
  const source = read(SKILL_DIR, "scripts", "team_update.mjs");
  const keys = [...source.match(/const out = \{ op: "sync", (.*) \};/u)[1].matchAll(/(\w+): \[\]/gu)].map((m) => m[1]).concat("candidates", "reusable");
  assert.match(source, /out\.reusable = /u);
  assert.equal(keys.length, 6);
  assert.deepEqual([...sync.matchAll(/^\| `(\w+)` \|/gmu)].map((m) => m[1]), keys);
  // 使えないときに戻る操作。
  assert.match(sync, /`rename`と`leader`で1人ずつ書き直す/u);
  assert.match(section(skill, "メッセージの形式"), /「No agent named … is reachable」）ときと、.*`sync`で名前と参照を書き直してから、新しい名前に送る/u);
  assert.match(section(skill, "リーダーの手順"), /10〜13のどれで.*先に`ListAgents`を呼び、出力を`sync`に渡して/u);
  assert.match(section(skill, "通知の見分け方"), /`sync`の`stalled`に出たワーカーにだけ/u);
  assert.match(section(skill, "ワーカーがいなくなったとき"), /`sync`の`missing`/u);
  const join = section(worker, "参加する");
  assert.match(join, /`\/rename <ワーカーID>`（例：`\/rename WA01`）/u);
  assert.match(section(worker, "守ること"), /`leaderRef`（検査のスクリプトの`ref`）と同じ参照/u);
});

test("タスクの題名を18文字以内にする決まりが、リーダーの手順と雛形の task.md にある", () => {
  assert.match(section(skill, "リーダーの手順"), /タスクごとに、題名（18文字以内。/u);
  assert.match(task, /題名は18文字以内/u);
});

test("ワーカーが done と blocked の2行目に一言を書き、リーダーがタスクの note に書き、mod が表示する", () => {
  const table = section(skill, "メッセージの形式");
  assert.match(table, /\| `done` \|.*2行目に結果を一言（20文字以内）で書く/u);
  assert.match(table, /\| `blocked` \|.*2行目に理由を一言（20文字以内）で書く/u);
  assert.match(section(skill, "チームのファイル"), /`note`（最後の報告の一言。20文字以内）/u);
  assert.match(section(skill, "リーダーの手順"), /一言は、メッセージの2行目をそのまま使う/u);
  // ワーカーは、検査のスクリプトを通してから送る。検査できないときと、実行を断られたときは、検査をせずに送る。
  const send = section(worker, "報告を送る");
  assert.match(send, /worker_report\.mjs <タスクのファイルの絶対パス> <done\|blocked> "<一言>"/u);
  assert.match(send, /一言は、1行で20文字以内にする/u);
  assert.match(send, /1か、利用者が実行を断ったとき：検査をせずに、`team\.json`の`leader`に送る/u);
  const max = Number(read(SKILL_DIR, "scripts", "team_file.mjs").match(/NOTE_MAX = (\d+)/u)[1]);
  assert.equal(max, 20, "文書の一言の上限と、スクリプトの上限が違う");
  assert.match(read(SKILL_DIR, "assets", "copilot-worker.md"), /20文字以内/u);
  const mod = read(ROOT, "mods", "plan-dispatch-view", "hooks", "register.tsx");
  assert.match(mod, /note: text\(t\.note\)/u);
});

test("結果の要約を3行以内にする決まりが、worker.md と雛形の task.md にある", () => {
  // リーダーが完了の確認で読むため。進捗のペイン（mod）は、要約を表示せず、タスクのファイルを読まない。
  // modがタスクのファイルを読まないことは、modのテスト（register.test.tsx）で、$.fs.read に渡したパスを見て確かめる。
  assert.match(section(worker, "割り当てられたタスクを実行する"), /要約は3行以内にする/u);
  assert.match(task, /要約は3行以内にする/u);
});

test("mod が、SKILL.md のタスクの実装状況の値と、Doneに移す条件を使う", () => {
  const mod = read(ROOT, "mods", "plan-dispatch-view", "hooks", "register.tsx");
  for (const value of ["planned", "implemented", "committed", "merged"]) assert.match(mod, new RegExp(`'${value}'`, "u"), `mod が delivery の ${value} を知らない`);
  for (const key of ["problem", "approach", "delivery", "goal", "prs", "closed"]) assert.match(mod, new RegExp(`t\\.${key}\\b`, "u"), `mod が tasks[].${key} を読んでいない`);
  assert.match(mod, /\(t\.status === 'done' && t\.delivery === 'merged'\) \|\| t\.closed/u);
});

test("雛形のファイルがあり、SKILL.md がその名前で指す", () => {
  for (const name of ["team.json", "task.md", "worker.md", "todo.json", "copilot-worker.md"]) {
    assert.ok(existsSync(join(SKILL_DIR, "assets", name)), `assets/${name} が無い`);
    assert.match(skill, new RegExp(`assets/${name.replace(".", "\\.")}`, "u"), `SKILL.md が assets/${name} を指していない`);
  }
});

test("雛形の team.json が JSON として読め、すべてのキーの説明が team_file.mjs にある", () => {
  const team = JSON.parse(read(SKILL_DIR, "assets", "team.json"));
  // すべての値の説明は、team_file.mjs の先頭のコメントに置き、SKILL.md はそこを指す。
  const values = read(SKILL_DIR, "scripts", "team_file.mjs");
  assert.match(section(skill, "チームのファイル"), /すべての値の説明は、`scripts\/team_file\.mjs`の先頭のコメントにある/u);
  for (const key of ["version", "teamId", "teamLetter", "status", "plan", "leader", "leaderRef", "leaderSessionId", "invokedAs", "maxAgents", "sessionsAtStart", "baselineStatus", "workers", "tasks", "asks", "updatedAt"]) {
    assert.ok(key in team, `team.json に ${key} が無い`);
    // 配列のキーは `workers[]` の形で書く。
    assert.match(values, new RegExp(`^// - (?:\\w+、)*${key}(?:\\[\\]|、\\w+)*：`, "mu"), `team_file.mjs の先頭のコメントに ${key} の説明が無い`);
  }
  assert.ok(Array.isArray(team.workers) && Array.isArray(team.tasks));
  // mod が知っている版と、雛形の版が同じであること。
  const mod = read(ROOT, "mods", "plan-dispatch-view", "hooks", "register.tsx");
  const known = Number(mod.match(/const KNOWN_VERSION = (\d+)/u)?.[1]);
  assert.equal(team.version, known, "雛形の team.json の version と、mod の KNOWN_VERSION が違う");
});

test("worker.md が、参加、作業、報告と、送る前にリーダーの名前を読むことを持つ", () => {
  for (const h of ["参加する", "割り当てられたタスクを実行する", "終える", "守ること"]) section(worker, h);
  const join = section(worker, "参加する");
  assert.match(join, /招待（`invite`）を受けたとき/u);
  assert.match(join, /`join <チームID> <ワーカーID> <リーダー名>`/u);
  assert.match(section(worker, "守ること"), /メッセージを送る前に、いつも`team\.json`を読み、`leader`の名前に送る/u);
});

test("雛形の task.md が、手順で参照する節を持つ", () => {
  for (const h of ["目的", "編集してよいファイル", "先に終わる必要があるタスク", "完了の条件", "確認の方法", "結果", "要約", "変えたファイル"]) {
    section(task, h);
  }
  // 手順が、同じ名前で節を参照していること。
  for (const h of ["編集してよいファイル", "確認の方法", "結果"]) {
    assert.match(worker, new RegExp(`「${h}」`, "u"), `worker.md が「${h}」を参照していない`);
  }
});

test("ToDoを plan/.dispatch/todo.json に1つにまとめ、雛形のキーを SKILL.md が説明し、mod が同じファイルと版を読む", () => {
  const todo = section(skill, "ToDoの管理");
  assert.match(todo, /ルートの`plan\/\.dispatch\/todo\.json`に1つにまとめて置く/u);
  for (const key of ["id", "title", "summary", "plan", "related", "createdAt"]) {
    assert.match(todo, new RegExp(`- \`${key}\`：`, "u"), `SKILL.md に todos[].${key} の説明が無い`);
  }
  const template = JSON.parse(read(SKILL_DIR, "assets", "todo.json"));
  for (const key of ["version", "todos", "updatedAt"]) assert.ok(key in template, `todo.json に ${key} が無い`);
  assert.ok(Array.isArray(template.todos));
  const mod = read(ROOT, "mods", "plan-dispatch-view", "hooks", "register.tsx");
  assert.match(mod, /const TODO_FILE = 'todo\.json'/u);
  assert.equal(Number(mod.match(/const TODO_KNOWN_VERSION = (\d+)/u)?.[1]), template.version, "雛形の todo.json の version と、mod の TODO_KNOWN_VERSION が違う");
});

test("新しいタブを頼むときは、流用できるワーカーを先に確かめ、タブごとに /rename と参加のコマンドを2回に分けて示す", () => {
  const ask = section(skill, "新しいタブを頼むとき");
  assert.match(ask, /流用できるワーカーで足りるときは、新しいタブを頼まず、コマンドも示さない/u);
  for (const scene of ["チームを作ったとき", "進行中のチームにタスクを足したとき", "招待の候補が頼んだ数より少なかったとき", "ワーカーがいなくなったとき"]) {
    assert.match(ask, new RegExp(`^- ${scene}`, "mu"), `「${scene}」の場面が無い`);
  }
  // コマンドは team_report.mjs の --tabs で作り、流用する reusable のIDを --except で外す。
  assert.match(ask, /team_report\.mjs <ルート> <チームID> --tabs \[<数>\] \[--except <ワーカーID,\.\.\.>\]/u);
  assert.match(ask, /`reusable`/u);
  assert.match(ask, /1行ずつ2回に分けて入力すること/u);
  // 2回に分ける理由は、スクリプトの先頭のコメントに持つ。
  const report = read(SKILL_DIR, "scripts", "team_report.mjs");
  assert.match(report, /2行目も \/rename の引数になり/u);
  assert.match(report, /1行ずつ、2回に分けて入力する/u);
  // リーダーの手順と、ほかの場面から、この節を指している。
  assert.match(section(skill, "リーダーの手順"), /「新しいタブを頼むとき」/u);
  assert.match(section(skill, "進行中のチームへのタスクの追加"), /「新しいタブを頼むとき」/u);
  assert.match(section(skill, "ワーカーがいなくなったとき"), /「新しいタブを頼むとき」/u);
  assert.doesNotMatch(section(skill, "リーダーの手順"), /何も入力しなくてよい/u);
  // 招待では、セッション名がワーカーIDと同じ候補にそのIDを振り、対応を確かめずに招待する。
  const invite = section(skill, "新しいタブの見つけ方と招待");
  assert.match(invite, /`ListAgents`の出力を`sync`に渡し、`candidates`を候補とする/u);
  assert.match(invite, /セッション名とワーカーIDが同じ候補（`named`が`true`）は、利用者が`\/rename`でそのIDを指定したものなので、確かめずに招待し/u);
  // ワーカーは、名前が既にワーカーIDなら、/rename を重ねて案内しない。
  assert.match(section(worker, "参加する"), /ワーカーIDと違うときだけ/u);
  assert.match(read(SKILL_DIR, "README.md"), /1行ずつ、2回に分けて入力する/u);
});

test("todo の引数でToDoを足し、タスクにしない作業と残った作業をToDoに入れ、実行するときはタスクに移して外す", () => {
  assert.match(section(skill, "引数"), /最初の語が`todo`：ToDoを扱う/u);
  const todo = section(skill, "ToDoの管理");
  assert.match(todo, /環境や優先度の都合で今は割り当てない作業があるとき：捨てずにToDoに足す/u);
  assert.match(todo, /今のチームのタスクとして足し（「進行中のチームへのタスクの追加」）、`todo remove <ToDoのID>`で`todo\.json`から外す/u);
  assert.match(todo, /ToDoを、ほかの理由で黙って外さない/u);
  const steps = section(skill, "リーダーの手順");
  assert.match(steps, /今は割り当てない作業は、タスクにせず、捨てずにToDoに足す/u);
  assert.match(steps, /`todo\.json`に残っているToDoがあれば、その一覧もあわせて示す/u);
  assert.match(section(worker, "守ること"), /`team\.json`と`todo\.json`は書かない/u);
});

test("タスクの問題、対応方針、実装状況、最後の段階、PR、Doneの印を SKILL.md が説明し、値を限る", () => {
  const files = section(skill, "チームのファイル");
  for (const key of ["problem", "approach", "delivery", "goal", "prs", "commits", "assignedAt", "closed", "doneAt"]) {
    assert.match(files, new RegExp(`^  - (?:\`\\w+\`、)*\`${key}\`(?:、\`\\w+\`)*：`, "mu"), `SKILL.md に tasks[].${key} の説明が無い`);
  }
  assert.match(files, /`problem`：.*38文字以内/u);
  assert.match(files, /`approach`：.*30文字以内/u);
  const delivery = files.match(/  - `delivery`：.*/u)[0];
  for (const value of ["planned", "implemented", "committed", "merged"]) assert.match(delivery, new RegExp(`\`${value}\``, "u"));
  const goal = files.match(/  - `goal`：.*/u)[0];
  for (const value of ["planned", "implemented", "merged"]) assert.match(goal, new RegExp(`\`${value}\``, "u"));
  assert.doesNotMatch(goal, /`committed`/u, "goal に committed を入れない");
  const record = section(skill, "実装状況の記録");
  for (const when of ["`done`を受けたとき", "`blocked`を受けたとき"]) {
    const row = record.split("\n").find((l) => l.startsWith(`| ${when}`));
    assert.match(row, /20文字以内/u, `${when}の行に一言の上限が無い`);
  }
  // ワーカーの報告の一言の上限は変えない。
  assert.match(section(skill, "メッセージの形式"), /\| `done` \|.*20文字以内/u);
});

test("ToDoの related は ID で書き、つないで38文字以内に収める", () => {
  const related = section(skill, "ToDoの管理").match(/  - `related`：.*/u)[0];
  assert.match(related, /名前では書かない/u);
  assert.match(related, /`, `でつないで表示するので、つないだ文字列を38文字以内に収める/u);
  assert.match(related, /先に終わる必要があるものを先に並べ、残りを省く/u);
});

test("リーダーが実装状況を書く時点と判断を「実装状況の記録」に持ち、手順から指す", () => {
  const record = section(skill, "実装状況の記録");
  assert.match(record, /ワーカーは、これらの値を書かない/u);
  assert.match(record, /gitの管理下のファイルがあれば`merged`、すべて管理外なら/u);
  // コミット、PR、マージの記録は、スクリプトが git と gh を読んで対象のタスクを選ぶ。
  assert.match(record, /`commit --from-git`/u);
  assert.match(record, /`pr <PRの番号> --gh`/u);
  // PRに入ったかを決められないタスクは、出力の undecided に出て、リーダーが読んで記録する。
  assert.match(record.split("\n").find((l) => l.startsWith("4. ")), /`undecided`.*`pr <PRの番号> <タスクID>\.\.\.`で記録する/u);
  assert.match(record, /`merged --gh`/u);
  assert.match(record, /`delivery`は`planned`/u);
  // Doneに移す条件と、closed を書く2つの時点（作業の結果の引き継ぎと、利用者の完了か保留の指示）。
  assert.match(record, /`status`が`done`で`delivery`が`merged`のタスクと、`closed`が`true`のタスクを、Doneの節に移す/u);
  assert.match(record, /タスクの結果のすべてを、ToDoに移したとき（移した先のToDoを作ったとき）：リーダーの判断で書く/u);
  assert.match(record, /結果をほかのタスクに引き継いだときは閉じない/u);
  assert.match(record, /利用者が、タスクの完了か保留を指示したとき/u);
  assert.match(record, /`note`を`保留：<理由>`にして、完了と見分けられるようにする/u);
  // Doneの節に移す2つの書き方（merged と closed）のどちらでも、Doneに移した日時を書く。
  assert.match(record, /`delivery`を`merged`にし、`doneAt`に今の日時を書く/u);
  // closed を書く2つの時点（作業の結果の引き継ぎと、利用者の完了か保留の指示）の両方。
  assert.equal(record.match(/`closed`を`true`にし、`doneAt`に今の日時を書く/gu)?.length, 2);
  assert.match(read(SKILL_DIR, "scripts", "team_file.mjs"), /doneAt：.*既に書いてあれば書き直さない/u);
  assert.match(section(skill, "リーダーの手順"), /すべてのタスクが`done`になるか、`closed`が`true`（保留を含む）になったら/u);
  const steps = section(skill, "リーダーの手順");
  for (const n of ["1", "2"]) assert.match(steps, new RegExp(`「実装状況の記録」の${n}`, "u"), `リーダーの手順から「実装状況の記録」の${n}を指していない`);
  assert.match(steps, /14\. .*「実装状況の記録」/u);
  assert.match(section(skill, "進行中のチームへのタスクの追加"), /`new`でタスクを作る（「タスクの作成」）/u);
});

test("すべてのタスクが終わってもチームを閉じず、利用者に頼まれたときだけ閉じる", () => {
  const steps = section(skill, "リーダーの手順");
  const step14 = steps.split("\n").find((l) => l.startsWith("14. "));
  // 14では、status を active のままにし、stop を送らず、閉じ方と中止の仕方を添える。
  assert.match(step14, /チームは閉じない。`team\.json`の`status`は`active`のままにし、ワーカーに`stop`を送らず、`idle`のまま残す/u);
  assert.doesNotMatch(step14, /`status`を`done`にし/u, "14でチームを閉じている");
  assert.match(step14, /「チームを閉じて」のように頼むこと（17）/u);
  assert.match(step14, /`<呼ばれた名前> stop`を入力すること（15）/u);
  // 17では、利用者に頼まれたら、残っているタスクを示して確かめてから閉じる。Copilotには受信箱に stop を書く。
  const step17 = steps.split("\n").find((l) => l.startsWith("17. "));
  assert.ok(step17, "リーダーの手順に、チームを閉じる17が無い");
  assert.match(step17, /「チームを閉じて」「チームを終えて」のように頼まれたら/u);
  assert.match(step17, /それを示して閉じてよいかを確かめる/u);
  assert.match(step17, /`status`を`done`にし、各ワーカーに`stop`を送る（Copilotのワーカーには、受信箱に`stop`を書く/u);
  // 閉じずに残す理由と、残したチームのせいで起きる3つのこと。
  assert.match(steps, /閉じない既定にしている/u);
  for (const s of ["ほかのチームに招待できない", "ほかのチームで`--copilot`を使えない", "`active`のまま残り続ける"]) assert.ok(steps.includes(s), `「${s}」の説明が無い`);
  assert.match(section(skill, "Copilotのワーカー"), /チームを閉じるときと中止するとき（リーダーの手順の17と15）/u);
  // READMEの使い方に、チームが残ることと閉じ方を書く。
  const readme = read(SKILL_DIR, "README.md");
  assert.match(readme, /チームは閉じずに残る/u);
  assert.match(readme, /「チームを閉じて」と頼む/u);
});

test("ToDoも問題と対応方針を持ち、概要を残し、タスクにするときに写す", () => {
  const todo = section(skill, "ToDoの管理");
  for (const key of ["problem", "approach"]) assert.match(todo, new RegExp(`- \`${key}\`：`, "u"), `SKILL.md に todos[].${key} の説明が無い`);
  assert.match(todo, /`summary`：.*省かない/u);
  assert.match(todo, /ToDoの`problem`と`approach`は、タスクにそのまま写す/u);
  assert.match(todo, /ID、タスク名、問題の一覧で示す/u);
});

test("雛形の task.md の目的に問題と対応方針の行があり、要約の3行はペインではなくリーダーが読む", () => {
  const purpose = section(task, "目的");
  assert.match(purpose, /^- 問題：/mu);
  assert.match(purpose, /^- 対応方針：/mu);
  for (const doc of [worker, read(SKILL_DIR, "assets", "copilot-worker.md")]) {
    assert.match(doc, /要約は3行以内にする（リーダーが、完了の確認で読むため）/u);
    assert.doesNotMatch(doc, /要約の先頭の3行を表示する/u);
  }
});

const copilotWorker = read(SKILL_DIR, "assets", "copilot-worker.md");
const COPILOT_KINDS = KINDS.filter((k) => k !== "decline" && k !== "leader");

test("copilot-worker.md が、目的、メッセージのファイル、始め方、種類ごとの処理、作業、守ることの節を持つ", () => {
  for (const h of ["この手順の目的", "メッセージのファイル", "始めるとき（1行の指示か「続けて」を受けたとき）", "メッセージの種類ごとの処理", "割り当てられたタスクを実行する", "守ること"]) {
    section(copilotWorker, h);
  }
  for (const k of COPILOT_KINDS) assert.match(copilotWorker, new RegExp(`\`${k}\``, "u"), `copilot-worker.md に ${k} が無い`);
  // 手順が、タスクのファイルの節を同じ名前で参照していること。
  for (const h of ["編集してよいファイル", "確認の方法", "結果"]) {
    assert.match(copilotWorker, new RegExp(`「${h}」`, "u"), `copilot-worker.md が「${h}」を参照していない`);
  }
});

test("copilot-worker.md で、メッセージを .tmp で書いてから名前を変え、報告の3行目に返信の行を書く", () => {
  const files = section(copilotWorker, "メッセージのファイル");
  assert.match(files, /`<名前>\.tmp`で書き終えてから、`\.md`に名前を変える/u);
  assert.match(files, /YYYYMMDDTHHMMSSmmmZ/u);
  assert.match(files, /`返信: <受信箱のメッセージのファイル名>`/u);
  assert.match(files, /`inbox\/done\/`に移す/u);
});

test("Copilot は受信箱を30秒ずつ最大10回待ち、1回の依頼で1つのタスクを実行して、報告済みの依頼はやり直さない", () => {
  const start = section(copilotWorker, "始めるとき（1行の指示か「続けて」を受けたとき）");
  assert.match(start, /wait_message\.mjs <このディレクトリ>\/inbox 30/u);
  assert.match(start, /続けて10回届かなければ/u);
  assert.match(start, /作業をやり直さずに`inbox\/done\/`に移す/u);
  for (const code of ["0", "1", "2"]) assert.match(start, new RegExp(`^   - ${code}`, "mu"), `終了コード${code}の扱いが無い`);
  const kinds = section(copilotWorker, "メッセージの種類ごとの処理");
  assert.match(kinds, /`status`が`active`でなければ/u);
  // リーダーは status を done にしてから stop を書くので、stop だけは status によらず処理する。
  assert.match(kinds, /`stop`は、`status`によらず下のとおり処理する/u);
  assert.match(kinds, /^- `stop`：チームの`status`によらず、`inbox\/done\/`に移し、利用者に「チームが終わった」と伝えて、ターンを終える/mu);
  assert.match(kinds, /1回の依頼で実行するタスクは1つ/u);
  assert.match(kinds, /報告（`done`か`blocked`）を送信箱に書いたあとに、`assign`を`inbox\/done\/`に移し、ターンを終える/u);
  assert.match(kinds, /報告を書いたあとに、`answer`を`inbox\/done\/`に移し、ターンを終える/u);
  assert.match(section(copilotWorker, "守ること"), /`team\.json`と`todo\.json`は書かない/u);
  assert.match(section(copilotWorker, "守ること"), /gitの操作/u);
});

test("SKILL.md が --copilot と、Copilotのワーカーの準備、招待、待機、止まったとき、終了を持つ", () => {
  assert.match(skill, /^argument-hint: .*\[--copilot\]/mu);
  assert.match(section(skill, "引数"), /`--copilot`/u);
  const copilot = section(skill, "Copilotのワーカー");
  assert.match(copilot, /`session`を`copilot`、`ref`と`sessionId`を空/u);
  assert.match(copilot, /assets\/copilot-worker\.md/u);
  assert.match(copilot, /scripts\/wait_message\.mjs/u);
  // 任意のフックのスクリプトも、準備でコピーを置く。設定は利用者が行い、リーダーの手順は変えない。
  assert.match(copilot, /scripts\/stop_hook\.mjs/u);
  assert.match(copilot, /`worker\.md`、`wait_message\.mjs`、`stop_hook\.mjs`、`copilot_status\.mjs`のコピーを置く/u);
  assert.match(copilot, /手順を変えずに「続けて」の案内を出す/u);
  assert.match(section(copilotWorker, "始めるとき（1行の指示か「続けて」を受けたとき）"), /フックから「受信箱を処理してください」と頼まれて/u);
  const readme = read(SKILL_DIR, "README.md");
  assert.match(readme, /### 任意：「続けて」を送らずに次のタスクへ進める/u);
  assert.match(readme, /"agentStop"/u);
  assert.match(readme, /plan-dispatch-stop-hook\.mjs 900", "timeoutSec": 900/u);
  assert.match(copilot, /`plan\/\.dispatch\/copilot\/team\.json`があれば/u);
  assert.match(copilot, /上限900秒（15分）/u);
  assert.match(copilot, /待機は、いつも1つだけ動かす/u);
  assert.match(copilot, /`outbox\/done\/`に移してから読む/u);
  assert.match(copilot, /worker\.md を読み、その手順に従って、plan-dispatchのチーム<チームID>のワーカー<ワーカーID>として受信箱を処理してください/u);
  assert.match(copilot, /「続けて」と送るよう利用者に頼む/u);
  assert.match(copilot, /受信箱に`stop`/u);
  for (const code of ["0", "1", "2"]) assert.match(copilot, new RegExp(`終了コード${code}`, "u"));
  // 既存の手順の、ListAgents による在席の確かめと ref の補完から、Copilot のワーカーを外す。
  assert.match(section(skill, "リーダーの手順"), /Copilotのワーカーは`ListAgents`に出ないので、`sync`の対象にならない/u);
  assert.match(section(skill, "リーダーの手順"), /開いてもらうタブの数は、ワーカーの数から1を引いた数/u);
  assert.match(section(skill, "参加の受け付け"), /Copilotのワーカーは、`ref`と`sessionId`を空のままにする/u);
});

test("Copilot のセッションが切れたとき、状態のスクリプトで確かめ、待機を始め直し、場面ごとに対処する", () => {
  assert.match(section(skill, "チームのファイル"), /`copilotSession`（Copilotのワーカーだけ）/u);
  const copilot = section(skill, "Copilotのワーカー");
  assert.match(copilot, /scripts\/copilot_status\.mjs/u);
  // リーダーは、送信箱の待機に --mark を付け、状態のスクリプトが待機の停止を見分けられるようにする。
  assert.match(copilot, /wait_message\.mjs <待つディレクトリ> <上限の秒数> \[--mark\]/u);
  assert.match(copilot, /上限900秒（15分）で、`--mark`を付けて待つ/u);
  assert.match(copilot, /copilot_status\.mjs <ルート> <チームID> <ワーカーID> \[--session <copilotSession>\]/u);
  assert.match(copilot, /`join`を処理するときは、先に状態のスクリプトを`--session`無しで実行し、見つかった`copilotSession`を`join`の`--copilot-session`に付けて記録する/u);
  const lost = section(skill, "Copilotのセッションが切れたとき");
  // 確かめる時機。
  for (const when of [/リーダーの手順の10〜13の冒頭/u, /`\/plan-dispatch`で続きから進めるとき/u, /「状況を確かめて」と頼まれたとき/u, /`assign`か`answer`を受信箱に書く前/u]) {
    assert.match(lost, when);
  }
  assert.match(lost, /`wait`が`stopped`で、Copilotの`lastRequest\.answered`が`false`なら、送信箱の待機を始め直す/u);
  // 3つの場面と、unknown の扱い。
  assert.match(lost, /\| 動いている \| `session`が`running` \|/u);
  assert.match(lost, /\| 開き直せる \| `session`が`shutdown` \| `gone <ワーカーID> --keep`でワーカーの`status`を`gone`にし/u);
  assert.match(lost, /\| 開き直せない \| `session`が`missing`か/u);
  assert.match(lost, /`unknown`のとき：/u);
  assert.match(lost, /進捗のペインは、`gone`のCopilotのワーカーに「要再接続」と表示する/u);
  // 招待し直すときは、残った assign と answer を移してから invite を書き、join のあとに書き直す。
  const reinvite = lost.slice(lost.indexOf("開き直せないときは、同じワーカーIDで"));
  const order = ["送信箱に報告が届いていれば、先に処理する", "`inbox/done/`に移す", "`copilotSession`を空にする", "受信箱に`invite`（対象は同じワーカーID）", "新しい名前（今の日時）で受信箱に書き直す"];
  const at = order.map((s) => reinvite.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `招待し直しの手順に無いものがある: ${order.filter((_, i) => at[i] < 0).join("、")}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, "招待し直しの手順の順序が違う");
  const readme = read(SKILL_DIR, "README.md");
  assert.match(readme, /### Copilotのセッションが切れたとき/u);
  assert.match(readme, /「要再接続」/u);
});

test("Copilotのセットアップを、依頼を記録する前などに点検し、作業していない間だけ入れ替え、利用者の設定は書き換えない", () => {
  const setup = section(skill, "セットアップの点検");
  // スクリプトの使い方が、SKILL.md と同じ。
  const usage = read(SKILL_DIR, "scripts", "copilot_setup.mjs").match(/copilot_setup\.mjs (<ルート>.*)"/u)[1];
  assert.ok(setup.includes(`copilot_setup.mjs ${usage}`));
  // 時機。
  assert.match(setup, /`--copilot`の準備（上の1） \| `--prepare --fix --remote`/u);
  assert.match(setup, /`assign`、`answer`、`reinvite`、`resend`の記録の操作の前 \| `--items copies --fix`/u);
  assert.match(setup, /続きから進めるとき、引き継いだとき \| 無し/u);
  assert.match(setup, /「状況を確かめて」と頼まれたとき.* \| `--remote`/u);
  // 手順から指す。
  const copilot = section(skill, "Copilotのワーカー");
  assert.match(copilot, /点検のスクリプトを`--prepare --fix --remote`で実行して/u);
  assert.match(copilot, /記録の操作の前にコピーを点検し（「セットアップの点検」）/u);
  const lost = section(skill, "Copilotのセッションが切れたとき");
  assert.match(lost, /コピーを点検してから（「セットアップの点検」）、`reinvite/u);
  assert.match(lost, /コピーを点検してから（「セットアップの点検」）、`resend/u);
  assert.match(section(skill, "引き継ぎ"), /セットアップを点検する（「セットアップの点検」）/u);
  // 入れ替えの条件と、利用者への促し方。
  assert.match(setup, /Copilotが作業していないとき、つまり、`lastRequest\.answered`が`true`、担当中のタスクが無い、/u);
  assert.match(setup, /VS Codeの設定は、リーダーが書き換えず、コマンドも実行しない/u);
  assert.match(setup, /「更新が必要」と断定せず/u);
  assert.match(setup, /`ask - "\[setup:<項目>\] <内容>"`/u);
  assert.match(setup, /PLAN_DISPATCH_REMOTE_CHECK/u);
  assert.match(read(SKILL_DIR, "README.md"), /`PLAN_DISPATCH_REMOTE_CHECK`を`0`にする/u);
});

test("Copilot が報告を outbox/done/ に置いても、リーダーが待機の上限と始め直しの前に確かめて拾う", () => {
  // Copilot の手順：報告は outbox/ の直下に置き、自分で outbox/done/ に移さない。
  const files = section(copilotWorker, "メッセージのファイル");
  assert.match(files, /報告は、必ず送信箱（`outbox\/`）の直下に置く。`outbox\/done\/`には置かない/u);
  assert.match(files, /移し先は、たとえば`<このディレクトリ>\/outbox\/20261129T153000123Z-done-T02\.md`/u);
  assert.match(files, /自分の報告は、`outbox\/done\/`に移さない/u);
  // リーダーの手順：待機が上限で終わったときと、待機を始め直す前に、outbox/done/ の最後の依頼への返信を探す。
  const copilot = section(skill, "Copilotのワーカー");
  assert.match(copilot, /6\. 止まったとき：待機が終了コード2で終わり、`lastRequest\.answered`が`false`なら、まず`outbox\/done\/`を確かめる/u);
  assert.match(copilot, /3行目の「返信」が、最後の依頼のファイル.*の名前になっている報告があれば、4と同じく処理し/u);
  assert.match(section(skill, "Copilotのセッションが切れたとき"), /始め直す前に、上の6と同じく`outbox\/done\/`も確かめる/u);
});

test("チームIDが copilot になるときは、受信箱と送信箱のディレクトリと重ならないよう copilot-2 にする", () => {
  assert.match(section(skill, "チームのファイル"), /チームIDが`copilot`になるとき.*`copilot-2`から/u);
});

test("割り当ての前に、前の報告の処理、ほかの担当中のタスク、タスクの状態の3つを確かめる", () => {
  const rules = section(skill, "割り当てと報告の決まり");
  assert.match(rules, /担当中のタスクは、`tasks\[\]\.worker`がそのワーカーで、`status`が`assigned`か`blocked`で、`closed`が`true`でないタスク/u);
  assert.match(rules, /タスクの`worker`と`status`を正とし/u);
  const check = section(skill, "割り当ての前の確認");
  // assign が止めた理由ごとの扱いを表に持ち、結果の節の日時の比べ方は unprocessed-result に任せる。
  const items = check.split("\n").filter((l) => /^\| (?!---|止まった理由)/u.test(l));
  assert.equal(items.length, 3);
  assert.match(items[0], /`lastRequest\.answered`が`false`/u);
  assert.match(items[1], /ほかの担当中のタスクがある/u);
  assert.match(items[2], /`status`が`pending`でない/u);
  assert.match(check, /`unprocessed-result`/u);
  assert.doesNotMatch(check, /sentAt/u);
  assert.match(check, /利用者がワーカーを指定して頼んだとき/u);
  // Copilot の招待し直しで assign を書き直すのは、新しい割り当てではない。
  assert.match(check, /招待し直しの5）は、新しい割り当てではないので、この確認をしない/u);
  // ワーカーはスクリプトに選ばせ、利用者が指定したときだけ指定する。理由と作業中のワーカーの扱い、--pick の使い方を持つ。
  const choice = section(skill, "ワーカーの選び方");
  assert.match(choice, /`assign <タスクID>`か`new --assign auto`でスクリプトに選ばせる/u);
  for (const word of ["`chosen`", "`busyBetter`", "--pick", "`/clear`", "利用者がワーカーを指定したときは、指定に従う"]) assert.ok(choice.includes(word), `「ワーカーの選び方」に${word}が無い`);
  assert.match(section(skill, "リーダーの手順").split("\n").find((l) => l.startsWith("    1. `assign")), /`assign <タスクID>`を実行する（ワーカーを省き/u);
  // 手順の10、11の4、タスクの追加の3から、確認を指す。
  const steps = section(skill, "リーダーの手順");
  assert.match(steps.split("\n").find((l) => l.startsWith("10. ")), /割り当ての前の確認/u);
  assert.match(steps, /4\. `unblocked`のタスクを、空いているワーカーに割り当てる（割り当ての前の確認と/u);
  assert.match(section(skill, "進行中のチームへのタスクの追加"), /割り当ての前の確認/u);
});

test("assign と answer の sentAt を、記録のスクリプトがミリ秒まで書き、team.json に書いてから送る", () => {
  assert.match(section(skill, "チームのファイル"), /`lastRequest`（最後の依頼の`kind`、`task`、`answered`、`sentAt`）/u);
  const sent = section(skill, "依頼の日時");
  assert.match(sent, /タスクのファイルを書き終えてから`assign`を実行し、記録してから、出力されたメッセージで依頼を送る/u);
  assert.doesNotMatch(sent, /node -e/u, "日時をリーダーがコマンドで取る手順が残っている");
  const steps = section(skill, "リーダーの手順");
  // 12は、記録してから answer を送る順にする。
  const step12 = steps.split("\n").find((l) => l.startsWith("12. "));
  assert.match(step12, /先に`answer <タスクID> \[<答え>\]`で記録してから、.*`answer`のメッセージとして/u);
});

test("担当中のタスクへの報告は lastRequest に対応しなくても処理し、割り込みの報告はすぐに記録する", () => {
  const accept = section(skill, "報告の受け付け方");
  assert.match(accept, /送り主の担当中のタスクへのものなら、`lastRequest`に対応しなくても処理する/u);
  assert.match(accept, /ワーカーが別のタスクを作業中なら、スクリプトがその記録を残す/u);
  const interrupt = section(skill, "割り込んで届いた報告");
  assert.match(interrupt, /その作業に戻る前に、`done`の操作で記録する/u);
  assert.match(interrupt, /このとき`check`は実行しない/u);
  assert.match(interrupt, /`unchecked-done`/u);
  // Copilot の報告を捨てる条件を狭め、担当中のタスクへの報告は処理する。
  const copilot = section(skill, "Copilotのワーカー");
  assert.match(copilot, /Copilotの担当中のタスクへの`done`か`blocked`は、`lastRequest`に対応しなくても処理する/u);
  assert.doesNotMatch(copilot, /Copilotの`lastRequest`に対応しない報告/u);
  assert.match(section(skill, "Copilotのセッションが切れたとき"), /`resend <ワーカーID> --kind <2で移したメッセージの種類>`.*ワーカーの`lastRequest`を書き直すメッセージの種類（`task`はそのタスク、`answered`は`false`、`sentAt`は書き直す日時）にし、`status`を`working`にする/u);
});

test("参加し直しと、作業中のタスクの保留では、ワーカーの記録を担当中のタスクに合わせる", () => {
  // 使用中と参加し直しの判定は join の操作が行い、文書は終了コード2と next.action ごとの扱いを持つ。
  const join = section(skill, "参加の受け付け");
  assert.match(join, /終了コード2/u);
  const actions = [...join.matchAll(/^\| `(\w+)` \|/gmu)].map((m) => m[1]);
  assert.deepEqual(actions, ["review", "resend", "assign"]);
  assert.match(join, /`resend <ワーカーID>`での依頼の送り直し。`next\.kind`が空なら`--kind`を付け/u);
  assert.match(read(SKILL_DIR, "scripts", "team_update.mjs"), /action: "review"|"review"/u);
  assert.match(section(skill, "実装状況の記録"), /`close`の操作は、担当のワーカーも空いた状態にするので、報告を待つときは、報告を受けてから実行する/u);
});

test("突き合わせのスクリプトの使い方、実行する時機、ずれの直し方を SKILL.md に書く", () => {
  const script = section(skill, "突き合わせのスクリプト");
  assert.match(script, /node <このSkillのディレクトリ>\/scripts\/team_check\.mjs <ルート> <チームID> \[--gh\]/u);
  assert.ok(existsSync(join(SKILL_DIR, "scripts", "team_check.mjs")), "scripts/team_check.mjs が無い");
  assert.match(script, /ずれの有無によらず0/u);
  // スクリプトが出す種類を、すべて直し方の表に持つ。
  const source = read(SKILL_DIR, "scripts", "team_check.mjs");
  const kinds = [...new Set([...source.matchAll(/emit\("([a-z-]+)"/gu)].map((m) => m[1]))];
  assert.ok(kinds.length >= 10, `スクリプトの種類を読み取れない: ${kinds.join(", ")}`);
  for (const k of kinds) assert.match(script, new RegExp(`^\\| \`${k}\` \\|`, "mu"), `直し方の表に ${k} が無い`);
  // 実行する時機：10〜13の冒頭（--gh 無し）、手順の2、引き継ぎの3、状況を確かめて、手順の14（--gh 付き）。
  const steps = section(skill, "リーダーの手順");
  assert.match(steps, /突き合わせのスクリプトを`--gh`無しで実行し、出力されたずれを直す/u);
  assert.match(steps.split("\n").find((l) => l.startsWith("2. ")), /突き合わせのスクリプトを`--gh`を付けて実行して/u);
  assert.match(steps.split("\n").find((l) => l.startsWith("14. ")), /突き合わせのスクリプトを`--gh`を付けて実行し/u);
  assert.match(section(skill, "引き継ぎ"), /3\. 突き合わせのスクリプトを`--gh`を付けて実行し/u);
  assert.match(section(skill, "ワーカーがいなくなったとき"), /突き合わせのスクリプトを`--gh`を付けて実行し/u);
  // マージを確かめる時機を縮め、メッセージを受けるたびには gh を呼ばない。
  const record = section(skill, "実装状況の記録");
  assert.doesNotMatch(record, /リーダーがメッセージか通知を受けて動くたび/u);
  assert.match(record, /`pr-merged`と`pr-closed`で確かめる/u);
  assert.match(read(SKILL_DIR, "README.md"), /`team\.json`とタスクのファイルの結果の節、PRの状態を突き合わせて直す/u);
});

test("閉じたPRは利用者に尋ねて unmerged で外し、一連のタスクは --chain で結び付けてマージで閉じる", () => {
  const record = section(skill, "実装状況の記録");
  const line = (n) => record.split("\n").find((l) => l.startsWith(`${n}. `));
  // 閉じたPR：Doneにするか作り直すかを尋ね、ask で記録し、unmerged で prs から外す。
  assert.match(line(5), /そのタスクをDoneにするか、作り直すかを尋ねる。尋ねたら`ask`で記録する/u);
  assert.match(line(5), /`unmerged <PRの番号>`で、そのPRの番号を`prs`から`closedPrs`に移す/u);
  assert.match(line(5), /Doneにするなら`--close`を付ける/u);
  assert.doesNotMatch(line(5), /`prs`から外し、利用者に示す/u);
  // 一連のタスク：add --chain で結び付け、merged が閉じ、残ったタスクは chain-unclosed から chain で閉じる。
  assert.match(line(8), /`new --chain <最初のタスクID>`を付けて、`chain`で結び付ける/u);
  assert.match(line(8), /同じ`chain`に終わっていないタスクがあれば、どれも閉じずに/u);
  assert.match(line(8), /`chain-unclosed`で見つかるので、`chain <最初のタスクID>`で閉じる/u);
  const adding = section(skill, "進行中のチームへのタスクの追加");
  assert.match(adding, /結果のすべてを引き継ぐタスク（Planへの追記、答えの反映、Planの実装、レビューの指摘の反映など）：`--chain <最初のタスクID>`を付ける。引き継ぎ元は閉じない/u);
  assert.match(adding, /結果の一部（範囲の外の作業など）を引き継ぐタスク：`--depends <引き継ぎ元のタスクID>`を付ける/u);
  // 一連のタスクの引き継ぎは dependsOn にも書き、作業中の前のタスクは書かない（並行して進める実装を待たせないため）。
  assert.match(line(8), /作業を終えた最も新しいタスクを`dependsOn`にも書き/u);
  assert.match(line(8), /`chain-depends-missing`で見つかる/u);
  assert.match(section(skill, "記録のスクリプト"), /\| `depends` \| `<タスクID> <先のタスクID>\.\.\.` \|/u);
  for (const kind of ["chain-missing", "chain-depends-missing"]) assert.match(section(skill, "割り当てと報告の決まり"), new RegExp(`\\| \`${kind}\` \\|`, "u"));
  const values = section(skill, "チームのファイル");
  assert.match(values, /^ {2}- `prs`、`closedPrs`：/mu);
  assert.match(values, /^ {2}- `chain`：/mu);
});

test("worker.md で、作業中に2つ目の assign を受けたら、今のタスクを報告してから取りかかる", () => {
  const run = section(worker, "割り当てられたタスクを実行する");
  assert.match(run, /作業中に2つ目の`assign`を受け取ったら、今のタスクを終えて報告（`done`か`blocked`）を送ってから、2つ目に取りかかる/u);
  assert.match(run, /報告は、タスクごとに別のメッセージで送る/u);
});
test("記録のスクリプトの使い方と、すべての操作を SKILL.md の表に持つ", () => {
  const record = section(skill, "記録のスクリプト");
  assert.match(record, /node <このSkillのディレクトリ>\/scripts\/team_update\.mjs <ルート> <チームIDか-> <操作> <引数>\.\.\./u);
  assert.match(record, /0は記録した、1は引数の誤りかファイルを読み書きできない、2は決まりに反するので記録しなかった/u);
  // スクリプトの先頭のコメントにある操作と、SKILL.md の表の操作が一致すること。
  const source = read(SKILL_DIR, "scripts", "team_update.mjs");
  const ops = [...source.matchAll(/^\/\/ {3}(todo (?:add|remove)|[a-z]+) /gmu)].map((m) => m[1]);
  assert.ok(ops.length >= 20, `スクリプトの操作を読み取れない: ${ops.join(", ")}`);
  const rows = [...record.slice(0, record.indexOf("### タスクの作成")).matchAll(/^\| `([a-z ]+)` \|/gmu)].map((m) => m[1]);
  assert.deepEqual([...rows].sort(), [...new Set(ops)].sort(), "SKILL.md の操作の表と、スクリプトの操作が違う");
  // 終了コード2では、標準エラーの理由に従う。利用者に尋ねる必要がある操作だけを一覧にし、その操作がスクリプトにあること。
  assert.match(record, /終了コード2で止まったら、標準エラーの理由に従って/u);
  const asked = record.slice(record.indexOf("利用者に示して扱いを尋ねる"), record.indexOf("`team.json`を手で書く場面は無い"));
  const listed = [...asked.matchAll(/`([a-z]+(?: [a-z]+)?)(?: --[a-z]+)?`/gu)].map((m) => m[1]);
  assert.ok(listed.length >= 7, `尋ねる操作を読み取れない: ${listed.join(", ")}`);
  for (const op of listed) assert.ok(ops.includes(op), `スクリプトに ${op} が無い`);
  // team.json を手で書く場面は無い。チームを作るときも create で書く。
  assert.match(record, /`team\.json`を手で書く場面は無い。チームを作るときも、`create`で書く/u);
  const handWrites = skill.split("\n").filter((l) => /手で(?:書|外|`gone`)/u.test(l) && !/手で書いて済ませない|手で書くと|手では書かず|手で書く場面は無い/u.test(l));
  assert.deepEqual(handWrites, []);
  assert.match(section(skill, "守る決まり"), /リーダーも、記録のスクリプトだけで書く/u);
  assert.doesNotMatch(section(skill, "チームのファイル"), /いつもファイル全体を書き直す/u);
});

test("リーダーの手順の記録を、記録のスクリプトの操作で行い、出力のメッセージを送る", () => {
  const steps = section(skill, "リーダーの手順");
  const line = (n) => steps.split("\n").find((l) => l.startsWith(`${n}. `));
  assert.match(steps, /1\. `create --leader <自分の名前> --ref <自分の参照> --sessions <2で取ったセッション名を,で区切ったもの> --invoked-as <呼ばれた名前>`を実行する/u);
  assert.match(steps, /`tasks\[\]`と`workers\[\]`は空になる/u);
  assert.match(steps, /切り分けたタスクを、`new`で1つずつ作る（「タスクの作成」）/u);
  assert.match(line(6), /欠番/u);
  assert.match(line(4), /5の`create`のあとに行う/u);
  assert.match(steps, /1\. `assign <タスクID>`を実行する.*`assign <タスクID> <ワーカーID>`にする/u);
  assert.match(steps, /2\. 出力の2行目と3行目を`assign`のメッセージとして/u);
  assert.match(steps, /`done <タスクID> <一言>`で記録し、続けて`check <タスクID>`で`delivery`と`goal`を書き直す/u);
  assert.match(line(12), /`blocked <タスクID> <一言>`で記録する/u);
  assert.match(line(12), /`answer <タスクID> \[<答え>\]`/u);
  assert.match(line(12), /`ask`で記録する/u);
  assert.match(line(15), /`status stopped`/u);
  assert.match(line(17), /`status done`/u);
  assert.match(section(skill, "参加の受け付け"), /`join <ワーカーID> <セッション名> <セッションのID> \[--ref <参照>\]`/u);
  assert.match(section(skill, "新しいタブの見つけ方と招待"), /`invite <ワーカーID> <セッション名> --ref <参照>`/u);
  assert.match(section(skill, "ワーカーがいなくなったとき"), /`gone <ワーカーID>`/u);
  // 実装状況の記録の表に、時点ごとの操作の列がある。
  const record = section(skill, "実装状況の記録");
  assert.match(record, /^\| 時点 \| 書く値 \| 操作 \|$/mu);
  for (const op of ["new", "commit", "pr", "merged", "close"]) assert.match(record, new RegExp(`\\| \`${op}\``, "u"), `実装状況の記録の表に ${op} が無い`);
  assert.match(record, /`close <タスクID> --hold <理由>`/u);
});

test("突き合わせの unrecorded-report と open-ask を、記録のスクリプトと報告のスクリプトで直す", () => {
  const script = section(skill, "突き合わせのスクリプト");
  const row = (kind) => script.split("\n").find((l) => l.startsWith(`| \`${kind}\` |`));
  assert.match(row("unrecorded-report"), /`join`、`done`、`blocked`の操作で記録する/u);
  assert.match(row("unrecorded-report"), /`discard <報告のファイル名>`/u);
  assert.match(row("open-ask"), /`team_report\.mjs <ルート> <チームID> --asks`の出力/u);
  assert.match(row("unchecked-done"), /`check <タスクID>`/u);
  assert.match(row("pr-merged"), /`merged --gh`/u);
});

test("判断待ちの事項を ask で記録し、答えは resolve、延ばしたら hold で ToDo に保留し、戻すときは --resume", () => {
  const asks = section(skill, "判断待ちの事項と保留");
  assert.match(asks, /`ask <タスクIDか-> <内容>`/u);
  assert.match(asks, /`ask <タスクID> --plan <Planのファイル>`/u);
  assert.match(asks, /`resolve <事項のID> <答えの要約>`/u);
  assert.match(asks, /`team_report\.mjs <ルート> <チームID> --asks`を実行し、出力が空でなければ、返答の最後に並べる/u);
  for (const v of ["keep", "drop", "hold"]) assert.match(asks, new RegExp(`\`--asks ${v}\``, "u"));
  const hold = section(skill, "保留");
  assert.match(hold, /`hold <事項のID> --summary <保留の理由>`/u);
  assert.match(hold, /`close <タスクID> --hold <理由>`/u);
  assert.match(hold, /返答のたびには尋ね直さない/u);
  assert.match(hold, /`todo remove <ToDoのID> --resume`/u);
  assert.match(hold, /元のチームが閉じていれば、`--resume`は終了コード2で止まる/u);
  assert.match(section(skill, "チームのファイル"), /- `asks\[\]`：.*`heldAs`/u);
});

test("報告の書き方の決まりと報告のスクリプトの節が、team_file.mjs と team_report.mjs に合う", () => {
  const rules = section(skill, "報告の書き方の決まり");
  assert.match(rules, /`- T55（WA04）：題名`の形にする/u);
  // ワーカー名の書き方は、team_file.mjs の workerLabel と同じ。
  const shared = read(SKILL_DIR, "scripts", "team_file.mjs");
  const formats = shared.match(/^\/\/ (WA04 \/ .*)$/mu)[1].split(" / ");
  for (const f of formats) assert.ok(rules.includes(f === "WA04" ? "`WA04`" : `（${f}）`), `報告の書き方の決まりに「${f}」が無い`);
  assert.match(rules, /`Copilot：WA03`/u);
  assert.match(rules, /node <このSkillのディレクトリ>\/scripts\/team_report\.mjs <ルート> <チームID> \[--asks\] \[--todos\]/u);
  // スクリプトが出す節を、すべて説明する。
  const report = read(SKILL_DIR, "scripts", "team_report.mjs");
  for (const name of ["利用者の答え待ち", "作業中", "進められない", "結果の確認待ち", "コミットかマージが残っている", "未割り当て", "空いているワーカー", "ToDo"]) {
    assert.ok(report.includes(`"${name}"`), `team_report.mjs に「${name}」の節が無い`);
    assert.match(rules, new RegExp(`^  - ${name}：`, "mu"), `報告の書き方の決まりに「${name}」の節の説明が無い`);
  }
  // まとめ（14、17、状況を確かめて）で報告のスクリプトを使う。
  const steps = section(skill, "リーダーの手順");
  for (const n of ["14", "17"]) assert.match(steps.split("\n").find((l) => l.startsWith(`${n}. `)), /報告のスクリプトの出力/u, `リーダーの手順の${n}で報告のスクリプトを使っていない`);
  assert.match(section(skill, "ワーカーがいなくなったとき"), /報告のスクリプトの出力を使う/u);
  assert.match(read(SKILL_DIR, "README.md"), /`T03（WA02）`のように担当のワーカーが付く/u);
});

test("ToDo は記録のスクリプトの todo add と todo remove で書き、保留の元を from と fromTeam に持つ", () => {
  const todo = section(skill, "ToDoの管理");
  for (const key of ["from", "fromTeam"]) assert.match(todo, new RegExp(`  - \`${key}\`：`, "u"), `SKILL.md に todos[].${key} の説明が無い`);
  assert.match(todo, /- `lastNumber`：/u);
  assert.match(todo, /手では書かず、記録のスクリプトの`todo add`と`todo remove`で書く/u);
  assert.doesNotMatch(todo, /書く直前に読み直し、ファイル全体を書き直す/u);
  assert.match(todo, /`todo remove <ToDoのID>`で`todo\.json`から外す/u);
  // 問題と対応方針は、summary に書かず、--problem と --approach で書く。
  assert.match(todo, /`todo add`の`--problem`と`--approach`で書き、`summary`には繰り返さない/u);
  assert.doesNotMatch(todo, /`summary`の先頭に書く/u);
  assert.match(todo, /`close --hold`は元のタスクの`problem`と`approach`を写す/u);
  const record = section(skill, "記録のスクリプト");
  for (const op of ["todo add", "hold"]) {
    const row = record.split("\n").find((l) => l.startsWith(`| \`${op}\` |`));
    assert.match(row, /\[--problem <問題>\] \[--approach <対応方針>\]/u, `操作の表の ${op} に --problem と --approach が無い`);
  }
});

test("進捗のペインの節が、報告の記録、リマインド、Askの節を説明する", () => {
  const pane = section(skill, "進捗のペイン（mod）");
  assert.match(pane, /`reports\/<受け取った日時>-<対象>-<種類>\.json`/u);
  assert.match(pane, /Askの節/u);
  assert.match(pane, /`報告あり（未記録）`/u);
  assert.match(pane, /プロンプトの文脈に添える/u);
  assert.match(section(skill, "チームのファイル"), /reports\/ +← 届いた報告/u);
});

test("リーダーのタブで呼ばれたスキルを delegate で委任し、委任しないスキルの一覧が SKILL.md、team_file.mjs、mod で一致する", async () => {
  const body = section(skill, "リーダーのタブで呼ばれたスキル");
  assert.match(body, /team_update\.mjs <ルート> <チームID> delegate --skill/u);
  assert.match(body, /リーダーで実行して/u);
  assert.match(body, /Copilotのワーカーに割り当てない/u);
  assert.match(section(skill, "守る決まり"), /「リーダーのタブで呼ばれたスキル」/u);
  assert.match(section(skill, "進捗のペイン（mod）"), /delegateSkills/u);
  const { KEEP_SKILLS } = await import("../plan-dispatch/scripts/team_file.mjs");
  const mod = read(ROOT, "mods", "plan-dispatch-view", "hooks", "register.tsx");
  const modList = mod.match(/^const KEEP_SKILLS = \[(.*)\]$/mu)?.[1];
  assert.ok(modList, "mod に KEEP_SKILLS が無い");
  assert.deepEqual(modList.split(",").map((s) => s.trim().replace(/^'|'$/gu, "")), KEEP_SKILLS);
  const listed = section(skill, "リーダーのタブで呼ばれたスキル").split("委任は、次の順に行う")[0];
  for (const name of KEEP_SKILLS) assert.match(listed, new RegExp(`\`${name}\``, "u"), `SKILL.md の委任しないスキルに ${name} が無い`);
});

test("task.md にスキルの呼び出しの節の注記があり、worker.md にスキルの呼び出しのタスクの手順（modが無いときを含む）がある", () => {
  assert.match(task, /「## スキルの呼び出し」の節は、記録のスクリプトの delegate だけが/u);
  const body = section(worker, "スキルの呼び出しのタスク");
  assert.match(body, /スキルを自分で呼ばずにターンを終える/u);
  assert.match(body, /Skillツールで、その呼び出し名と引数のスキルを呼ぶ/u);
  assert.match(body, /このタブで入力するよう利用者に頼んで/u);
});
