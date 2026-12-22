// plan-dispatch の team.json のうち、このmodが読む部分。
export type Worker = {
  id: string
  session: string
  // セッションのID。タブへのジャンプに使う。古いSkillのチームと、参加を受け付ける前は空。
  sessionId: string
  status: string
  task: string | null
}

export type Task = {
  id: string
  title: string
  status: string
  worker: string | null
  dependsOn: string[]
  // 担当のワーカーの最後の報告（done か blocked）を一言で表した言葉。リーダーが team.json に書く。まだ無ければ空。
  note: string
  // 問題と対応方針（1行ずつ）。リーダーがタスクを作るときに書く。無ければ空。
  problem: string
  approach: string
  // 実装状況。チームのどのタスクにも無ければ（今までの team.json）null。一部のタスクだけにあれば、無いタスクは status から決める。
  delivery: Delivery | null
  // 最後の段階。無ければ merged。
  goal: Delivery
  // そのタスクの変更を含むPRの番号。
  prs: number[]
  // マージされずに閉じられたPRの番号。リーダーが unmerged の操作で prs から移す。無ければ空。
  closedPrs: number[]
  // 一連のタスク（Planから続くタスク）の最初のタスクのID。無ければ空。状況の行の「（T115へ引き継ぎ）」を決めるために使う。
  chain: string
  // Doneの節に移す印。リーダーが、結果のすべてをToDoに移したときと、利用者が完了か保留を指示したときに付ける。
  // 一連のタスクは、マージしたときにSkillのスクリプトが付ける。
  closed: boolean
  // Doneの節に移した日時（ミリ秒）。無いか、日時として読めなければ null。Doneの節を新しい順に並べるために使う。
  doneAt: number | null
}

// タスクの実装状況。Plan済み、実装済み、コミット・PR済み、マージ済み。
export type Delivery = 'planned' | 'implemented' | 'committed' | 'merged'

// 利用者の判断を待っている事項（team.json の asks[] のうち、答えが空で、保留（heldAs）にしていないもの）。
export type Ask = {
  id: string
  // 事項のタスクID。タスクに結び付かない事項は空。
  task: string
  text: string
  // 尋ねた日時（ISO 8601）。無ければ空。
  askedAt: string
}

export type Team = {
  teamId: string
  status: string
  leader: string
  leaderSessionId: string
  workers: Worker[]
  tasks: Task[]
  // 答えを待っている事項。asks の無い今までの team.json では空。
  asks: Ask[]
  // どれかのタスクに実装状況（delivery）があるか。無ければ、今までの表示（題名の後ろの一言、作業を終えたタスクの数）にする。
  tracked: boolean
  updatedAt: string
}

// ペインに描くもの。チームが1つも無い（探したディレクトリ）、このタブのチームがまだ無い、知らない版、このタブのチーム。
// チームのときは、チームのディレクトリの絶対パス（dir）と、このタブのセッションのID（self）も持つ。
export type View =
  | { kind: 'none'; dir: string }
  | { kind: 'not-created'; dir: string }
  | { kind: 'unknown-version'; version: string }
  // reported は、記録していない報告（チームの reports/ と、Copilot の送信箱に残っているもの）の対象のタスクIDかワーカーID。
  | { kind: 'team'; team: Team; dir: string; self: string; reported: string[] }

// plan-dispatch の todo.json の1件のうち、このmodが読む部分。まだどのチームのタスクにもしていない作業。
export type Todo = {
  id: string
  title: string
  // 概要の、空でない行の先頭の3行まで。
  summary: string[]
  // 問題と対応方針（1行ずつ）。無ければ空。どちらも無いToDoは、概要を表示する。
  problem: string
  approach: string
  // 対応するPlanのファイルのパス。無ければ空。
  plan: string
  // 関連する、または先に終わる必要があるタスクやToDoの、名前かID。
  related: string[]
  // 保留から入ったToDoの元（判断待ちの事項のID（Q03）か、タスクID（T55））と、そのチームID。保留でなければ空。
  from: string
  fromTeam: string
}

// ToDoの表示。todo.json が無い、読めたToDoの一覧、知らない版。
export type TodoView = { kind: 'none' } | { kind: 'list'; todos: Todo[] } | { kind: 'unknown-version'; version: string }

declare module 'claude-code' {
  interface PluginState {
    'plan-dispatch-view': {
      todos: Shaped<TodoView>
      // リポジトリのGitHubのURL（https://github.com/<owner>/<repo>）。PRの番号をリンクにするために使う。GitHubでないか、読めなければ空。
      github: Shaped<string>
      view: Shaped<View>
      // join で参加したタブで表示するチームID。空なら、このタブのセッションのIDで選ぶ。
      teamId: Shaped<string>
    }
  }
}
