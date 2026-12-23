import { atom, read, update } from 'claude-code'
import type { Color, EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Ask, Delivery, Task, Team, Todo, TodoView, View, Worker } from '../types'

const PANE = 'plan-dispatch-view'
const TITLE = 'plan-dispatch'
// チームのディレクトリ。gitのメインの作業ツリーのルート（gitでなければセッションのプロジェクトのルート）からの位置。
// 相対パスは作業ディレクトリが基準になり、worktreeに移ると見失うので、使わない。
const DIR = 'plan/.dispatch'
// team.json を読み直す間隔。ファイルの変更を知らせる仕組みが無いので、数秒ごとに読む。
const INTERVAL_MS = 3000
// team.json の版。知らない版は表示せず、modの更新を促す。
const KNOWN_VERSION = 1
// Teamの節の行の1列目（項目名。最も長い「Progress:」）の幅（桁）。値の列は、残りの幅を使う。
const COLUMNS = [10]
// ワーカーは、セッション名（タブの見出しの名前）で表示する。ワーカーID（WA01など）はリーダーとワーカーの間の記号で、利用者はタブの名前で見分けるため。
// セッション名は、表示幅（全角2桁、半角1桁）がNAME_MAXを超えたら末尾を「…」にする。リンク（Markdown）は画面の側で切り詰められないので、ここで切る。
const NAME_MAX = 16
// Workerの節は、ワーカーを表の列として横に並べるので、ワーカーの名前はWORKER_NAME_MAX桁で省略する。Taskの行の右端の担当のワーカーも同じ長さにする。
const WORKER_NAME_MAX = 8
// Copilotのワーカーの team.json の session の値と、ペインに表示する名前。
const COPILOT_SESSION = 'copilot'
const COPILOT_NAME = 'Copilot'
// セッションが切れたCopilotのワーカー（session が copilot で status が gone）の、Workerの表の2行目の語。
// Copilotは、利用者がChat欄でセッションを開き直すか、新しいセッションに1行の指示を送るまで動かないので、空いているワーカーと見分ける。
const COPILOT_GONE_LABEL = '要再接続'
// Workerの表の2行目（担当中のタスク）。切れたCopilotのワーカーには「要再接続」を、担当中のタスクがあれば「要再接続（T44）」の形で書く。
// 状態を先に、タスクを括弧の中に書く。「T44：要再接続」の形では、再接続というタスクがあるように読めるため。
// Claude Codeのワーカーは、gone でも今までどおり担当中のタスクか「-」にする（タブを閉じたワーカーで、参加し直しを待つだけのため）。
const workerTaskCell = (w: Worker): string => {
  if (w.session === COPILOT_SESSION && w.status === 'gone') return w.task ? `${COPILOT_GONE_LABEL}（${w.task}）` : COPILOT_GONE_LABEL
  return w.task ?? '-'
}
const width = (c: string) => ((c.codePointAt(0) ?? 0) > 0xff ? 2 : 1)
function shorten(s: string, max = NAME_MAX): string {
  if ([...s].reduce((n, c) => n + width(c), 0) <= max) return s
  let out = ''
  let used = 0
  for (const c of s) {
    if (used + width(c) > max - 1) break
    out += c
    used += width(c)
  }
  return `${out}…`
}
// Skill の呼び出し名（スラッシュを除く）。入れ方で、コロンの前のプラグイン名が変わる（plan-dispatch:、ngram:、claude.aiからの同期の
// anthropic-skills: など）ので、名前を並べずに、コロンの後ろが plan-dispatch かで見分ける。プラグイン名が増えても、modを直さずに済むため。
const SKILL_NAME = /^(?:[^:\s]+:)?plan-dispatch$/u

const view = atom({ plugin: 'plan-dispatch-view', key: 'view' } as const, { kind: 'none', dir: DIR } as View, {
  shape: 'view-6',
})
const pinned = atom({ plugin: 'plan-dispatch-view', key: 'teamId' } as const, '', { shape: 'team-id-1' })
// ToDoの一覧。チームとは別に、plan/.dispatch/todo.json から読む。
const todos = atom({ plugin: 'plan-dispatch-view', key: 'todos' } as const, { kind: 'none' } as TodoView, { shape: 'todos-2' })
// リポジトリのGitHubのURL（https://github.com/<owner>/<repo>）。PRの番号をリンクにするために使う。GitHubでないか、読めなければ空。
const github = atom({ plugin: 'plan-dispatch-view', key: 'github' } as const, '', { shape: 'github-1' })
// ToDoのファイル（チームのディレクトリと同じ plan/.dispatch に、リポジトリで1つ置く）と、その版。
const TODO_FILE = 'todo.json'
const TODO_KNOWN_VERSION = 1
// ToDoの概要は、先頭の3行まで表示する（Skillで、概要を3行以内で書く決まり）。
const TODO_SUMMARY_LINES = 3

// ボタンからVS Codeのコマンドに渡す値の形。team.json の値をそのままシェル（Windowsの cmd.exe）に渡さないよう、この形のものだけを使う。
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

// タスクの実装状況（team.json の delivery）と、最後の段階（goal）。知らない値は、無いものとして扱う。
const DELIVERIES: readonly Delivery[] = ['planned', 'implemented', 'committed', 'merged']
const GOALS: readonly Delivery[] = ['planned', 'implemented', 'merged']
const DELIVERY_LABEL: Record<Delivery, string> = {
  planned: 'Plan済み',
  implemented: '実装済み',
  committed: 'コミット済み',
  merged: 'マージ済み',
}
// 実装状況の語。コミット済みでPRがあれば、PRの番号を示す。
// 実装済みとマージ済みでPRがあれば、語の後ろにPRの番号を添える（「マージ済み #40」）。Doneの節の行の右端に収めるため、
// 「PR」の語と括弧を省き、番号は先頭の PR_SHOWN 個までにして、残りは「ほか<件数>件」にまとめる。
const PR_SHOWN = 2
// 状況の語のうち、PRの番号の前に置く語と、表示するPRの番号と、省いた数。PRの番号を添えない語なら null。
// コミット済みは、今までどおり「PR」の語で始め、番号をすべて示す。
function prParts(t: Task): { head: string; shown: number[]; more: number } | null {
  if (t.prs.length === 0) return null
  if (t.delivery === 'committed') return { head: 'PR ', shown: t.prs, more: 0 }
  if (t.delivery === 'merged' || t.delivery === 'implemented') {
    return { head: `${DELIVERY_LABEL[t.delivery]} `, shown: t.prs.slice(0, PR_SHOWN), more: Math.max(0, t.prs.length - PR_SHOWN) }
  }
  return null
}
const moreLabel = (more: number) => (more > 0 ? ` ほか${more}件` : '')
const partsLabel = (pr: { head: string; shown: number[]; more: number }) => `${pr.head}${pr.shown.map(n => `#${n}`).join(', ')}${moreLabel(pr.more)}`
const deliveryLabel = (t: Task): string => {
  const pr = prParts(t)
  return pr ? partsLabel(pr) : DELIVERY_LABEL[t.delivery ?? 'planned']
}
// マージされずに閉じられたPRのまま、Doneに移したタスクの右端の語（「未マージ #61」）。当てはまらなければ null。
// 別のPRでマージ済みになったタスクは、実装状況の語にする。
function unmergedParts(t: Task): { head: string; shown: number[]; more: number } | null {
  if (!t.closed || t.closedPrs.length === 0 || t.delivery === 'merged') return null
  return { head: '未マージ ', shown: t.closedPrs.slice(0, PR_SHOWN), more: Math.max(0, t.closedPrs.length - PR_SHOWN) }
}
// Doneの節に移すタスク。作業が終わり（status が done）マージ済みのものと、closed が付いたもの。
// closed は、リーダーが、結果のすべてをToDoに移したときと、利用者が完了か保留を指示したときに付ける。一連のタスク（chain）は、
// マージしたときにSkillのスクリプトが付ける。結果をほかのタスクに引き継いだだけでは付けず、状況の行に引き継ぎ先を示す（situationNote 関数）。
// 保留は作業を終えていないことがあるので、closed は status を問わずに見る。
// コミットの対象が無いタスク（goal が planned か implemented）は、最後の段階まで進んでも、closed が付くまでTaskの節に残す。
const isClosed = (t: Task): boolean => (t.status === 'done' && t.delivery === 'merged') || t.closed
// Doneの節に表示するタスクの数の上限（設定の doneLimit）。1以上の整数でなければ、既定の20にする。
const DONE_LIMIT = 20
const limitOf = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : DONE_LIMIT)
// Doneの節の並び。Doneに移した日時（doneAt）の新しい順にし、日時の無いタスク（今までの team.json）は、
// 日時のあるタスクより古いものとして後ろに置き、その中ではタスクIDの大きい順にする。
const idNumber = (id: string) => Number(id.replace(/^\D+/u, '')) || 0
function byDoneAt(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    if (a.doneAt !== null && b.doneAt !== null) return b.doneAt - a.doneAt || idNumber(b.id) - idNumber(a.id)
    if (a.doneAt !== null) return -1
    if (b.doneAt !== null) return 1
    return idNumber(b.id) - idNumber(a.id)
  })
}
// 保留したタスク。リーダーは、保留にしたタスクの note を「保留：<理由>」にする（SKILL.mdの「実装状況の記録」の7）。
const isOnHold = (t: Task): boolean => /^保留[：:]/u.test(t.note)
// 作業が終わっていないタスクの状況の語。作業を終えるまでは、実装状況（delivery）ではなく作業の状態を示す。
const WORK_LABEL: Record<string, string> = { pending: '未着手', assigned: '作業中', blocked: '進められない' }
// 状況の行の括弧の語。modのREADMEの「状況の語の一覧」の表を正とし、語はこの定数の中のものだけを使う。
// 2つ以上に当たるときは、situationNote 関数が表の優先の順（答え待ち、引き継ぎ、完了待ち、そのほか）で1つを選ぶ。
const SITUATION_NOTE = {
  ask: (ids: string) => `（${ids}の答え待ち）`,
  handoff: (id: string) => `（${id}へ引き継ぎ）`,
  waiting: (ids: string) => `（${ids}の完了待ち）`,
  review: '（結果の確認待ち）',
  commit: '（コミットの指示待ち）',
  merge: '（マージ待ち）',
}
// 括弧の中に並べるIDの数の上限。PRの番号と同じく先頭の PR_SHOWN 個にし、残りは「ほか<件数>件」にまとめる。
const idsLabel = (ids: string[]) =>
  `${ids.slice(0, PR_SHOWN).join('、')}${ids.length > PR_SHOWN ? `ほか${ids.length - PR_SHOWN}件` : ''}`
// 同じ一連のタスク（chain）で、tasks の中で t の直後にあるタスク。一連のタスクでないか、後ろが無ければ undefined。
function chainNext(t: Task, tasks: Task[]): Task | undefined {
  if (t.chain === '') return undefined
  return tasks.slice(tasks.indexOf(t) + 1).find(x => x.chain === t.chain)
}
// 状況の行の括弧の語。どれにも当たらなければ空。
function situationNote(t: Task, team: Team): string {
  const asks = team.asks.filter(a => a.task === t.id).map(a => a.id)
  if (asks.length > 0) return SITUATION_NOTE.ask(idsLabel(asks))
  // コミットの対象が無いタスクが最後の段階まで進んだもの。続くタスクがあれば引き継ぎ先を、無ければ利用者の確認を待っていることを示す。
  const last = t.status === 'done' && t.delivery === t.goal && t.goal !== 'merged'
  const next = last ? chainNext(t, team.tasks) : undefined
  if (next !== undefined) return SITUATION_NOTE.handoff(next.id)
  if (t.status === 'pending') {
    // 終わっていない先のタスク。team.json に無いタスクも、Skillの割り当ての判定と同じく終わっていないものとする。
    const waiting = t.dependsOn.filter(d => {
      const x = team.tasks.find(y => y.id === d)
      return x === undefined || (x.status !== 'done' && !x.closed)
    })
    if (waiting.length > 0) return SITUATION_NOTE.waiting(idsLabel(waiting))
  }
  if (last) return SITUATION_NOTE.review
  if (t.status === 'done' && t.delivery === 'implemented' && t.goal === 'merged' && t.prs.length === 0) return SITUATION_NOTE.commit
  if (t.delivery === 'committed' && t.prs.length > 0) return SITUATION_NOTE.merge
  return ''
}
// 状況の行の語。作業を終えたタスクは実装状況、終えていないタスクは作業の状態に、括弧の語を添える。
// 実装状況の無いチームでは null（行を描かない）。
function situationOf(t: Task, team: Team): string | null {
  if (t.delivery === null) return null
  const stage = t.status !== 'done' ? (WORK_LABEL[t.status] ?? t.status) : deliveryLabel(t)
  return `${stage}${situationNote(t, team)}`
}
// Doneの節の行の右端の語。保留は「保留」、PRをマージせずに閉じたタスクは「未マージ」とPRの番号、
// 作業を終えたタスクは実装状況、作業を終えずに完了とされたタスクは「完了」。
function closedLabel(t: Task): string {
  if (isOnHold(t)) return '保留'
  const unmerged = unmergedParts(t)
  if (unmerged !== null) return partsLabel(unmerged)
  if (t.status === 'done' && t.delivery !== null) return deliveryLabel(t)
  return '完了'
}

// セッションのタブを開くURI。セッションIDはSESSION_IDの形のものだけを渡すので、シェルで解釈される文字は入らない。
const sessionUri = (sessionId: string) => `vscode://anthropic.claude-code/open?session=${sessionId}`

// ペインのジャンプは、ボタンではなくMarkdownのリンクとして描く（VS Code拡張のボタンは目立ちすぎるため）。
// Markdownのリンクは https: でないと描かれないので、どこにもつながらない .invalid のURLにセッションIDを入れ、押されたらmodが取り出して開く。
const JUMP_PREFIX = 'https://plan-dispatch.invalid/session/'
const jumpHref = (sessionId: string) => `${JUMP_PREFIX}${sessionId}`
const sessionOfHref = (href: string) => (href.startsWith(JUMP_PREFIX) ? href.slice(JUMP_PREFIX.length) : '')
// リンクの文字（タスクの題名など）に含まれるMarkdownの記号を、そのまま描くようにエスケープする。
const escapeMarkdown = (s: string) => s.replace(/[\\`*_[\]()#+\-.!|<>~]/gu, c => `\\${c}`)

// VS CodeのCLI（code）を実行する。Windows（ルートがドライブ名で始まる）では、code.cmd を cmd.exe で実行する。
// cmd.exe は引数を解釈し直すので、args には、形を確かめた値（SESSION_ID、SAFE_PLAN_PATH）だけを渡す。
async function runCode($: EngineInterface, args: string[], root: string): Promise<void> {
  const argv = /^[A-Za-z]:\//u.test(root) ? ['cmd.exe', '/d', '/c', 'code', ...args] : ['code', ...args]
  try {
    const r = await $.process.run(argv, { timeoutMs: 20000 })
    if (r.exitCode !== 0) {
      await $.ui.toast(`VS Codeのコマンドcodeが失敗しました（終了コード${r.exitCode}）。${r.stderr.trim()}`)
    }
  } catch (err) {
    await $.ui.toast(`VS Codeのコマンドcodeを実行できません。${String(err)}`)
  }
}

// URIを、VS CodeのCLI（code --open-url）で開く。ペインのリンクは https: 以外を開けず、explorer.exe 経由では
// Claude Code の拡張のURIが届かないため。
const openUri = ($: EngineInterface, uri: string, root: string) => runCode($, ['--open-url', uri], root)

// ToDoのPlanのファイルと、Doneの節のタスクのファイルのリンク。押されたら、modがパスを取り出し、VS Codeのエディタで開く
// （Markdownのリンクは https: でないと描かれないため）。
const PLAN_PREFIX = 'https://plan-dispatch.invalid/plan/'
const planHref = (path: string) => `${PLAN_PREFIX}${encodeURIComponent(path)}`
function planOfHref(href: string): string {
  if (!href.startsWith(PLAN_PREFIX)) return ''
  try {
    return decodeURIComponent(href.slice(PLAN_PREFIX.length))
  } catch {
    return ''
  }
}
// パスの最後のファイル名。区切りは「/」と「\」の両方。
const fileName = (path: string) => path.split(/[\\/]/u).filter(s => s !== '').at(-1) ?? path
// リンクにするPlanのパスの形。ルートからの相対パスで、文字、数字、「_」「.」「-」と区切り（「/」「\」）だけからなり、「..」の段を含まないもの。
// cmd.exe に渡すので、空白や「&」などの記号を含むパスはリンクにせず、文字で描く。
const SAFE_PLAN_PATH = /^(?![\\/])(?![A-Za-z]:)(?!.*(?:^|[\\/])\.\.(?:[\\/]|$))[\p{L}\p{N}_.\-\\/]+$/u
// ルートからの相対パスのファイル（Planかタスクのファイル）を、VS Codeのエディタで開く（code -r）。
// ファイルが無ければ、トーストで知らせる。what は、トーストに書くファイルの種類（「Plan」「タスク」）。
async function openFile($: EngineInterface, path: string, what: string): Promise<void> {
  if (!SAFE_PLAN_PATH.test(path)) return
  const root = rootOf(await dispatchDir($))
  const file = `${root}/${path.replace(/\\/gu, '/')}`
  if (!(await $.fs.exists(file).catch(() => false))) {
    await $.ui.toast(`${what}のファイルがありません（${file}）。`)
    return
  }
  await runCode($, ['-r', file], root)
}
// タスクIDの形（T01、T001）。この形のものだけを、タスクのファイルのパスに入れる。
const TASK_ID = /^T\d{2,3}$/u
// タスクのファイルの、ルートからの相対パス（チームのディレクトリの下の tasks ディレクトリの「<タスクID>.md」）。
// modはこのパスをエディタに渡すだけで、ファイルの中身は読まない（ペインの表示は team.json の値だけで描く）。
const taskPath = (teamDir: string, taskId: string) => `${DIR}/${fileName(teamDir)}/tasks/${taskId}.md`

// gitの設定（.git/config）の remote "origin" の url から、GitHubのリポジトリのURLを作る。
// git@github.com:<owner>/<repo>.git、ssh://git@github.com/<owner>/<repo>.git、https://github.com/<owner>/<repo>(.git) を受け付ける。
// GitHubでないか、origin が無ければ空にする。
function githubOf(config: string): string {
  let inOrigin = false
  for (const raw of config.split(/\r?\n/u)) {
    const line = raw.trim()
    if (line.startsWith('[')) {
      inOrigin = /^\[remote\s+"origin"\]$/u.test(line)
      continue
    }
    const url = inOrigin ? line.match(/^url\s*=\s*(.+)$/u)?.[1]?.trim() : undefined
    if (url === undefined) continue
    const m = url.match(
      /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^@/]+@)?github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/u,
    )
    return m ? `https://github.com/${m[1]}/${m[2]}` : ''
  }
  return ''
}

// 状態の表示の語と色。色はテーマの色の名前で指定し、利用者のテーマ（ライトとダーク）に合わせる。
type Status = { label: string; color?: Color }
const TEAM_STATUS: Record<string, Status> = {
  active: { label: 'Active', color: 'suggestion' },
  done: { label: 'Done', color: 'success' },
  stopped: { label: 'Stopped', color: 'warning' },
}
// 知らない状態は、そのままの語を色なしで表示する。
const statusOf = (table: Record<string, Status>, key: string): Status => table[key] ?? { label: key }

// ワーカーとタスクの状態の色。VS Code拡張のタブのアイコンの点の色と意味をそろえる。ペインでは同じ意味の絵文字（DOT_EMOJI）で示し、依存関係の図ではこの色で塗る。
// タブのアイコンは、ターンを終えて未読ならオレンジ（#D97757）、権限の確認など利用者の応答を待っていれば青（#3B82F6）になる。
// そこで、作業を終えて報告済み（結果を見る段階）をオレンジ、blockedで答えを待っているのを青にし、作業中は緑にする。
const DOT = {
  working: '#2f8f5b',
  done: '#D97757',
  waiting: '#3B82F6',
  none: '#8a8f98',
  gone: '#c94040',
  // Doneの節に移したタスク。GitHubがマージしたPRに使う紫にそろえる。タブのアイコンには紫の点が無いので、意味が重ならない。
  closed: '#8250df',
} as const
type Dot = keyof typeof DOT
// Workerの節はMarkdownの表で描き、Markdownでは文字に色を付けられないので、状態は同じ意味の色の絵文字で示す。
// Taskの節も、Workerの表とそろえて同じ絵文字にする。
const DOT_EMOJI: Record<Dot, string> = { working: '🟢', done: '🟠', waiting: '🔵', none: '⚪', gone: '🔴', closed: '🟣' }
// Workerの表のセルの左右の余白。改行なしの空白（U+00A0）2つ。
const CELL_PAD = '  '
const TASK_DOT: Record<string, Dot> = { pending: 'none', assigned: 'working', done: 'done', blocked: 'waiting' }
const taskDot = (t: Task): Dot => (isClosed(t) ? 'closed' : (TASK_DOT[t.status] ?? 'none'))
// ワーカーの状態。担当中のタスクがblockedなら青、作業中なら緑、終えたタスクがあって次を待っていればオレンジ。
// つながっていないワーカー（リーダーが gone を記録したか、modがセッションの一覧に無いと見つけた。offline）は赤。
function workerDot(w: Worker, tasks: Task[], offline = false): Dot {
  if (w.status === 'gone' || offline) return 'gone'
  if (w.status === 'working') return tasks.find(t => t.id === w.task)?.status === 'blocked' ? 'waiting' : 'working'
  if (w.status === 'idle' && tasks.some(t => t.worker === w.id && t.status === 'done')) return 'done'
  return 'none'
}

// 依存関係の図のノードの色。DOTの色にする。SVGは画像として描かれ、テーマの色の名前を使えないので、色の値で指定する。
// 進行中、完了、判断待ち、Doneに移したタスクは塗りつぶして白い字にする。未着手と知らない状態は枠だけにして、塗りつぶしたものと見分けやすくする。
const GRAPH_FILL: Partial<Record<Dot, string>> = { working: DOT.working, done: DOT.done, waiting: DOT.waiting, closed: DOT.closed }
const GRAPH_GRAY = '#8a8f98'
// ノードの大きさと間隔（ピクセル）。ノードには、1行目に「タスクID:」、2行目に題名を書く。
// ノードの幅は、最も長い題名に合わせてそろえる（題名は18文字以内の決まりなので、最大でおよそ200ピクセル）。
const NODE_MIN_W = 56
const NODE_H = 40
const NODE_PAD_X = 8
// 題名の文字の大きさ（ピクセル）と、幅の見積もり。全角は文字の大きさと同じ幅、半角は等幅のフォントのおよそ0.6倍の幅とする。
const TITLE_SIZE = 11
const textWidth = (s: string, size: number) => [...s].reduce((w, c) => w + ((c.codePointAt(0) ?? 0) > 0xff ? size : size * 0.6), 0)
const GAP_X = 32
const GAP_Y = 10
const PAD = 2

// 依存関係の図に描くタスク。終わったタスクのうち、終わっていないタスクが直接にも間接にも依存していないものを外す。
// 終わったタスクどうしがつながっているだけなら、どちらも外す。終わっていないタスクの依存先は、どこに依存しているかが分かるように残す。
// 「終わった」は、実装状況のあるチームではDoneの節に移したタスク、実装状況の無いチーム（今までの team.json）では作業を終えたタスクとする。
function graphTasks(team: Team): Task[] {
  const finished = (t: Task) => (team.tracked ? isClosed(t) : t.status === 'done' || t.closed)
  const byId = new Map(team.tasks.map(t => [t.id, t]))
  const keep = new Set<string>()
  const visit = (id: string) => {
    if (keep.has(id) || !byId.has(id)) return
    keep.add(id)
    for (const d of byId.get(id)!.dependsOn) visit(d)
  }
  for (const t of team.tasks) if (!finished(t)) visit(t.id)
  return team.tasks.filter(t => keep.has(t.id))
}

const escapeXml = (s: string) =>
  s.replace(/[&<>"]/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

// 依存関係の図のSVG。依存の無いタスクを左端の列に置き、各タスクを依存先のうち最も右の列の、1つ右の列に置く。
// 依存先が完了した矢印は実線、未完了の矢印は破線にして、着手できるタスクを見分けられるようにする。
// 依存が1つも無ければ null を返す（図を描かない）。存在しないタスクIDへの依存は無視する。
function dependencyGraph(tasks: Task[]): { source: string; alt: string; width: number; height: number } | null {
  const byId = new Map(tasks.map(t => [t.id, t]))
  const edges = tasks.flatMap(t => t.dependsOn.filter(d => byId.has(d) && d !== t.id).map(d => ({ from: d, to: t.id })))
  if (edges.length === 0) return null

  // 列の番号。循環があれば、たどっている途中のタスクを0列目とみなして打ち切る。
  const layer = new Map<string, number>()
  const visiting = new Set<string>()
  const layerOf = (id: string): number => {
    const known = layer.get(id)
    if (known !== undefined) return known
    if (visiting.has(id)) return 0
    visiting.add(id)
    const deps = byId.get(id)?.dependsOn.filter(d => byId.has(d) && d !== id) ?? []
    const n = deps.length === 0 ? 0 : Math.max(...deps.map(layerOf)) + 1
    visiting.delete(id)
    layer.set(id, n)
    return n
  }
  for (const t of tasks) layerOf(t.id)
  // 依存されるタスクは、依存元のうち最も左の列の、1つ左の列まで右に寄せる。
  // 依存の無いタスクが左端に残ると、遠くの列への長い矢印がほかのノードを横切るため。右の列から順に決める。
  const outgoing = (id: string) => edges.filter(e => e.from === id).map(e => e.to)
  for (const t of [...tasks].sort((a, b) => layer.get(b.id)! - layer.get(a.id)!)) {
    const children = outgoing(t.id)
    if (children.length === 0) continue
    const latest = Math.min(...children.map(c => layer.get(c)!)) - 1
    if (latest > layer.get(t.id)!) layer.set(t.id, latest)
  }

  // 列の中の順。左端の列はタスクの順、ほかの列は依存先の行の平均の順にして、矢印の交差を減らす。依存先の無いタスクは列の最後に置く。
  const columns: string[][] = []
  for (const t of tasks) (columns[layer.get(t.id)!] ??= []).push(t.id)
  const row = new Map<string, number>()
  columns.forEach((ids, c) => {
    if (c > 0) {
      const center = (id: string) => {
        const rows = (byId.get(id)?.dependsOn ?? []).map(d => row.get(d)).filter((r): r is number => r !== undefined)
        return rows.length === 0 ? Infinity : rows.reduce((a, b) => a + b, 0) / rows.length
      }
      ids.sort((a, b) => center(a) - center(b))
    }
    ids.forEach((id, r) => row.set(id, r))
  })

  const NODE_W = Math.ceil(Math.max(NODE_MIN_W, ...tasks.map(t => textWidth(t.title, TITLE_SIZE) + NODE_PAD_X * 2)))
  const pos = new Map<string, { x: number; y: number }>()
  columns.forEach((ids, c) =>
    ids.forEach((id, r) => pos.set(id, { x: PAD + c * (NODE_W + GAP_X), y: PAD + r * (NODE_H + GAP_Y) })),
  )
  const width = PAD * 2 + columns.length * NODE_W + (columns.length - 1) * GAP_X
  // 循環があると空の列ができることがあるので、reduce で空の列を飛ばす。
  const height = PAD * 2 + columns.reduce((m, ids) => Math.max(m, ids.length), 0) * (NODE_H + GAP_Y) - GAP_Y

  // 1つのノードに複数の矢印が出入りするときは、付け根を縦に散らして、重ならないようにする。相手のノードの上下の順に並べる。
  const port = (id: string, others: string[], other: string) => {
    const sorted = [...others].sort((a, b) => pos.get(a)!.y - pos.get(b)!.y)
    const i = sorted.indexOf(other)
    return pos.get(id)!.y + (NODE_H * (i + 1)) / (sorted.length + 1)
  }
  const incoming = (id: string) => edges.filter(e => e.to === id).map(e => e.from)
  const lines = edges.map(({ from, to }) => {
    const x1 = pos.get(from)!.x + NODE_W
    const y1 = port(from, outgoing(from), to)
    const x2 = pos.get(to)!.x - 1
    const y2 = port(to, incoming(to), from)
    const mid = (x1 + x2) / 2
    const dash = byId.get(from)?.status === 'done' ? '' : ' stroke-dasharray="4 3"'
    return `<path d="M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}" fill="none" stroke="${GRAPH_GRAY}" stroke-width="1.5"${dash} marker-end="url(#arrow)"/>`
  })
  const nodes = tasks.map(t => {
    const { x, y } = pos.get(t.id)!
    const fill = GRAPH_FILL[taskDot(t)]
    const rect = fill
      ? `<rect x="${x}" y="${y}" width="${NODE_W}" height="${NODE_H}" rx="6" fill="${fill}"/>`
      : `<rect x="${x + 0.75}" y="${y + 0.75}" width="${NODE_W - 1.5}" height="${NODE_H - 1.5}" rx="6" fill="none" stroke="${GRAPH_GRAY}" stroke-width="1.5"/>`
    const color = fill ? '#ffffff' : GRAPH_GRAY
    const label =
      `<text x="${x + NODE_W / 2}" y="${y + 13}" fill="${color}">${escapeXml(t.id)}:</text>` +
      `<text x="${x + NODE_W / 2}" y="${y + 28}" fill="${color}" font-size="${TITLE_SIZE}" font-weight="400">${escapeXml(t.title)}</text>`
    return rect + label
  })
  const source = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><marker id="arrow" viewBox="0 0 8 8" refX="8" refY="4" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="${GRAPH_GRAY}"/></marker></defs>`,
    `<g font-family="ui-monospace, Menlo, Consolas, monospace" font-size="12" font-weight="600" text-anchor="middle" dominant-baseline="central">`,
    ...lines,
    ...nodes,
    '</g></svg>',
  ].join('')
  const alt = `タスクの依存関係：${edges.map(e => `${e.to}は${e.from}に依存`).join('、')}`
  return { source, alt, width, height }
}

// ワーカーID（`W`、チームの文字、番号）。番号は数として比べる（文字列の比較では、`WA100`が`WA99`より前になるため）。
const WORKER_ID = /^W([A-Z]+)(\d+)$/u
// ペインに並べるワーカーの順。Claude Codeのワーカーを左からIDの順に、Copilotのワーカーを右端にIDの順に置く。
// IDを読み取れないワーカーは、それぞれの組の後ろに、team.json の順のまま置く（Array.prototype.sort は安定ソート）。
// 描くときに並べるだけで、team.json の workers[] の順は変えない。
function compareWorkers(a: Worker, b: Worker): number {
  const copilot = (w: Worker) => (w.session === COPILOT_SESSION ? 1 : 0)
  if (copilot(a) !== copilot(b)) return copilot(a) - copilot(b)
  const ma = WORKER_ID.exec(a.id)
  const mb = WORKER_ID.exec(b.id)
  if (ma === null || mb === null) return (ma === null ? 1 : 0) - (mb === null ? 1 : 0)
  if (ma[1] !== mb[1]) return ma[1]!.length - mb[1]!.length || (ma[1]! < mb[1]! ? -1 : 1)
  return Number(ma[2]) - Number(mb[2])
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '')
// 1行で書く値（問題と対応方針）。改行が入っていたら、空白に置き換えて1行にする。
const oneLine = (v: unknown): string => text(v).replace(/\s*\r?\n\s*/gu, ' ').trim()

// team.json の値から、表示に使う部分だけを取り出す。欠けた値は空にする。
function toTeam(data: Record<string, unknown>): Team {
  const list = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : []
  const workers: Worker[] = list(data.workers).map(w => ({
    id: text(w.id),
    session: text(w.session),
    sessionId: text(w.sessionId),
    status: text(w.status),
    task: typeof w.task === 'string' && w.task !== '' ? w.task : null,
  })).sort(compareWorkers)
  const parsed = list(data.tasks).map(t => {
    const status = text(t.status)
    const delivery = DELIVERIES.find(d => d === t.delivery) ?? null
    return {
      id: text(t.id),
      title: text(t.title),
      status,
      worker: typeof t.worker === 'string' && t.worker !== '' ? t.worker : null,
      dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.filter((d): d is string => typeof d === 'string') : [],
      chain: text(t.chain),
      note: text(t.note).trim(),
      problem: oneLine(t.problem),
      approach: oneLine(t.approach),
      delivery,
      goal: GOALS.find(g => g === t.goal) ?? 'merged',
      prs: Array.isArray(t.prs) ? t.prs.filter((n): n is number => Number.isInteger(n) && n > 0) : [],
      closedPrs: Array.isArray(t.closedPrs) ? t.closedPrs.filter((n): n is number => Number.isInteger(n) && n > 0) : [],
      closed: t.closed === true,
      // Doneの節に移した日時（ミリ秒）。無いか、日時として読めなければ null。
      doneAt: typeof t.doneAt === 'string' && !Number.isNaN(Date.parse(t.doneAt)) ? Date.parse(t.doneAt) : null,
    }
  })
  // どのタスクにも delivery が無い team.json（modの0.4.0までのSkillが書いたもの）は、今までの表示にする（tracked が false）。
  // 一部のタスクだけにあるとき（modを更新する前に作ったチームに、タスクを足したとき）は、無いタスクを、
  // status が done なら実装済み、それ以外ならPlan済みとみなす。
  const tracked = parsed.some(t => t.delivery !== null)
  const tasks: Task[] = parsed.map(t => ({
    ...t,
    delivery: t.delivery ?? (tracked ? (t.status === 'done' ? 'implemented' : 'planned') : null),
  }))
  // 答えを待っている事項。答えが空で、保留（heldAs）にしていないもの（team_file.mjs の isOpenAsk と同じ条件）。
  const asks: Ask[] = list(data.asks)
    .filter(a => typeof a.id === 'string' && (typeof a.answer !== 'string' || a.answer === '') && !a.heldAs)
    .map(a => ({ id: text(a.id), task: text(a.task), text: oneLine(a.text), askedAt: text(a.askedAt) }))
  return {
    teamId: text(data.teamId),
    status: text(data.status),
    leader: text(data.leader),
    leaderSessionId: text(data.leaderSessionId),
    workers,
    tasks,
    asks,
    tracked,
    updatedAt: text(data.updatedAt),
  }
}

// 読み直しのタイマー。ペインを開いたときに始め、閉じたときに止める。modを読み直すと、作り直される。
let timer: { cancel: () => void } | undefined

// ---- ワーカーのつながりの確認 ----
// ペインを開いている間、同じマシンのセッションの一覧（ListAgents ツール）を読み、team.json のワーカーと照らし合わせる。
// 続けて MISSES_TO_OFFLINE 回、一覧に無かったワーカーを、つながっていないものとして gone と同じ赤で示す。
// 1回だけで決めないのは、一時的に一覧から外れたワーカーを、つながっていないと誤って示さないため。
// 結果はmodの変数に持ち、team.json にも $.state にも書かない。modを読み直すと消え、次の読み取りまで、つながりを表示しない。
// 一覧の行には、セッションのID（team.json の sessionId）が無い（Claude Code 2.1.355で確かめた）ので、ref と名前で照らし合わせる。
// 一覧を読む間隔。team.json の読み直しの CHECK_EVERY 回に1回（30秒ごと）にする。1回の読み取りは、およそ0.1秒で終わる。
const CHECK_EVERY = 10
const MISSES_TO_OFFLINE = 2
type LinkTarget = { id: string; session: string; ref: string }
// 照らし合わせるワーカー。refresh 関数が、表示するチームの team.json から決める。チームを表示していなければ null。
let linkTargets: { teamId: string; workers: LinkTarget[] } | null = null
// 照らし合わせの結果。ワーカーIDごとの続けて一覧に無かった回数と、つながっていないワーカーのID。null なら、つながりを表示しない。
let links: { teamId: string; misses: Map<string, number>; offline: Set<string> } | null = null
// 一覧を読んでいる間の印。読み取りが次の間隔までに終わらなくても、重ねて読まない。
let checking = false
let ticks = 0

// 照らし合わせるワーカー。Copilotのワーカー（一覧に出ない）、参加前（invited）と gone のワーカー、
// 照らし合わせる値（ref と sessionId）の無いワーカー、このタブ自身（一覧は呼んだセッションを出さない）は除く。
function linkTargetsOf(record: Record<string, unknown>, self: string): LinkTarget[] {
  const workers = Array.isArray(record.workers) ? record.workers : []
  return workers
    .filter((w): w is Record<string, unknown> => typeof w === 'object' && w !== null)
    .filter(w => text(w.session) !== COPILOT_SESSION && (w.status === 'working' || w.status === 'idle'))
    .filter(w => (text(w.sessionId) !== '' || text(w.ref) !== '') && !(self !== '' && w.sessionId === self))
    .map(w => ({ id: text(w.id), session: text(w.session), ref: text(w.ref) }))
}

type AgentRow = { name: string; ref: string }
// ListAgents の結果から、セッションの行（kind が sessions の節の行）を取り出す。失敗したときと、構造化した行の無い結果は null。
// 一覧に誰もいないとき（nobodyListed）は、空の配列にする。
function agentRowsOf(r: unknown): AgentRow[] | null {
  if (typeof r !== 'object' || r === null) return null
  const call = r as { result?: unknown; isError?: unknown; deny?: unknown }
  if (call.deny !== undefined || call.isError === true) return null
  if (typeof call.result !== 'object' || call.result === null) return null
  const result = call.result as { sections?: unknown; nobodyListed?: unknown }
  if (!Array.isArray(result.sections)) return typeof result.nobodyListed === 'string' ? [] : null
  return result.sections
    .filter((s): s is { kind: unknown; rows?: unknown } => typeof s === 'object' && s !== null && (s as { kind?: unknown }).kind === 'sessions')
    .flatMap(s => (Array.isArray(s.rows) ? s.rows : []))
    .filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
    .map(row => ({ name: text(row.name), ref: text(row.ref) }))
}

// ワーカーを一覧の行と照らし合わせる。ref が同じ行か、セッション名が同じでその名前の行が1つだけなら、つながっている。
// 同じ名前の行が2つ以上あれば、どちらのセッションか分からないので、名前では照らし合わせない。
function judgeLinks(prev: typeof links, targets: NonNullable<typeof linkTargets>, rows: AgentRow[]): NonNullable<typeof links> {
  const misses = new Map<string, number>()
  for (const w of targets.workers) {
    const byRef = w.ref !== '' && rows.some(r => r.ref === w.ref)
    const byName = w.session !== '' && rows.filter(r => r.name === w.session).length === 1
    if (byRef || byName) continue
    const before = prev !== null && prev.teamId === targets.teamId ? (prev.misses.get(w.id) ?? 0) : 0
    misses.set(w.id, before + 1)
  }
  const offline = new Set([...misses].filter(([, n]) => n >= MISSES_TO_OFFLINE).map(([id]) => id))
  return { teamId: targets.teamId, misses, offline }
}

// 照らし合わせの結果を置き換え、表示が変わるときだけペインを描き直す。
function setLinks($: EngineInterface, next: typeof links): void {
  const shown = (l: typeof links) => (l === null ? '' : `${l.teamId}:${[...l.offline].sort().join(',')}`)
  const changed = shown(links) !== shown(next)
  links = next
  if (changed) $.ui.invalidate('ui.render')
}

// セッションの一覧を読み、照らし合わせの結果を更新する。ツールが無いときと、失敗したときは、結果を消す（つながりを表示しない）。
async function checkLinks($: EngineInterface): Promise<void> {
  const targets = linkTargets
  if (checking) return
  if (targets === null) {
    setLinks($, null)
    return
  }
  checking = true
  try {
    const rows = agentRowsOf(await $.tool.call({ tool: 'ListAgents' }))
    // 読んでいる間に表示するチームが変わったら、結果を使わない。
    setLinks($, rows === null || linkTargets?.teamId !== targets.teamId ? null : judgeLinks(links, targets, rows))
  } catch {
    setLinks($, null)
  } finally {
    checking = false
  }
}

// チームのディレクトリの絶対パス。worktreeの中のセッションでも、メインの作業ツリーのものを使う（リーダーもそこに書く）。
// gitのメインの作業ツリーのルートは、エンジンが答えたリポジトリのルート（$.session.repo()）か、答えないときはセッションの
// プロジェクトのルートから、.git をたどって求める。$.session.repo() の root は、型定義ではworktreeの中でもメインの作業ツリーの
// ルートだが、Claude Code 2.1.332 のVS Code拡張で、リポジトリのフォルダーの外に作ったworktreeのセッションでは、worktreeの
// フォルダーを返した。Skillは、ルートを git worktree list --porcelain の最初の行と決めているので、同じ結果にする。
async function dispatchDir($: EngineInterface): Promise<string> {
  const repo = await $.session.repo().catch(() => null)
  const root = await mainRootOf($, repo?.root ?? (await $.session.root()))
  return `${toSlash(root).replace(/\/$/u, '')}/${DIR}`
}

const toSlash = (p: string) => p.replace(/\\/gu, '/')
const isAbsolute = (p: string) => p.startsWith('/') || /^[A-Za-z]:\//u.test(p)
// パスの「.」と「..」の段を除く。区切りは「/」にそろえてから渡す。
function normalize(p: string): string {
  const head = p.startsWith('/') ? '/' : (p.match(/^[A-Za-z]:\//u)?.[0] ?? '')
  const parts: string[] = []
  for (const part of p.slice(head.length).split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `${head}${parts.join('/')}`
}
const resolvePath = (base: string, p: string) => normalize(isAbsolute(p) ? p : `${base}/${p}`)
const parentOf = (p: string) => normalize(`${p}/..`)

// gitのメインの作業ツリーのルート。root の .git がファイル（worktree）なら、その gitdir の commondir（メインの .git）の
// 親のフォルダーにする。.git がディレクトリ（メインの作業ツリー）のとき、読めないとき、worktree の形でないときは root のまま。
async function mainRootOf($: EngineInterface, root: string): Promise<string> {
  const top = toSlash(root).replace(/\/$/u, '')
  try {
    const stat = await $.fs.stat(`${top}/.git`)
    if (stat.kind !== 'file') return root
    const gitdir = (await $.fs.read(`${top}/.git`)).match(/^gitdir:\s*(.+?)\s*$/mu)?.[1]
    if (gitdir === undefined) return root
    const worktreeGit = resolvePath(top, toSlash(gitdir))
    const commondir = (await $.fs.read(`${worktreeGit}/commondir`)).trim()
    if (commondir === '') return root
    return parentOf(resolvePath(worktreeGit, toSlash(commondir)))
  } catch {
    return root
  }
}
// チームのディレクトリ（<ルート>/plan/.dispatch）から、ルート（Planのパスの基準）を取り出す。
const rootOf = (base: string) => base.slice(0, base.length - DIR.length - 1)

// リポジトリのGitHubのURLを、メインの作業ツリーの .git/config から読み直す。読めなければ空にする。
async function refreshGithub($: EngineInterface, base: string): Promise<void> {
  const file = `${rootOf(base)}/.git/config`
  const url = (await $.fs.exists(file).catch(() => false)) ? await $.fs.read(file).then(githubOf).catch(() => '') : ''
  if ((await read($, github)) !== url) await update($, github, () => url)
}

// ---- 届いた報告の記録と、リーダーのタブのリマインド ----
// modが書くのは、チームのディレクトリの reports/ の新しいファイルだけにする。team.json は、リーダーが team_update.mjs で書く。

// 報告のファイル（reports/<受け取った日時>-<対象>-<種類>.json）の名前。Skillの team_file.mjs の listReports と同じ形。
const REPORT_NAME = /^(.+)-((?:T|W)[A-Z]*\d+)-(done|blocked|join|decline)\.json$/u
// 報告の1行目（「plan-dispatch <チームID> <種類> <対象>」）。本文の中の、この形の最初の行を使う。
const REPORT_LINE = /^plan-dispatch (\S+) (done|blocked|join|decline) ((?:T|W)[A-Z]*\d+)\s*$/u
// 報告を記録する配達の送り元。ほかのセッション（peer）と、SendMessage で届いたもの（peer-send-message）だけにする。
const REPORT_ORIGINS = new Set(['peer', 'peer-send-message'])
// チームID。パスに入れるので、「/」「\」「..」を含まないものだけを受け付ける。
const TEAM_ID = /^[\p{L}\p{N}_-]+$/u
// Copilotのワーカーの送信箱（plan/.dispatch/copilot/outbox）の報告のファイルの名前（<日時>-<種類>-<対象>.md）。
const COPILOT_DIR = 'copilot'
const OUTBOX_NAME = /^(.+)-(done|blocked|join)-((?:T|W)[A-Z]*\d+)\.md$/u
// リマインドの一覧の件数の上限。超えた分は件数だけを書く。
const REMIND_LIMIT = 10
// ペインのタスクの状況の行に添える語。
const UNRECORDED_LABEL = '報告あり（未記録）'

// 報告の書き方の決まりの、ワーカー名とタスクの書き方。Skillの team_file.mjs の workerLabel と taskRef と同じ出力にする
// （modはSkillのディレクトリのファイルを読み込めないので、同じ決まりをここにも持つ）。セッション名ではなく、ワーカーIDを使う。
function workerLabel(team: Team, workerId: string | null): string {
  if (workerId === null || workerId === '') return '未割り当て'
  const w = team.workers.find(x => x.id === workerId)
  if (w === undefined) return `${workerId}、記録に無いワーカー`
  if (w.session === COPILOT_SESSION) return w.status === 'gone' ? `${COPILOT_NAME}、${COPILOT_GONE_LABEL}` : COPILOT_NAME
  return w.status === 'gone' ? `${w.id}、いなくなった` : w.id
}
const taskRef = (team: Team, taskId: string): string =>
  `${taskId}（${workerLabel(team, team.tasks.find(t => t.id === taskId)?.worker ?? null)}）`
// CopilotのワーカーとワーカーIDの対応（「Copilot：WA03」）。いなければ null。
function copilotLegend(team: Team): string | null {
  const ids = team.workers.filter(w => w.session === COPILOT_SESSION).map(w => w.id)
  return ids.length === 0 ? null : `${COPILOT_NAME}：${ids.join('、')}`
}
// 報告の対象の書き方。タスクIDなら担当を添え、ワーカーID（join と decline）はそのまま。
const targetRef = (team: Team, target: string) => (target.startsWith('T') ? taskRef(team, target) : target)

type Report = { name: string; target: string; kind: string; word: string; from: string }

// チームの reports/ に残っている報告（記録していないもの）を、新しい順に返す。withBody なら、中身の一言と送り主も読む。
// reports/ が無いか読めなければ空。名前の形に合わないファイルと、ディレクトリ（done/）は数えない。
async function listReports($: EngineInterface, teamDir: string, withBody: boolean): Promise<Report[]> {
  const dir = `${teamDir}/reports`
  if (!(await $.fs.exists(dir).catch(() => false))) return []
  const entries = await $.fs.list(dir).catch(() => [])
  const reports: Report[] = []
  for (const entry of entries) {
    const m = entry.kind === 'file' ? REPORT_NAME.exec(entry.name) : null
    if (!m) continue
    const report = { name: entry.name, target: m[2]!, kind: m[3]!, word: '', from: '' }
    if (withBody) {
      try {
        const body = JSON.parse(await $.fs.read(`${dir}/${entry.name}`)) as Record<string, unknown>
        report.word = oneLine(body.word)
        report.from = oneLine(body.from)
      } catch {
        // 中身が読めなくても、名前から分かる対象と種類で示す。
      }
    }
    reports.push(report)
  }
  return reports.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
}

// Copilotの送信箱に残っている報告を、新しい順に返す。中身は読まない（1行目のチームIDは、リーダーが送信箱の手順で確かめる）。
// チームにCopilotのワーカーがいなければ空。
async function listOutbox($: EngineInterface, base: string, team: Team): Promise<Report[]> {
  if (!team.workers.some(w => w.session === COPILOT_SESSION)) return []
  const dir = `${base}/${COPILOT_DIR}/outbox`
  if (!(await $.fs.exists(dir).catch(() => false))) return []
  const entries = await $.fs.list(dir).catch(() => [])
  return entries
    .map(entry => ({ entry, m: entry.kind === 'file' ? OUTBOX_NAME.exec(entry.name) : null }))
    .filter(x => x.m !== null)
    .map(({ entry, m }) => ({ name: entry.name, target: m![3]!, kind: m![2]!, word: '', from: '' }))
    .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
}

// 受け取った日時。ファイル名に入れるので「:」を含めない（20261207T135735123Z の形）。
const stampOf = (iso: string) => iso.replace(/[-:.]/gu, '')

// team.json を読む。読めないか、オブジェクトでなければ null。
async function readRecord($: EngineInterface, file: string): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = JSON.parse(await $.fs.read(file))
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null
  } catch {
    return null
  }
}

// このタブがリーダー（leaderSessionId）で、status が active のチーム。複数なら、team.json の更新時刻が最も新しいもの。
async function leaderTeam($: EngineInterface, base: string, self: string): Promise<{ id: string; team: Team } | null> {
  if (self === '' || !(await $.fs.exists(base).catch(() => false))) return null
  let best: { id: string; team: Team; mtimeMs: number } | null = null
  for (const entry of await $.fs.list(base).catch(() => [])) {
    if (entry.kind !== 'dir' || entry.name === COPILOT_DIR || !TEAM_ID.test(entry.name)) continue
    const file = `${base}/${entry.name}/team.json`
    const stat = await $.fs.stat(file).catch(() => undefined)
    if (!stat || stat.kind !== 'file') continue
    const record = await readRecord($, file)
    if (record === null || record.version !== KNOWN_VERSION || record.status !== 'active' || record.leaderSessionId !== self) continue
    if (best === null || stat.mtimeMs > best.mtimeMs) best = { id: entry.name, team: toTeam(record), mtimeMs: stat.mtimeMs }
  }
  return best && { id: best.id, team: best.team }
}

// 届いた配達が、このタブがリーダーの進行中のチームへの報告なら、reports/ にファイルとして書く。書いたファイルのパスを返す。
// 既にある名前には書かない（ifVersion: 0）。同じミリ秒に2つ届いたら、日時に「-2」などを足した名前にする。
async function recordReport($: EngineInterface, body: string): Promise<string | null> {
  const lines = body.split(/\r?\n/u)
  const at = lines.findIndex(l => REPORT_LINE.test(l.trim()))
  if (at === -1) return null
  const [, teamId, kind, target] = REPORT_LINE.exec(lines[at]!.trim())!
  if (!TEAM_ID.test(teamId!)) return null
  const self = await $.session.id().catch(() => '')
  if (self === '') return null
  const base = await dispatchDir($)
  const record = await readRecord($, `${base}/${teamId}/team.json`)
  if (record === null || record.status !== 'active' || record.leaderSessionId !== self) return null
  // 2行目の一言。メッセージの包み（</cross-session-message> など）の行は、一言とみなさない。
  const next = (lines[at + 1] ?? '').trim()
  const word = next.startsWith('<') ? '' : next
  const from = body.match(/from-name="([^"]*)"/u)?.[1] ?? ''
  const receivedAt = new Date().toISOString()
  const content = `${JSON.stringify({ kind, target, word, from, receivedAt, team: teamId }, null, 2)}\n`
  for (let n = 1; n <= 9; n++) {
    const path = `${base}/${teamId}/reports/${stampOf(receivedAt)}${n === 1 ? '' : `-${n}`}-${target}-${kind}.json`
    const result = await $.fs.write(path, content, { ifVersion: 0 })
    if (!result || result.isSet) return path
  }
  return null
}

// 一覧を新しい順に上限まで並べ、残りを件数で書く。
function capped<T>(items: T[], line: (item: T) => string): string[] {
  const shown = items.slice(0, REMIND_LIMIT).map(line)
  return items.length > REMIND_LIMIT ? [...shown, `- ほか${items.length - REMIND_LIMIT}件`] : shown
}
// 一言をコマンドの引数（二重引用符の中）に入れるので、二重引用符を全角にする。
const quoteArg = (s: string) => `"${s.replace(/"/gu, '”')}"`

// リーダーのタブのプロンプトに足す文。未記録の報告、Copilotの送信箱の報告、答えを待っている事項、決まりの念押し（2行）。
// 念押しは、一覧が空でも毎回入れる。このタブがリーダーの進行中のチームが無ければ null。
async function leaderContext($: EngineInterface): Promise<string | null> {
  const base = await dispatchDir($)
  const self = await $.session.id().catch(() => '')
  const found = await leaderTeam($, base, self)
  if (found === null) return null
  const { id, team } = found
  const root = rootOf(base)
  const out = [`plan-dispatch（チーム${id}）の記録の状況。このタブがリーダーなので、modがプロンプトごとに足している。`]
  const reports = await listReports($, `${base}/${id}`, true)
  if (reports.length > 0) {
    out.push(
      `未記録の報告（${DIR}/${id}/reports/。新しい順）。記録のコマンドは node <このSkillのディレクトリ>/scripts/team_update.mjs ${quoteArg(root)} ${id} <操作> の形で、操作を次に示す：`,
      ...capped(reports, r => {
        const word = r.word !== '' ? `「${r.word}」` : ''
        const from = r.from !== '' ? `、送り主 ${r.from}` : ''
        const op =
          r.kind === 'done' || r.kind === 'blocked'
            ? `${r.kind} ${r.target} ${quoteArg(r.word !== '' ? r.word : '<一言>')}`
            : r.kind === 'join'
              ? `join ${r.target} <セッション名> <セッションのID>`
              : `discard ${r.name}`
        return `- ${targetRef(team, r.target)} ${r.kind}${word}${from}：${op}`
      }),
    )
  }
  const outbox = await listOutbox($, base, team)
  if (outbox.length > 0) {
    out.push(
      `Copilotの送信箱（${DIR}/${COPILOT_DIR}/outbox/。新しい順）に残っている報告。outbox/done/ に移してから読み、ほかの報告と同じく記録する：`,
      ...capped(outbox, r => `- ${targetRef(team, r.target)} ${r.kind}：${r.name}`),
    )
  }
  const asks = [...team.asks].sort((a, b) => (a.askedAt < b.askedAt ? 1 : a.askedAt > b.askedAt ? -1 : 0))
  if (asks.length > 0) {
    out.push(
      '利用者の答えを待っている事項（新しい順）。利用者への返答の最後に並べて尋ねる：',
      ...capped(asks, a => {
        const meta = [a.task !== '' ? taskRef(team, a.task) : '', a.askedAt !== '' ? `${a.askedAt}に尋ねた` : ''].filter(s => s !== '')
        return `- ${a.id}${meta.length > 0 ? `（${meta.join('、')}）` : ''}：${a.text}`
      }),
    )
  }
  const legend = copilotLegend(team)
  if (legend !== null && (reports.length > 0 || outbox.length > 0 || asks.length > 0)) out.push(legend)
  out.push(
    '決まり：このターンで利用者に判断を求めたら team_update.mjs の ask で記録し、答えを受けたら resolve、あとで決めると言われたら hold を実行する。',
    '決まり：利用者への返答でタスクに初めて触れる箇所には、T55（WA04）の形で担当のワーカーを添える。',
  )
  return out.join('\n')
}

type Candidate = { dir: string; record: Record<string, unknown>; mtimeMs: number }

// このタブのセッションが、リーダーかワーカーとして記録されているか。
function involves(record: Record<string, unknown>, sessionId: string): boolean {
  if (sessionId === '') return false
  if (record.leaderSessionId === sessionId) return true
  const workers = Array.isArray(record.workers) ? record.workers : []
  return workers.some(w => typeof w === 'object' && w !== null && (w as Record<string, unknown>).sessionId === sessionId)
}

// 表示するチームを、次の順に選ぶ。どちらにも当たらなければ null を返す。
// 1. join で参加したタブで覚えたチーム
// 2. このタブのセッションが記録されているチーム（複数なら更新時刻が最も新しいもの）
// ほかのタブのチームは選ばない。新しいチームを作るタブで、team.json を書く前に古いチームが表示され、取り違えるため。
function choose(candidates: Candidate[], pinnedId: string, sessionId: string): Candidate | null {
  const newest = (list: Candidate[]) => list.reduce<Candidate | null>((a, b) => (a === null || b.mtimeMs > a.mtimeMs ? b : a), null)
  const pinnedTeam = candidates.find(c => c.dir === pinnedId)
  if (pinnedId !== '' && pinnedTeam) return pinnedTeam
  return newest(candidates.filter(c => involves(c.record, sessionId)))
}

// team.json を読み直す。
// 書き込みの途中で今のチームの team.json が読めなかったときと、ディレクトリの一覧を読めなかったときは、前の表示を残す。
// todo.json を読み、ToDoの一覧を表示の値にする。ファイルが無ければ none。
// 書き込みの途中などで読めないとき、JSONとして読めないときは、前の表示を残す。
async function refreshTodos($: EngineInterface, base: string): Promise<void> {
  const file = `${base}/${TODO_FILE}`
  let data: unknown
  try {
    if (!(await $.fs.exists(file))) {
      await update($, todos, () => ({ kind: 'none' }) as TodoView)
      return
    }
    data = JSON.parse(await $.fs.read(file))
  } catch {
    return
  }
  if (typeof data !== 'object' || data === null) return
  const record = data as Record<string, unknown>
  if (record.version !== TODO_KNOWN_VERSION) {
    await update($, todos, () => ({ kind: 'unknown-version', version: String(record.version) }) as TodoView)
    return
  }
  const list = Array.isArray(record.todos)
    ? record.todos.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
    : []
  const items: Todo[] = list.map(d => ({
    id: text(d.id),
    title: text(d.title),
    summary: text(d.summary)
      .split(/\r?\n/u)
      .map(l => l.trim())
      .filter(l => l !== '')
      .slice(0, TODO_SUMMARY_LINES),
    problem: oneLine(d.problem),
    approach: oneLine(d.approach),
    plan: text(d.plan).trim(),
    related: Array.isArray(d.related) ? d.related.filter((r): r is string => typeof r === 'string' && r.trim() !== '') : [],
    from: text(d.from).trim(),
    fromTeam: text(d.fromTeam).trim(),
  }))
  await update($, todos, () => ({ kind: 'list', todos: items }) as TodoView)
}

async function refresh($: EngineInterface): Promise<void> {
  const base = await dispatchDir($)
  await refreshTodos($, base)
  await refreshGithub($, base)
  let entries: { name: string; kind: string }[]
  try {
    entries = (await $.fs.exists(base)) ? await $.fs.list(base) : []
  } catch {
    return
  }
  const current = await read($, view)
  const shownId = current.kind === 'team' ? current.team.teamId : ''
  const candidates: Candidate[] = []
  for (const entry of entries) {
    if (entry.kind !== 'dir') continue
    const file = `${base}/${entry.name}/team.json`
    const stat = await $.fs.stat(file).catch(() => undefined)
    if (!stat || stat.kind !== 'file') continue
    let data: unknown
    try {
      data = JSON.parse(await $.fs.read(file))
    } catch {
      if (entry.name === shownId) return
      continue
    }
    if (typeof data === 'object' && data !== null) {
      candidates.push({ dir: entry.name, record: data as Record<string, unknown>, mtimeMs: stat.mtimeMs })
    }
  }
  const self = await $.session.id().catch(() => '')
  const picked = choose(candidates, await read($, pinned), self)
  if (picked === null) {
    linkTargets = null
    // team.json が1つも無いときと、ほかのタブのチームだけがあるときとで、表示を分ける。
    const kind = candidates.length === 0 ? 'none' : 'not-created'
    await update($, view, () => ({ kind, dir: base }) as View)
    return
  }
  const { record } = picked
  if (record.version !== KNOWN_VERSION) {
    linkTargets = null
    await update($, view, () => ({ kind: 'unknown-version', version: String(record.version) }) as View)
    return
  }
  const dir = `${base}/${picked.dir}`
  // タスクの表示は team.json の値だけで描き、タスクのファイルは読まない（結果の要約は、リーダーが完了の確認で読むもので、ペインには出さない）。
  const team: Team = toTeam(record)
  // ワーカーの ref は表示に使わないので Team に入れず、照らし合わせのためにだけ持つ。
  linkTargets = { teamId: team.teamId, workers: linkTargetsOf(record, self) }
  // 記録していない報告の対象。reports/ と Copilotの送信箱のファイル名だけを読む（中身は読まない）。
  const reported = [...(await listReports($, dir, false)), ...(await listOutbox($, base, team))].map(r => r.target)
  await update($, view, () => ({ kind: 'team', team, dir, self, reported: [...new Set(reported)] }) as View)
}


async function openPane($: EngineInterface): Promise<boolean> {
  const placed = await $.ui.open({ id: PANE, title: TITLE })
  await refresh($)
  // セッションの一覧は、ペインを開いたときにすぐ1回読む。結果が既にあれば、タイマーの間隔を守る（続けて読むと、1分より早く赤になるため）。
  if (links === null) void checkLinks($).catch(() => undefined)
  if (timer === undefined) {
    timer = $.clock.every(INTERVAL_MS, () => {
      ticks = (ticks + 1) % CHECK_EVERY
      const due = ticks === 0
      void refresh($)
        .then(() => (due ? checkLinks($) : undefined))
        .catch(() => undefined)
    })
  }
  return placed.isPlaced
}

// ---- リーダーのタブで呼ばれたスキルの委任（plan-dispatch の SKILL.md の「リーダーのタブで呼ばれたスキル」） ----

// 委任しないスキル（Skill の名前）。plan-dispatch/scripts/team_file.mjs の KEEP_SKILLS と同じにする（tests/plan-dispatch.test.mjs が一致を確かめる）。
const KEEP_SKILLS = ['plan-dispatch', 'git-commit', 'ship', 'ship-local', 'steward', 'update-config', 'keybindings-help', 'fewer-permission-prompts', 'loop', 'schedule']
// 呼び出し名（ngram:plan-review）から、Skill の名前（最後のコロンの後ろ）を取り出す。
const skillNameOf = (invoked: string) => invoked.trim().replace(/^\//u, '').split(':').at(-1) ?? ''
// 設定 keepSkills（空白か「,」で区切った呼び出し名か Skill の名前）を、Skill の名前の一覧にする。
const keepListOf = (v: unknown): string[] =>
  typeof v === 'string' ? v.split(/[\s,、]+/u).filter(s => s !== '').map(skillNameOf) : []

// タスクのファイルの「## スキルの呼び出し」の節の、最初のコードブロックの「/名前 引数」の行。team_file.mjs の skillCallOf と同じ読み方。
function skillCallOf(markdown: string): { command: string; args: string } | null {
  const lines = markdown.replace(/\r\n/gu, '\n').split('\n')
  const s = lines.findIndex(l => /^## スキルの呼び出し\s*$/u.test(l))
  if (s === -1) return null
  let fence = false
  for (const line of lines.slice(s + 1)) {
    if (/^## /u.test(line)) return null
    if (/^\s*`{3,}/u.test(line)) {
      if (fence) return null
      fence = true
      continue
    }
    const m = fence ? line.match(/^\/(\S+)(?:\s+(.*?))?\s*$/u) : null
    if (m !== null) return { command: m[1]!, args: m[2] ?? '' }
  }
  return null
}

// 引数をコマンドの1語として渡す。単一引用符が無ければ単一引用符で囲み、あれば二重引用符で囲む。
const quoteShell = (s: string) => (s.includes("'") ? quoteArg(s) : `'${s}'`)

// 委任するスキルの呼び出し：呼び出し名（先頭の / を除く）、引数、チームID、ルート。
type Delegation = { command: string; args: string; teamId: string; root: string }
// ワーカーのタブで起動する、スキルの呼び出しのタスク。
type Launch = Delegation & { taskId: string }

// リーダーのタブで、利用者が打った委任するスキル。prompt.submit で覚え、その next の中で発生する skill.prompt で本文を差し替える。
let delegating: Delegation | null = null

// リーダーのタブで、委任するスキルの本文の代わりにリーダーのClaudeに渡す文。
function delegateText(d: Delegation, path: string): string {
  const args = d.args === '' ? '' : ` --args ${quoteShell(d.args)}`
  return [
    `plan-dispatch（チーム${d.teamId}）：利用者が、このリーダーのタブでスキル /${d.command} を呼んだ。plan-dispatchの決まりで、リーダーはこのスキルの手順を自分で実行せず、ワーカーに委任する。modが、スキルの本文をこの文に差し替えた。`,
    '次のコマンドを実行する（<このSkillのディレクトリ>は、plan-dispatchのSkillのディレクトリ）。',
    '',
    `node <このSkillのディレクトリ>/scripts/team_update.mjs ${quoteArg(d.root)} ${d.teamId} delegate --skill /${d.command}${args}`,
    '',
    '- 終了コード0で、出力にメッセージ（2行目と3行目）があれば、SKILL.mdの「進行中のチームへのタスクの追加」と同じく、担当のワーカーにSendMessageで送る。利用者には、タスクIDと、どのワーカーのタブを見ればよいかを伝える',
    '- 終了コード0で、出力の worker が空なら、waiting の理由を利用者に示し、今のタスクが終わるのを待つか、タブを足すかを尋ねる',
    '- 終了コード2なら、理由を利用者に示し、判断を待つ',
    '',
    `利用者が「リーダーで実行して」と明示したときだけ、${path} を読み、その手順を実行してよい。そのときは、本文の $ARGUMENTS を、利用者が打った引数（${d.args === '' ? 'なし' : d.args}）に置き換える。`,
  ].join('\n')
}

// ワーカーのタブで、割り当てを受けたスキルの呼び出しのタスク。session.receive で予約し、turn.complete で起動する。
// $.command.run は、ターンを待つフック（session.receive、prompt.submit）の中で呼ぶとエンジンが拒否するため。
let launch: Launch | null = null
// 起動したスキル。続く skill.prompt で、本文の末尾に終えたあとの手順を足す。
let launched: Launch | null = null

const ASSIGN_LINE = /^plan-dispatch (\S+) assign (T\d+)\s*$/u

// 届いたメッセージが、このタブのワーカーへのスキルの呼び出しのタスクの割り当てなら、そのタスクを返す。
// 送り主はメッセージから確かめられないので、リーダーだけが書く team.json で確かめる。
async function assignedSkill($: EngineInterface, body: string, keep: string[]): Promise<Launch | null> {
  const line = body.split(/\r?\n/u).map(l => l.trim()).find(l => ASSIGN_LINE.test(l))
  if (line === undefined) return null
  const [, teamId, taskId] = ASSIGN_LINE.exec(line)!
  if (!TEAM_ID.test(teamId!)) return null
  const self = await $.session.id().catch(() => '')
  if (self === '') return null
  const base = await dispatchDir($)
  const record = await readRecord($, `${base}/${teamId}/team.json`)
  if (record === null || record.status !== 'active') return null
  const workers = (Array.isArray(record.workers) ? record.workers : []) as Record<string, unknown>[]
  const tasks = (Array.isArray(record.tasks) ? record.tasks : []) as Record<string, unknown>[]
  const task = tasks.find(t => typeof t === 'object' && t !== null && t.id === taskId)
  if (task === undefined || task.status !== 'assigned') return null
  const worker = workers.find(w => typeof w === 'object' && w !== null && w.id === task.worker)
  // join のときのセッションのIDか、割り当てたときに記録した今のセッションのID（/clear のあとは変わる）で、このタブを見分ける。
  if (worker === undefined || worker.session === COPILOT_SESSION || (worker.sessionId !== self && task.sessionId !== self)) return null
  const markdown = await $.fs.read(`${base}/${teamId}/tasks/${taskId}.md`).catch(() => null)
  const call = markdown === null ? null : skillCallOf(markdown)
  if (call === null) return null
  const name = skillNameOf(call.command)
  if (KEEP_SKILLS.includes(name) || keep.includes(name)) return null
  return { ...call, teamId: teamId!, taskId: taskId!, root: rootOf(base) }
}

export const register: Register = (on, options) => {
  const autoOpen = options.autoOpen !== false
  const doneLimit = limitOf(options.doneLimit)
  const delegateSkills = options.delegateSkills !== false
  const keepSkills = keepListOf(options.keepSkills)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'plan-dispatch-view',
      description: 'plan-dispatchのチームの進捗をペインに表示する',
    })

    return next(e)
  })

  on('command.run', { command: 'plan-dispatch-view' }, async $ => {
    const isPlaced = await openPane($)

    return { text: isPlaced ? 'plan-dispatchの進捗のペインを開いた。' : 'plan-dispatchの進捗のペインを開いた（この画面では表示されない）。' }
  })

  // Skill を呼んだプロンプトでペインを開く。プロンプトは、そのまま次に渡す。
  on('prompt.submit', async ($, e, next) => {
    const name = e.command?.name
    if (name !== undefined && SKILL_NAME.test(name)) {
      try {
        const words = (e.command?.args ?? '').trim().split(/\s+/u)
        if (words[0] === 'join') {
          // join <チームID> … で参加したワーカーのタブでは、ペインを自動で開かない（利用者は、ワーカーのタブでは開かないことを選んだ）。
          // 表示するチームだけを覚え、利用者が /plan-dispatch-view で開いたときに、そのチームを表示する。
          if (words[1] !== undefined && words[1] !== '') await update($, pinned, () => words[1])
        } else if (autoOpen) {
          await openPane($)
        }
      } catch {
        // ペインを開けなくても、プロンプトは止めない。
      }
    }

    // リーダーのタブで、利用者が委任するスキルを打ったら覚える。スキルの本文は、この next の中の skill.prompt で差し替える。
    // next が終わったら消す。リーダーがあとでSkillツールで同じスキルを呼んでも、差し替えないようにするため。
    delegating = null
    if (delegateSkills && name !== undefined && e.origin?.kind !== 'plugin') {
      const skill = skillNameOf(name)
      if (!SKILL_NAME.test(name) && !KEEP_SKILLS.includes(skill) && !keepSkills.includes(skill)) {
        try {
          const base = await dispatchDir($)
          const found = await leaderTeam($, base, await $.session.id().catch(() => ''))
          if (found !== null) delegating = { command: name.replace(/^\//u, ''), args: (e.command?.args ?? '').trim(), teamId: found.id, root: rootOf(base) }
        } catch {
          // 読めなければ委任せず、SKILL.md の決まりに任せる。
        }
      }
    }

    // リーダーのタブでは、どのプロンプト（利用者の入力、ワーカーのメッセージ、通知）にも、記録の状況と決まりの念押しを足す。
    // 読めなくても、プロンプトは止めない。
    const context = await leaderContext($).catch(() => null)
    try {
      return await next(context === null ? e : { ...e, context: [...(e.context ?? []), context] })
    } finally {
      delegating = null
    }
  })

  // リーダーのタブ：覚えたスキルの本文を、委任の指示の文に差し替える。
  // ワーカーのタブ：modが起動したスキルの本文の末尾に、終えたあとの手順を足す。
  on('skill.prompt', async ($, e, next) => {
    if (delegating !== null && e.skill === delegating.command) {
      const d = delegating
      delegating = null
      return next({ ...e, text: delegateText(d, e.path ?? `/${d.command} のスキルの SKILL.md`) })
    }
    if (launched !== null && e.skill === launched.command) {
      const l = launched
      launched = null
      const footer = [
        '',
        '---',
        '',
        `plan-dispatch（チーム${l.teamId}）：このスキルは、タスク${l.taskId}として、modが起動した。`,
        `スキルの手順を終えたら、${l.root}/${DIR}/${l.teamId}/worker.md の「割り当てられたタスクを実行する」の3〜5（確認の方法、結果の節、報告）を行う。`,
        'スキルが利用者に確かめを求めたら、このタブで利用者に尋ねる。リーダーには送らない。',
      ].join('\n')
      return next({ ...e, text: `${e.text}${footer}` })
    }
    return next(e)
  })

  // リーダーのタブに届いた報告を、Claudeが処理する前に reports/ に残す。書けなくても、配達はそのまま進める。
  // ワーカーのタブに届いた、スキルの呼び出しのタスクの割り当ては、スキルの起動を予約し、本文に一言を足す。
  on('session.receive', async ($, e, next) => {
    if (REPORT_ORIGINS.has(e.origin.kind) && typeof e.text === 'string') {
      await recordReport($, e.text).catch(() => null)
      if (delegateSkills) {
        const found = await assignedSkill($, e.text, keepSkills).catch(() => null)
        if (found !== null) {
          launch = found
          const line = found.args === '' ? `/${found.command}` : `/${found.command} ${found.args}`
          const note = `\n\n（plan-dispatch-view の mod：このターンが終わったあとに、modが ${line} を起動する。このターンでは、タスクのファイルを読むだけにし、スキルを自分で呼ばずにターンを終える。）`
          return next({ ...e, text: `${e.text}${note}` })
        }
      }
    }

    return next(e)
  })

  // ワーカーのタブ：予約したスキルを、ターンが終わってから起動する。起動できなければ、利用者にコマンドを打つよう知らせる。
  // サブエージェントのターン（agentId がある）では起動しない。
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (launch !== null && e.agentId === undefined) {
      const l = launch
      launch = null
      launched = l
      const line = l.args === '' ? `/${l.command}` : `/${l.command} ${l.args}`
      void $.command.run({ command: l.command, args: l.args }).catch(() => {
        launched = null
        void $.ui.toast(`plan-dispatch：${l.taskId}のスキルを起動できなかった。このタブで ${line} と入力する`)
      })
    }
    return result
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      timer?.cancel()
      timer = undefined
      // ペインを閉じている間は一覧を読まないので、古くなる結果を消す。
      links = null
      ticks = 0
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Progress, Markdown } = $.ui.resolve(e)
    const v = await read($, view)
    // 行の切り詰めは、画面の側に任せる。VS Codeでは文字の幅がまちまちで、bodyColumnsから数えると、描ける幅よりかなり手前で切れるため。
    const Line = (p: { bold?: boolean; dimColor?: boolean; children: RenderChildren }) => (
      <Text bold={p.bold} dimColor={p.dimColor} wrap="truncate-end">
        {p.children}
      </Text>
    )
    // 色と太字は状態の語だけに付ける。行の全体に付けると、IDや題名まで色が付いて読みにくいため。
    const Label = (p: { status: Status }) => (
      <Text bold color={p.status.color}>
        {p.status.label}
      </Text>
    )
    // Team、Worker、Taskの3つの節の行を、同じ列の並び（COLUMNS）で描く。最後のセルは、残りの幅を使う。
    // VS Codeは文字の幅がまちまちなので、空白を詰めてそろえる方法は使えない。
    const Row = (p: { id: string; cells: RenderChildren[] }) => (
      <Box key={p.id} flexDirection="row">
        {p.cells.map((cell, i) =>
          i < p.cells.length - 1 ? (
            <Box width={COLUMNS[i]} flexShrink={0}>
              {cell}
            </Box>
          ) : (
            <Box flexGrow={1} flexDirection="column">
              {cell}
            </Box>
          ),
        )}
      </Box>
    )
    // 節の見出し。左に、テーマの色の縦線を付けて、節の区切りを見分けやすくする。
    // Boxには辺ごとの枠線が無いので、縦線は「▍」の文字で描く（ターミナルでも描ける）。最初の節（Team）だけ、上を空けない。
    const Heading = (p: { children: string; first?: boolean }) => (
      <Box key={`heading-${p.children}`} marginTop={p.first ? 0 : 1}>
        {/* 見出しの文字は、本文（body）より2段大きいtitleにする。ターミナルは文字の大きさが1つなので、変わらない。 */}
        <Text color="claude" size="title">
          ▍
        </Text>
        <Text bold size="title">
          {p.children}
        </Text>
      </Box>
    )

    // ToDoの節。まだどのチームのタスクにもしていない作業を、ペインの最後に並べる。ToDoが無ければ描かない。
    // ToDoはチームに属さないので、チームが無いときや、このタブのチームがまだ無いときにも描く。
    const todoView = await read($, todos)
    const todoCount = todoView.kind === 'list' ? todoView.todos.length : 0
    // PRの番号とPlanのファイルは、VS Code拡張の画面だけでリンクにする（ターミナルでは押せないので、文字で描く）。
    const linkable = e.surface === 'vscode'
    const githubUrl = await read($, github)
    const shownTeamId = v.kind === 'team' ? v.team.teamId : ''
    const TodoSection = () => {
      if (todoView.kind === 'unknown-version') {
        return (
          <Box key="todo" flexDirection="column">
            <Heading>ToDo</Heading>
            <Text>todo.jsonの版（{todoView.version}）に、このmodは対応していません。modを更新してください。</Text>
          </Box>
        )
      }
      if (todoView.kind !== 'list' || todoView.todos.length === 0) return null
      return (
        <Box key="todo" flexDirection="column">
          <Heading>{`ToDo (${todoView.todos.length})`}</Heading>
          {todoView.todos.map(d => {
            // 1行目：☐、ToDoのIDとタスク名。2行目から：問題と対応方針。どちらも無いToDo（今までの todo.json）は、概要（3行まで）。
            // 最後に、対応するPlan（ファイル名だけ）と、関連するタスクを1行ずつ。
            const lines =
              d.problem !== '' || d.approach !== ''
                ? [d.problem !== '' ? `問題: ${d.problem}` : '', d.approach !== '' ? `方針: ${d.approach}` : ''].filter(l => l !== '')
                : d.summary.map((line, i) => `${i === 0 ? '↳' : ' '} ${line}`)
            // Planと関連は、1行ずつに分ける。1行に並べると、ペインの幅に収まらずに切れるため。Planは、パスの最後のファイル名だけにする。
            const meta: [string, string][] = [
              ['plan', d.plan !== '' ? `Plan: ${fileName(d.plan)}` : ''],
              ['related', d.related.length > 0 ? `関連: ${d.related.join(', ')}` : ''],
            ]
            // 保留から入ったToDoには「保留（T55）」の印を添える。元のチームが表示中のチームと違えば、チームIDも添える。
            const held =
              d.from !== '' ? ` — 保留（${d.from}${d.fromTeam !== '' && d.fromTeam !== shownTeamId ? `、チーム${d.fromTeam}` : ''}）` : ''
            return (
              <Box key={`todo-${d.id}`} flexDirection="column">
                <Line>
                  <Text bold>{`☐ ${d.id}: ${d.title}`}</Text>
                  {held}
                </Line>
                {lines.map((line, i) => (
                  <Box key={`todo-line-${d.id}-${i}`} marginLeft={2}>
                    <Line dimColor>{line}</Line>
                  </Box>
                ))}
                {meta
                  .filter(([, line]) => line !== '')
                  .map(([kind, line]) => (
                    <Box key={`todo-${kind}-${d.id}`} marginLeft={4}>
                      {kind === 'plan' && linkable && SAFE_PLAN_PATH.test(d.plan) ? (
                        // Planのファイル名を押すと、そのファイルをVS Codeのエディタで開く。
                        <Markdown
                          key={`todo-plan-link-${d.id}`}
                          dimColor
                          text={`Plan: [${escapeMarkdown(fileName(d.plan))}](${planHref(d.plan)})`}
                          pressableLinks={[planHref(d.plan)]}
                          onLinkPress={async pressed => {
                            const path = planOfHref(pressed.href)
                            if (path === d.plan) await openFile($, path, 'Plan')
                          }}
                        />
                      ) : (
                        <Line dimColor>{line}</Line>
                      )}
                    </Box>
                  ))}
              </Box>
            )
          })}
        </Box>
      )
    }
    // チームを描かないときも、メッセージの下にToDoの節を描く。
    const WithTodos = (p: { children: RenderChildren }) => (
      <Box flexDirection="column">
        {p.children}
        <TodoSection />
      </Box>
    )

    if (v.kind === 'none') {
      return (
        <WithTodos>
          <Text dimColor>チームがありません（{v.dir}にteam.jsonが無い）。</Text>
        </WithTodos>
      )
    }
    if (v.kind === 'not-created') {
      return (
        <WithTodos>
          <Text dimColor>
            このタブのチームは、まだ作成されていません。リーダーがチームを作るか、このタブがワーカーとして参加すると表示されます。
          </Text>
        </WithTodos>
      )
    }
    if (v.kind === 'unknown-version') {
      return (
        <WithTodos>
          <Text>team.jsonの版（{v.version}）に、このmodは対応していません。modを更新してください。</Text>
        </WithTodos>
      )
    }

    const { team, dir, self } = v
    const reported = new Set(v.reported)
    const total = team.tasks.length
    // Doneの節に移したタスクと、残りのタスク。Taskの節には、残りのタスクだけを並べる。
    const closedTasks = team.tasks.filter(isClosed)
    const openTasks = team.tasks.filter(t => !isClosed(t))
    // 終わったタスクの数。実装状況のあるチームでは、Doneの節に移したタスクを数える（利用者が「終わった」と見るのはDoneの節なので）。
    // 実装状況の無いチーム（今までの team.json）は、今までと同じく、作業を終えたタスク（status が done）を数える。
    const done = team.tracked ? closedTasks.length : team.tasks.filter(t => t.status === 'done').length
    // 作業は終えたが、Doneの節に移っていないタスクの数（コミットかマージが残っているか、利用者の指示を待っている）。
    const toClose = team.tracked ? openTasks.filter(t => t.status === 'done').length : 0
    const working = team.workers.filter(w => w.status === 'working').length
    const blocked = team.tasks.filter(t => t.status === 'blocked').length
    // modがセッションの一覧に無いと見つけたワーカー。照らし合わせの対象（working か idle）のままのワーカーだけにする。
    const isOffline = (w: Worker) =>
      links !== null && links.teamId === team.teamId && links.offline.has(w.id) && (w.status === 'working' || w.status === 'idle')
    // つながっていないワーカー（gone と、一覧に無いワーカー）。どちらも、利用者がすることはタブを開き直すことなので、同じ赤で示す。
    const isDown = (w: Worker | undefined) => w !== undefined && (w.status === 'gone' || isOffline(w))
    const down = team.workers.filter(isDown).length
    // チームIDは長くなりやすく、狭い幅では切り詰められる。チームの状態は、次の行の先頭に置いて必ず見えるようにする。
    const state = statusOf(TEAM_STATUS, team.status)
    const max = total > 0 ? total : 1

    // 狭いとき（プロンプトの上）は、要約だけを描く。
    if (e.props.placement === 'inline') {
      return (
        <Box flexDirection="column">
          <Line bold>{team.teamId}</Line>
          <Progress label="Progress:" value={done} max={max} valueText={`${done} / ${total}`} />
          <Line>
            <Label status={state} />
            {`  Workers ${team.workers.length} (${working} working${down > 0 ? `, ${DOT_EMOJI.gone} ${down}` : ''}), Tasks ${done}/${total} done${toClose > 0 ? `, ${toClose} to close` : ''}, ${blocked} blocked${team.asks.length > 0 ? `, Ask ${team.asks.length}` : ''}${todoCount > 0 ? `, ToDo ${todoCount}` : ''}`}
          </Line>
        </Box>
      )
    }

    // 依存関係の図。Svgはターミナルに無いので、ターミナルでは描かない（依存先はTaskの節で分かる範囲にとどめる）。
    const Svg = e.surface === 'terminal' ? undefined : $.ui.resolve(e).Svg
    const graph = dependencyGraph(graphTasks(team))

    // タブへのジャンプは、VS Code拡張の画面だけで描く（ターミナルには前面に出すタブが無い）。
    // このタブ自身のセッションと、IDの形でない値はボタンにしない。
    const canJump = (sessionId: string) => e.surface === 'vscode' && SESSION_ID.test(sessionId) && sessionId !== self
    // ワーカーIDから、そのワーカーのセッションID。タスクの行から担当のワーカーのタブへジャンプするときに使う。
    const sessionOf = (workerId: string | null) => team.workers.find(w => w.id === workerId)?.sessionId ?? ''
    // Workerの節の表。1列が1人で、見出しの行に状態の絵文字と名前、次の行に担当中のタスクを書く。
    // ジャンプできるワーカーの名前はリンクにし、押されたらJumpLinkと同じく、URLからセッションIDを取り出してタブを開く。
    const WorkerTable = () => {
      const hrefs = team.workers.filter(w => canJump(w.sessionId)).map(w => jumpHref(w.sessionId))
      const head = team.workers.map(w => {
        const name = escapeMarkdown(workerName(w))
        return `${DOT_EMOJI[workerDot(w, team.tasks, isOffline(w))]} ${canJump(w.sessionId) ? `[${name}](${jumpHref(w.sessionId)})` : name}`
      })
      const tasks = team.workers.map(w => escapeMarkdown(workerTaskCell(w)))
      // どの列も中央そろえにし、セルの中身の前後に改行なしの空白（U+00A0）を置いて、左右に余白を作る。ふつうの空白は、Markdownで消えるため。
      const pad = (cell: string) => `${CELL_PAD}${cell}${CELL_PAD}`
      const row = (cells: string[]) => `| ${cells.map(pad).join(' | ')} |`
      const text = [row(head), `| ${team.workers.map(() => ':---:').join(' | ')} |`, row(tasks)].join('\n')
      return hrefs.length === 0 ? (
        <Markdown key="workers" text={text} />
      ) : (
        <Markdown
          key="workers"
          text={text}
          pressableLinks={hrefs}
          onLinkPress={async pressed => {
            const sessionId = sessionOfHref(pressed.href)
            if (canJump(sessionId)) await openUri($, sessionUri(sessionId), dir)
          }}
        />
      )
    }
    // ワーカーの表示名。セッション名を省略して使い、まだ無ければ（参加を受け付ける前など）ワーカーIDにする。
    // Copilotのワーカーは、Skillの決まりで session を copilot と書く（Skillと受信箱の仕組みがこの値で見分ける）。表示は製品の名前どおり Copilot にする。
    const workerName = (w: Worker) =>
      shorten(w.session === COPILOT_SESSION ? COPILOT_NAME : w.session !== '' ? w.session : w.id, WORKER_NAME_MAX)
    const workerNameOf = (workerId: string | null) => {
      const w = team.workers.find(x => x.id === workerId)
      return w ? workerName(w) : (workerId ?? '-')
    }
    // Taskの節の行の右端の担当のワーカー。つながっていなければ、名前の前に赤の絵文字を付ける。
    // 行の先頭の絵文字はタスクの状態のままにし、担当のつながりとは分ける。名前の省略の桁数（WORKER_NAME_MAX）には、絵文字を数えない。
    const assigneeOf = (workerId: string | null) => {
      const name = workerNameOf(workerId)
      return isDown(team.workers.find(x => x.id === workerId)) ? `${DOT_EMOJI.gone} ${name}` : name
    }
    // ジャンプのリンク。押されたリンクのURLからセッションIDを取り出し、形を確かめてからタブを開く。
    // Markdownは段落として描かれ、Textと横に並べると次の行に回り込むので、前後の文字（prefix、suffix）も同じMarkdownに入れる。
    const JumpLink = (p: { id: string; label: string; sessionId: string; bold?: boolean; prefix?: string; suffix?: string }) => {
      const href = jumpHref(p.sessionId)
      const link = `[${escapeMarkdown(p.label)}](${href})`
      return (
        <Markdown
          key={p.id}
          text={`${escapeMarkdown(p.prefix ?? '')}${p.bold ? `**${link}**` : link}${escapeMarkdown(p.suffix ?? '')}`}
          pressableLinks={[href]}
          onLinkPress={async pressed => {
            const sessionId = sessionOfHref(pressed.href)
            if (canJump(sessionId)) await openUri($, sessionUri(sessionId), dir)
          }}
        />
      )
    }

    // TaskとDoneの節のタスクの1行目：状態の絵文字、「タスクID: 題名」（と後ろの文字）、右端の文字。状態は絵文字の色だけで示し、語は書かない。
    // Taskの節では、タスクIDと題名を押すと、担当のワーカーのタブを前面に出し、そのタスクの経緯をワーカーのタブで見られるようにする。
    // Doneの節では、タスクのファイルをVS Codeのエディタで開く。タブは会話の最後のメッセージを表示し、特定のメッセージへは移れないので、
    // 終わったタスクの結果は、タスクのファイルの「結果」の節で見せる。担当のワーカーのタブが無いタスクも開ける。題名だけを太字にする。
    // PRの番号をリンクにした、状況の語のMarkdown。前後の文字（prefix、rest）も同じMarkdownに入れる（Textと横に並べると、次の行に回り込むため）。
    // リンクは、GitHubのPRのページの本当のURLにし、pressableLinks に入れない。入れないリンクは、画面が自分で開く。
    // VS Code拡張の画面でないとき、GitHubのURLが分からないとき、PRの無いタスクは null（文字で描く）。
    const prMarkdown = (t: Task, prefix: string, rest: string, parts = prParts(t)): string | null => {
      const pr = parts
      if (!linkable || githubUrl === '' || pr === null) return null
      const links = pr.shown.map(n => `[\\#${n}](${githubUrl}/pull/${n})`).join(', ')
      return `${escapeMarkdown(`${prefix}${pr.head}`)}${links}${escapeMarkdown(`${moreLabel(pr.more)}${rest}`)}`
    }
    const TaskLine = (p: { task: Task; suffix: string; right: RenderChildren; done?: boolean }) => {
      const heading = `${p.task.id}: ${p.task.title}`
      const workerSession = sessionOf(p.task.worker)
      // Doneの節で開くタスクのファイル。VS Code拡張の画面で、タスクIDとパスの形が合うときだけリンクにする（cmd.exe に渡すため）。
      const file = taskPath(dir, p.task.id)
      const canOpen = p.done === true && linkable && TASK_ID.test(p.task.id) && SAFE_PLAN_PATH.test(file)
      const fileLink = planHref(file)
      return (
        <Box flexDirection="row">
          <Box flexShrink={0}>
            <Text>{`${DOT_EMOJI[taskDot(p.task)]} `}</Text>
          </Box>
          <Box flexGrow={1}>
            {canOpen ? (
              <Markdown
                key={`open-task-${p.task.id}`}
                text={`**[${escapeMarkdown(heading)}](${fileLink})**${escapeMarkdown(p.suffix)}`}
                pressableLinks={[fileLink]}
                onLinkPress={async pressed => {
                  if (planOfHref(pressed.href) === file) await openFile($, file, 'タスク')
                }}
              />
            ) : p.done !== true && canJump(workerSession) ? (
              <JumpLink id={`jump-task-${p.task.id}`} label={heading} sessionId={workerSession} bold suffix={p.suffix} />
            ) : (
              <Line>
                <Text bold>{heading}</Text>
                {p.suffix}
              </Line>
            )}
          </Box>
          <Box flexShrink={0} marginLeft={1}>
            {typeof p.right === 'string' ? <Text dimColor>{p.right}</Text> : p.right}
          </Box>
        </Box>
      )
    }

    // どの節も、1列目が項目名かID、2列目が状態。セッション名とタスクの題名は最後の列に置き、幅が足りなければそこから切り詰められる。
    return (
      <Box flexDirection="column">
        <Heading first>Team</Heading>
        <Row id="team-id" cells={[<Line>ID:</Line>, <Line>{team.teamId}</Line>]} />
        <Row id="team-status" cells={[<Line>Status:</Line>, <Label status={state} />]} />
        <Row
          id="team-leader"
          cells={[
            <Line>Leader:</Line>,
            canJump(team.leaderSessionId) ? (
              <JumpLink id="jump-leader" label={shorten(team.leader)} sessionId={team.leaderSessionId} />
            ) : (
              <Line>{team.leader}</Line>
            ),
          ]}
        />
        <Row
          id="team-progress"
          cells={[
            <Line>Progress:</Line>,
            // 項目名は1列目に描くので、Progressには値（3 / 3）を名前として渡し、valueTextは空にして百分率を描かせない。
            <Progress label={`${done} / ${total}`} value={done} max={max} valueText="" />,
          ]}
        />
        <Heading>Worker</Heading>
        {team.workers.length === 0 && <Text dimColor>まだいません</Text>}
        {/* ワーカーは、Markdownの表の列として横に並べる。見出しの行に状態の絵文字と名前、次の行に担当中のタスク。
            表の罫線と列の位置は画面が描くので、VS Codeで文字の幅がそろわなくても、列がずれない。名前を押すと、そのワーカーのタブを前面に出す。 */}
        {team.workers.length > 0 && <WorkerTable />}
        {/* 利用者の判断待ち。答えを待っている事項を、尋ねた順に並べる。無ければ節を描かない。
            1行目に事項のIDと内容、2行目にタスク（担当のワーカー名を添える）と尋ねた日時。 */}
        {team.asks.length > 0 && (
          <Box key="asks" flexDirection="column">
            <Heading>{`Ask (${team.asks.length})`}</Heading>
            {team.asks.map(a => {
              const meta = [a.task !== '' ? taskRef(team, a.task) : '', a.askedAt !== '' ? `${a.askedAt}に尋ねた` : ''].filter(s => s !== '')
              return (
                <Box key={`ask-${a.id}`} flexDirection="column">
                  <Line>
                    <Text bold>{`❓ ${a.id}: `}</Text>
                    {a.text}
                  </Line>
                  {meta.length > 0 && (
                    <Box marginLeft={2}>
                      <Line dimColor>{meta.join('、')}</Line>
                    </Box>
                  )}
                </Box>
              )
            })}
          </Box>
        )}
        <Heading>Task</Heading>
        {openTasks.map(t => {
          // 実装状況の無いチーム（今までの team.json）では、今までと同じく、題名の後ろに報告の一言（note）を「 - 」でつなぐ。
          // 実装状況のあるチームでは、一言は対応方針の次の行に描く。対応方針（30文字まで）と一言（20文字まで）は、1行に収まらないため。
          const suffix = !team.tracked && t.note !== '' ? ` - ${t.note}` : ''
          const note = team.tracked ? t.note : ''
          // 2行目から：問題、対応方針、報告の一言、実装状況。値の無い行は描かない。
          // 記録していない報告があるタスクは、状況の行に「報告あり（未記録）」を添える。状況の行が無いチームでは、この語だけの行にする。
          const base = situationOf(t, team)
          const situation = reported.has(t.id) ? (base !== null ? `${base} · ${UNRECORDED_LABEL}` : UNRECORDED_LABEL) : base
          const lines: [string, string][] = [
            ['problem', t.problem !== '' ? `問題: ${t.problem}` : ''],
            ['approach', t.approach !== '' ? `方針: ${t.approach}` : ''],
            ['note', note !== '' ? `報告: ${note}` : ''],
            ['delivery', situation !== null ? `状況: ${situation}` : ''],
          ]
          return (
            <Box key={t.id} flexDirection="column">
              <TaskLine task={t} suffix={suffix} right={assigneeOf(t.worker)} />
              {lines
                .filter(([, line]) => line !== '')
                .map(([kind, line]) => {
                  // 状況の行のPRの番号は、押すとPRのページを開くリンクにする。
                  const pr = kind === 'delivery' && situation !== null ? prMarkdown(t, '状況: ', situation.slice(deliveryLabel(t).length)) : null
                  return (
                    <Box key={`${kind}-${t.id}`} marginLeft={2}>
                      {pr !== null ? <Markdown key={`pr-${t.id}`} dimColor text={pr} /> : <Line dimColor>{line}</Line>}
                    </Box>
                  )
                })}
            </Box>
          )
        })}
        {graph && Svg && (
          <Box flexDirection="column">
            <Heading>Dependency</Heading>
            {/* 大きさをSVGの本来の大きさに固定する。指定しないと、ペインの幅に合わせて拡大され、文字の大きさが変わるため。 */}
            <Svg source={graph.source} alt={graph.alt} width={graph.width} height={graph.height} />
          </Box>
        )}
        <TodoSection />
        {/* Doneの節は、ペインの一番下に置く。終わったタスクが、まだ終わっていないタスクとToDoを下に押し出さないようにするため。
            1つのタスクを1行にし、右端に実装状況か、保留か完了かを書く（closedLabel関数）。 */}
        {closedTasks.length > 0 && (
          <Box key="done" flexDirection="column">
            <Heading>{`Done (${closedTasks.length})`}</Heading>
            {/* 新しくDoneに移したものから並べ、上限（doneLimit）の件数だけを描く。超えた分は、最後の1行にまとめる。 */}
            {byDoneAt(closedTasks)
              .slice(0, doneLimit)
              .map(t => (
                <Box key={`done-${t.id}`} flexDirection="column">
                  <TaskLine
                    task={t}
                    suffix=""
                    done
                    right={(() => {
                      // コミット済みのままDoneに移したタスク（closed）と、PRをマージせずに閉じたタスクの、右端のPRの番号もリンクにする。
                      const label = closedLabel(t)
                      const unmerged = unmergedParts(t)
                      const pr = unmerged !== null && label === partsLabel(unmerged) ? prMarkdown(t, '', '', unmerged) : label === deliveryLabel(t) ? prMarkdown(t, '', '') : null
                      return pr !== null ? <Markdown key={`pr-done-${t.id}`} dimColor text={pr} /> : label
                    })()}
                  />
                </Box>
              ))}
            {closedTasks.length > doneLimit && (
              <Box key="done-more" marginLeft={2}>
                <Line dimColor>{`ほか${closedTasks.length - doneLimit}件`}</Line>
              </Box>
            )}
          </Box>
        )}
      </Box>
    )
  })
}
