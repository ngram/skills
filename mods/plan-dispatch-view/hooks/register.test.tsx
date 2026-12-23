import type { FsEntry, On } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'

// 利用者がプロンプトでEnterを押したときの送信元。
const TYPED = { wait: false, origin: { kind: 'composer' } } as const

const PANE = {
  plugin: 'plan-dispatch-view',
  component: 'Pane',
  requestId: 'plan-dispatch-view',
  props: {
    title: 'plan-dispatch',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const TEAM = {
  version: 1,
  teamId: '20261115_sample',
  status: 'active',
  plan: 'plan/20261115_sample.md',
  leader: 'skills-e1',
  // 既定のテストでは、このタブがリーダーとする。
  leaderSessionId: 'session-me',
  invokedAs: '/anthropic-skills:plan-dispatch',
  maxAgents: 10,
  sessionsAtStart: ['skills-e1'],
  baselineStatus: [],
  workers: [
    { id: 'WA01', session: 'tab-d3', status: 'working', task: 'T02', lastRequest: { kind: 'assign', task: 'T02', answered: false } },
    { id: 'WA02', session: 'tab-00', status: 'idle', task: null, lastRequest: { kind: 'assign', task: 'T01', answered: true } },
  ],
  tasks: [
    { id: 'T01', title: '雛形を書く', status: 'done', worker: 'WA02', dependsOn: [] },
    { id: 'T02', title: 'テストを書く', status: 'assigned', worker: 'WA01', dependsOn: ['T01'] },
    { id: 'T03', title: 'READMEを書く', status: 'pending', worker: null, dependsOn: [] },
  ],
  updatedAt: '2026-11-17T04:00:00Z',
}

// メインの作業ツリーのルートと、セッションのID。セッションは、worktreeの中で動いているものとする。
// ドライブ名の無い絶対パスにする。Linuxでは「C:/…」が相対パスとして扱われるため。
const REPO = '/work/repo'
const WORKTREE = '/work/repo/.claude/worktrees/fix'
const ME = 'session-me'
const BASE = `${REPO}/plan/.dispatch`
// ●の色。VS Code拡張のタブの点（未読はオレンジ、応答待ちは青）にそろえた値。
const GREEN = '#2f8f5b'
const ORANGE = '#D97757'
const BLUE = '#3B82F6'
const GRAY = '#8a8f98'

// チームのディレクトリを置き換える。teams は、チームのディレクトリ名から、fs.read が返す本文の列への対応。
// 本文の列は、使い切ったら最後の値を返し続ける。mtimes は、team.json の更新時刻（無ければ1）。
function engine(
  on: On,
  teams: Record<string, string[]> | null,
  options: {
    mtimes?: Record<string, number>
    sessionId?: string
    repo?: boolean
    root?: string
    // gitのファイル（worktreeの .git と、gitdir の下の commondir など）。キーは「/work/repo」から始まるパス、値は本文か、ディレクトリなら 'dir'。
    // ここに無い .git は、無いものとする。
    git?: Record<string, string>
    // チームのディレクトリからの相対パス（「<チームのディレクトリ>/tasks/T01.md」）から、本文への対応。無いパスは読めない。
    files?: Record<string, string>
    // process.run の終了コード。'throw' なら起動できなかったことにする。
    exitCode?: number | 'throw'
    // plan/.dispatch/todo.json の本文の列。無ければ、ファイルが無いものとする。
    todo?: string[]
    // メインの作業ツリーの .git/config の本文。無ければ、読めないものとする。
    gitConfig?: string
    // ルートからの相対パスで、あることにするファイル（Planのファイルなど）。
    exists?: string[]
    // チームの reports/ のファイル。キーは「<チームのディレクトリ>/reports/<ファイル名>」、値は本文。
    reports?: Record<string, string>
    // Copilotの送信箱（plan/.dispatch/copilot/outbox）のファイル名。無ければ、送信箱が無いものとする。
    outbox?: string[]
    // ListAgents ツールの結果の列。呼び出しごとに次の値を返し、使い切ったら最後の値を返し続ける。
    // 'throw' なら呼び出しが失敗したことにする。無ければ、ListAgents が無いものとする。
    agents?: (Record<string, unknown> | 'throw')[]
    // スラッシュコマンドの名前から、スキルの本文への対応。プロンプトがそのコマンドなら、エンジンと同じく、プロンプトの下で skill.prompt を発生させる。
    skills?: Record<string, string>
    // skills を使うときの、テストの $。プロンプトの下から skill.prompt を発生させるのに使う。
    self?: Engine
    // true なら、modが $.command.run で起動したコマンドを、エンジンが拒否したことにする。
    commandFails?: boolean
  } = {},
) {
  // $.fs.write に渡したパス（「/work/repo」から）と本文。
  const writes: { path: string; text: string }[] = []
  // プロンプトの下まで届いた context。プロンプトごとに1つ。
  const contexts: string[][] = []
  // reports/ のファイルの一覧。キーは、チームのディレクトリの reports/ の絶対パス。
  const reportDirs = new Map<string, string[]>()
  for (const rel of Object.keys(options.reports ?? {})) {
    const dir = `${BASE}/${rel.slice(0, rel.lastIndexOf('/'))}`
    reportDirs.set(dir, [...(reportDirs.get(dir) ?? []), rel.slice(rel.lastIndexOf('/') + 1)])
  }
  const OUTBOX = `${BASE}/copilot/outbox`
  // $.fs.list の1件。kind を FsEntry の型にするため、戻り値の型を書く（書かないと string に広がる）。
  const file = (name: string, kind: FsEntry['kind'] = 'file'): FsEntry => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })
  const opened: string[] = []
  const paths: string[] = []
  // $.fs.read に渡したパスだけ。modがタスクのファイルを読まないことを確かめるために使う。
  const readPaths: string[] = []
  const runs: string[][] = []
  const toasts: string[] = []
  const counts: Record<string, number> = {}
  // エンジンは、Windowsではパスの区切りを「\」にし、ドライブ名（「C:」）を付けて渡すので、「/」にそろえ、「/work/repo」より前を除いて比べる。
  // ルートを「C:/work/repo」にしたテストでも、Linuxではエンジンが作業ディレクトリを前に付けることがあるため、「/work/repo」から比べる。
  const norm = (path: string) => {
    const p = path.replace(/\\/gu, '/')
    const i = p.indexOf(REPO)
    return i === -1 ? p : p.slice(i)
  }
  const nameOf = (path: string) => norm(path).slice(BASE.length + 1).split('/')[0] ?? ''
  on('command.register', () => ({ value: { command: 'plan-dispatch-view' } }))
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  // 読み直しのタイマーは、テストが時計を進めない限り動かない。
  const clock = mock.clock(on)
  // ListAgents の呼び出しの回数。
  const agentCalls = { count: 0 }
  on('tool.call', { tool: 'ListAgents' }, () => {
    const list = options.agents
    if (list === undefined) throw new Error('No such tool available: ListAgents')
    const r = list[Math.min(agentCalls.count, list.length - 1)]
    agentCalls.count += 1
    if (r === 'throw' || r === undefined) throw new Error('ListAgents failed')
    return { result: r, text: '' }
  })
  on('session.repo', () => ({
    value: options.repo === false ? null : { root: options.root ?? REPO, remote: null, internal: false, name: null },
  }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    if (options.exitCode === 'throw') throw new Error('spawn code ENOENT')
    const exitCode = options.exitCode ?? 0
    return {
      value: { exitCode, stdout: '', stderr: exitCode === 0 ? '' : 'not found', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('session.root', () => ({ value: WORKTREE }))
  on('session.id', () => ({ value: options.sessionId ?? ME }))
  on('fs.exists', (_, e) => {
    paths.push(norm(e.path))
    if (norm(e.path) === `${BASE}/todo.json`) return { value: options.todo !== undefined }
    if ((options.exists ?? []).some(rel => norm(e.path) === `${REPO}/${rel}`)) return { value: true }
    if (norm(e.path) === `${REPO}/.git/config`) return { value: options.gitConfig !== undefined }
    if (reportDirs.has(norm(e.path))) return { value: true }
    if (norm(e.path) === OUTBOX) return { value: options.outbox !== undefined }
    return { value: teams !== null && norm(e.path) === BASE }
  })
  on('fs.list', (_, e) => {
    paths.push(norm(e.path ?? ''))
    const reports = reportDirs.get(norm(e.path ?? ''))
    // reports/ の中の done/ は、記録した報告の置き場で、数えないことを確かめるために、いつも置く。
    if (reports !== undefined) return { value: [...reports.map(name => file(name)), file('done', 'dir')] }
    if (norm(e.path ?? '') === OUTBOX) return { value: [...(options.outbox ?? []).map(name => file(name)), file('done', 'dir')] }
    return { value: Object.keys(teams ?? {}).map(name => file(name, 'dir')) }
  })
  on('fs.stat', (_, e) => {
    const git = options.git?.[norm(e.path)]
    if (git !== undefined) return { value: { kind: git === 'dir' ? 'dir' : 'file', size: 100, mtimeMs: 1, isLink: false } }
    if (norm(e.path).endsWith('/.git')) throw new Error(`ENOENT: ${e.path}`)
    return { value: { kind: 'file', size: 100, mtimeMs: options.mtimes?.[nameOf(e.path)] ?? 1, isLink: false } }
  })
  on('fs.read', (_, e) => {
    paths.push(norm(e.path))
    readPaths.push(norm(e.path))
    const git = options.git?.[norm(e.path)]
    if (git !== undefined && git !== 'dir') return { value: git }
    if (norm(e.path) === `${REPO}/.git/config`) {
      if (options.gitConfig === undefined) throw new Error('ENOENT: .git/config')
      return { value: options.gitConfig }
    }
    const rel = norm(e.path).slice(BASE.length + 1)
    if (rel === 'todo.json') {
      const reads = options.todo ?? []
      const n = counts[rel] ?? 0
      counts[rel] = n + 1
      const body = reads[Math.min(n, reads.length - 1)]
      if (body === undefined) throw new Error('ENOENT: todo.json')
      return { value: body }
    }
    if (rel.includes('/reports/')) {
      const body = options.reports?.[rel]
      if (body === undefined) throw new Error(`ENOENT: ${rel}`)
      return { value: body }
    }
    if (rel.includes('/tasks/')) {
      const body = options.files?.[rel]
      if (body === undefined) throw new Error(`ENOENT: ${rel}`)
      return { value: body }
    }
    const name = nameOf(e.path)
    const reads = teams?.[name] ?? ['']
    const n = counts[name] ?? 0
    counts[name] = n + 1
    return { value: reads[Math.min(n, reads.length - 1)] ?? '' }
  })
  // 既にあるファイルには書かない（ifVersion: 0）。reports に渡したファイルと、このテストで書いたファイルを、あるものとする。
  on('fs.write', (_, e) => {
    const path = norm(e.path)
    const taken = writes.some(w => w.path === path) || Object.keys(options.reports ?? {}).some(rel => `${BASE}/${rel}` === path)
    if (e.ifVersion === 0 && taken) return { value: { isSet: false, version: 1 } }
    writes.push({ path, text: e.text })
    return { value: { isSet: true, version: 1 } }
  })
  // skill.prompt のあとにモデルが読む本文。スキルごとに1つ。
  const skillTexts: string[] = []
  // modが $.command.run で起動したコマンド（「名前 引数」）。
  const commands: string[] = []
  on('prompt.submit', async (_, e) => {
    contexts.push([...(e.context ?? [])])
    const body = e.command === undefined ? undefined : options.skills?.[e.command.name]
    if (body !== undefined && e.command !== undefined && options.self !== undefined) {
      const r = await options.self.skill.prompt({ skill: e.command.name, text: body, frontmatter: {}, source: 'plugin', pluginName: 'ngram', path: `/skills/${e.command.name}/SKILL.md` })
      skillTexts.push(r.text)
    }
    return { text: e.text }
  })
  on('skill.prompt', (_, e) => ({ text: e.text }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.receive', (_, e) => ({ text: e.text }))
  on('command.run', (_, e) => {
    if (options.commandFails === true) throw new Error(`unknown command: ${e.command}`)
    commands.push(`${e.command} ${e.args}`.trim())
    return { text: '' }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { opened, paths, readPaths, runs, toasts, writes, contexts, clock, agentCalls, skillTexts, commands }
}

// 1つのチーム（20261115_sample）だけがあるときの teams。
const one = (...reads: string[]) => ({ '20261115_sample': reads })

// 利用者が /plan-dispatch-view と入力したときの、コマンドの実行。
const VIEW_COMMAND = {
  command: 'plan-dispatch-view',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

async function submit($: Engine, name: string, args: string) {
  await $.prompt.submit({ ...TYPED, text: `/${name} ${args}`, command: { name, args } })
}

test('ワーカーとタスクの表と進み具合を、vscodeとterminalの画面に描く', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'plan/20261115_sample.md')

  for (const surface of ['vscode', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /20261115_sample/ }))?.text).toBe('20261115_sample')
    for (const name of ['ID:', 'Status:', 'Leader:', 'Progress:']) {
      expect(await ui.find({ type: 'Text', text: name }), `${surface}の画面に項目名${name}が無い`).toBeTruthy()
    }
    expect(await ui.find({ type: 'Text', text: /^Active$/ }), `${surface}の画面にチームの状態が無い`).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /^skills-e1$/ }), `${surface}の画面にリーダーが無い`).toBeTruthy()
    expect(await ui.find({ text: /1 \/ 3/ }), `${surface}の画面に進み具合が無い`).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /^Worker$/ }), `${surface}の画面にWorkerの見出しが無い`).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /^Task$/ }), `${surface}の画面にTaskの見出しが無い`).toBeTruthy()
    // 行（キーはワーカーIDかタスクID）のセルが、この順に並ぶ。
    const rows: [string, RegExp][] = [
      // Taskの行は、状態の色の●、IDと題名、担当のワーカーの順。
      ['T01', /^(?:🟢|🟠|🔵|⚪|🔴) T01: 雛形を書く\s*tab-00$/],
      ['T02', /^(?:🟢|🟠|🔵|⚪|🔴) T02: テストを書く\s*tab-d3$/],
      ['T03', /^(?:🟢|🟠|🔵|⚪|🔴) T03: READMEを書く\s*-$/],
    ]
    for (const [key, cells] of rows) {
      expect((await ui.find({ key }))?.text, `${surface}の画面の${key}の行`).toMatch(cells)
    }
    // ワーカーは、Markdownの表の列として横に並べる。見出しの行に状態の絵文字とセッション名（ワーカーIDではない）、次の行に担当中のタスク。
    expect(await workersTable(ui)).toBe('| 🟢 tab\\-d3 | 🟠 tab\\-00 |\n| :---: | :---: |\n| T02 | \\- |')
    await ui.unmount()
  }
})

test('依存関係があれば、vscodeでは図を描き、terminalでは描かない', async ($, on) => {
  const tasks = [
    ...TEAM.tasks,
    // 循環と、存在しないタスクへの依存があっても描ける。
    { id: 'T04', title: '<仕上げ>', status: 'blocked', worker: null, dependsOn: ['T02', 'T03', 'T05', 'T99'] },
    { id: 'T05', title: '循環', status: 'pending', worker: null, dependsOn: ['T04'] },
  ]
  engine(on, one(JSON.stringify({ ...TEAM, tasks })))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^Dependency$/ })).toBeTruthy()
  const svg = await ui.find({ type: 'Svg' })
  const source = String(svg?.props.source)
  expect(source).toMatch(/^<svg [^>]*>.*<\/svg>$/)
  // ノードには、1行目に「タスクID:」、2行目に題名を書く。題名のXMLの記号はエスケープする。
  for (const id of ['T01', 'T02', 'T03', 'T04', 'T05']) expect(source).toContain(`>${id}:</text>`)
  for (const title of ['雛形を書く', 'テストを書く', '&lt;仕上げ&gt;', '循環']) expect(source).toContain(`>${title}</text>`)
  // ノードの幅は、最も長い題名（READMEを書く）が収まる幅にそろえる。
  const widths = [...source.matchAll(/<rect [^>]*width="([\d.]+)"/gu)].map(m => Number(m[1]))
  expect(Math.max(...widths)).toBeGreaterThan(56)
  expect(source).not.toContain('T99')
  // 依存先が完了していれば実線、未完了なら破線。T02→T04、T03→T04、T05→T04、T04→T05 は破線、T01→T02 は実線。
  expect(source.match(/<path d="M[^"]*" fill="none"[^>]*>/gu)?.length).toBe(5)
  expect(source.match(/stroke-dasharray/gu)?.length).toBe(4)
  expect(String(svg?.props.alt)).toContain('T02はT01に依存')
  await ui.unmount()

  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await term.find({ type: 'Text', text: /^Dependency$/ })).toBeFalsy()
  await term.unmount()
})

test('依存関係が無ければ、図を描かない', async ($, on) => {
  const tasks = TEAM.tasks.map(t => ({ ...t, dependsOn: [] }))
  engine(on, one(JSON.stringify({ ...TEAM, tasks })))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Svg' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /^Dependency$/ })).toBeFalsy()
  await ui.unmount()
})

test('タスクが100件で、IDが3桁でも、すべての行を描く', async ($, on) => {
  // 100件のタスク。IDは3桁（T001）になる。
  const tasks = Array.from({ length: 100 }, (_, i) => {
    const id = `T${String(i + 1).padStart(3, '0')}`
    return { id, title: `タスク${i + 1}`, status: 'pending', worker: null, dependsOn: [] }
  })
  engine(on, one(JSON.stringify({ ...TEAM, tasks })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ key: 'T001' }))?.text).toMatch(/^(?:🟢|🟠|🔵|⚪|🔴) T001: タスク1\s*-$/)
  expect((await ui.find({ key: 'T100' }))?.text).toMatch(/^(?:🟢|🟠|🔵|⚪|🔴) T100: タスク100\s*-$/)
  await ui.unmount()
})

test('TeamとWorkerの節で、列の幅をそろえる', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const column = async (width: number) =>
    (await ui.findAll({ type: 'Box' })).filter(b => b.props.width === width).map(b => b.text)
  // Teamの項目名。値の先頭がそろう。
  expect(await column(10)).toEqual(['ID:', 'Status:', 'Leader:', 'Progress:'])
  // Workerは、1人分を同じ幅（●と空白の2桁、名前の8桁、余白1桁）で横に並べる。
  // Workerは、列の位置を画面がそろえるMarkdownの表で描く。
  expect((await ui.find({ key: 'workers' }))?.type).toBe('Markdown')
  await ui.unmount()
})

test('チームの状態の語に色を付け、ワーカーとタスクの状態は絵文字で示す', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // 状態の語を描く、最も内側（文書の順で最後）のText。
  const label = async (word: RegExp) => (await ui.findAll({ type: 'Text', text: word })).at(-1)
  const color = async (word: RegExp) => (await label(word))?.props.color
  expect(await color(/^Active$/)).toBe('suggestion')
  expect((await label(/^Active$/))?.props.bold).toBe(true)
  // ワーカーとタスクの状態は、語を書かず、●の色だけで示す。色はVS Code拡張のタブの点にそろえる（作業中は緑、報告済みはオレンジ、未着手は灰色）。
  // WA01は作業中、WA02は完了したT01を報告して待機中。T01は完了、T02は作業中、T03は未着手。
  const dots = (await ui.findAll({ type: 'Text', text: /^(?:🟢|🟠|🔵|⚪|🔴) $/ })).map(t => t.text)
  // タスクは行の先頭の絵文字（T01は完了、T02は作業中、T03は未着手）、ワーカーは表の中の絵文字（WA01は作業中、WA02は報告済み）。
  expect(dots).toEqual(['🟠 ', '🟢 ', '⚪ '])
  expect(await workersTable(ui)).toMatch(/^\| 🟢 .* \| 🟠 /u)
  expect(await ui.find({ type: 'Text', text: /^(Working|Idle|Done|Pending)$/ }), '状態を語で書いている').toBeFalsy()
  // 状態のほかは、色も太字も付けない。
  const id = await ui.find({ type: 'Text', text: /^WA01$/ })
  expect(id?.props.color).toBeUndefined()
  expect(id?.props.bold).toBeFalsy()
  await ui.unmount()
})

// Skill の呼び出し名。入れ方（そのまま、plan-dispatch か ngram のプラグイン、claude.aiからの同期）で、コロンの前が変わる。
const SKILL_CALLS = ['plan-dispatch', 'plan-dispatch:plan-dispatch', 'ngram:plan-dispatch', 'anthropic-skills:plan-dispatch']

test('どの入れ方の呼び出し名でもペインを開き、ほかのプロンプトでは開かない', async ($, on) => {
  const { opened } = engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })

  await $.prompt.submit({ ...TYPED, text: 'ふつうのプロンプト' })
  // コロンの後ろが plan-dispatch でない名前では開かない。
  for (const name of ['plan-dispatch-view-other', 'plan-dispatch-view', 'ngram:plan-dispatch-x', 'plan-dispatch:plan-review', 'ngram:', 'plan-dispatch:']) {
    await submit($, name, 'x')
  }
  expect(opened.length).toBe(0)

  for (const name of SKILL_CALLS) {
    await submit($, name, 'plan/20261115_sample.md')
  }
  expect(opened).toEqual(SKILL_CALLS.map(() => 'plan-dispatch-view'))
})

test('autoOpen が無効なら、Skill を呼んでも開かない', { options: { autoOpen: false } }, async ($, on) => {
  const { opened } = engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'anthropic-skills:plan-dispatch', 'plan/20261115_sample.md')
  expect(opened.length).toBe(0)
})

test('チームが無ければ、その旨を描く', async ($, on) => {
  engine(on, null)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /チームがありません/ }))?.text).toMatch(/^チームがありません/)
  await ui.unmount()
})

test('JSONが壊れていれば、前の表示を残す', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM), '{"version": 1, "teamId": "書きかけ'))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^20261115_sample$/ })).toBeTruthy()
  await ui.unmount()
})

test('知らない版の team.json は表示せず、modの更新を促す', async ($, on) => {
  engine(on, one(JSON.stringify({ ...TEAM, version: 2 })))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /modを更新/ }))?.text).toMatch(/版（2）/)
  expect(await ui.find({ type: 'Text', text: /^WA01/ })).toBeFalsy()
  await ui.unmount()
})

test('狭いとき（プロンプトの上）は、要約だけを描く', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({
    ...PANE,
    surface: 'vscode',
    props: { ...PANE.props, placement: 'inline', bodyColumns: 60, scroll: { offset: 0, bodyRows: 12 } },
  })
  expect((await ui.find({ type: 'Text', text: /Workers 2/ }))?.text).toBe('Active  Workers 2 (1 working), Tasks 1/3 done, 0 blocked')
  expect(await ui.find({ type: 'Text', text: /T01/ })).toBeFalsy()
  expect(await ui.find({ text: /Progress:/ }),'進み具合の名前が広い表示とそろっていない').toBeTruthy()
  await ui.unmount()
})

test('行の切り詰めを画面に任せ、チームの状態はチームIDとは別の行に描く', async ($, on) => {
  const long = { ...TEAM, teamId: '20261117_a-very-long-plan-name', status: 'done' }
  engine(on, one(JSON.stringify(long)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  for (const placement of ['dock', 'inline'] as const) {
    const ui = await $.ui.mount({
      ...PANE,
      surface: 'vscode',
      props: { ...PANE.props, placement, bodyColumns: 20, scroll: { offset: 0, bodyRows: 12 } },
    })
    const id = await ui.find({ type: 'Text', text: /^20261117_/ })
    expect(id?.text, `${placement}でチームIDを自前で切り詰めている`).toBe('20261117_a-very-long-plan-name')
    expect(id?.props.wrap, `${placement}で切り詰めを画面に任せていない`).toBe('truncate-end')
    expect(await ui.find({ type: 'Text', text: /^Done(  |$)/ }), `${placement}でチームの状態が見えない`).toBeTruthy()
    await ui.unmount()
  }
})

test('worktreeの中のセッションでも、メインの作業ツリーのルートの plan/.dispatch を読む', async ($, on) => {
  const { paths } = engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: WORKTREE, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  expect(paths.length).toBeGreaterThan(0)
  // チームのファイルと、PRのリンクに使うメインの作業ツリーの .git/config のほかは読まない。
  expect(paths.filter(p => !p.startsWith(BASE) && p !== `${REPO}/.git/config`), '作業ディレクトリ（worktree）を基準に探している').toEqual([])
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^20261115_sample$/ })).toBeTruthy()
  await ui.unmount()
})

test('gitのリポジトリでなければ、セッションのプロジェクトのルートを基準にし、探した場所を表示する', async ($, on) => {
  engine(on, null, { repo: false })
  await $.session.start({ cwd: WORKTREE, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /チームがありません/ }))?.text).toContain(`${WORKTREE}/plan/.dispatch`)
  await ui.unmount()
})

test('チームが複数あれば、このタブのセッションが記録されているチームを、より新しいチームより先に表示する', async ($, on) => {
  const mine = { ...TEAM, teamId: '202611181000', leaderSessionId: 'other', workers: [{ ...TEAM.workers[0], sessionId: ME }] }
  const newer = { ...TEAM, teamId: '202611181100', leaderSessionId: 'other' }
  engine(on, { '202611181000': [JSON.stringify(mine)], '202611181100': [JSON.stringify(newer)] }, {
    mtimes: { '202611181000': 1, '202611181100': 2 },
  })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^202611181000$/ }), 'ワーカーとして記録されているチームを表示していない').toBeTruthy()
  await ui.unmount()
})

test('このタブが関わるチームが無ければ、ほかのタブのチームを表示せず、まだ作成されていないことを描く', async ($, on) => {
  // 新しいチームを作るリーダーのタブで、team.json を書く前。ほかのタブの進行中のチームと、完了したチームがある。
  const active = { ...TEAM, teamId: '202611181000', leaderSessionId: 'other' }
  const done = { ...TEAM, teamId: '202611181200', leaderSessionId: 'other', status: 'done' }
  engine(on, { '202611181000': [JSON.stringify(active)], '202611181200': [JSON.stringify(done)] }, {
    mtimes: { '202611181000': 1, '202611181200': 2 },
  })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  for (const placement of ['dock', 'inline'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode', props: { ...PANE.props, placement } })
    expect(await ui.find({ type: 'Text', text: /このタブのチームは、まだ作成されていません/ }), `${placement}で未作成と描いていない`).toBeTruthy()
    expect(await ui.find({ text: /20261118/ }), `${placement}でほかのタブのチームを描いている`).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /チームがありません/ })).toBeFalsy()
    await ui.unmount()
  }
})

test('このタブのチームが作られたら、未作成の表示から、そのチームの表示に変わる', async ($, on) => {
  const other = { ...TEAM, teamId: '202611181000', leaderSessionId: 'other' }
  const mine = { ...TEAM, teamId: '202611181100' }
  const teams: Record<string, string[]> = { '202611181000': [JSON.stringify(other)] }
  engine(on, teams, { mtimes: { '202611181000': 2, '202611181100': 1 } })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  let ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /まだ作成されていません/ })).toBeTruthy()
  await ui.unmount()

  // リーダーが team.json を書いたあとの読み直し。ほかのタブのチームのほうが新しくても、このタブのチームを表示する。
  teams['202611181100'] = [JSON.stringify(mine)]
  await submit($, 'plan-dispatch', 'x')
  ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^202611181100$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /まだ作成されていません/ })).toBeFalsy()
  await ui.unmount()
})

for (const autoOpen of [true, false]) {
  test(`join で参加したタブでは、ペインを自動で開かず、/plan-dispatch-view で開くとそのチームを表示する（autoOpen が${autoOpen}）`, { options: { autoOpen } }, async ($, on) => {
    const target = { ...TEAM, teamId: '202611181000', leaderSessionId: 'other' }
    const newer = { ...TEAM, teamId: '202611181100', leaderSessionId: 'other' }
    const { opened } = engine(on, { '202611181000': [JSON.stringify(target)], '202611181100': [JSON.stringify(newer)] }, {
      mtimes: { '202611181000': 1, '202611181100': 2 },
    })
    await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'join 202611181000 WA03 skills-e1')
    expect(opened, 'join でペインを開いている').toEqual([])
    await $.command.run(VIEW_COMMAND)
    expect(opened).toEqual(['plan-dispatch-view'])
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect(await ui.find({ type: 'Text', text: /^202611181000$/ }), '参加したチームを表示していない').toBeTruthy()
    await ui.unmount()
  })
}

for (const name of SKILL_CALLS) {
  test(`join で参加したタブは、そのチームを表示する（${name}）`, async ($, on) => {
    const target = { ...TEAM, teamId: '202611181000', leaderSessionId: 'other' }
    const newer = { ...TEAM, teamId: '202611181100', leaderSessionId: 'other' }
    const { opened } = engine(on, { '202611181000': [JSON.stringify(target)], '202611181100': [JSON.stringify(newer)] }, {
      mtimes: { '202611181000': 1, '202611181100': 2 },
    })
    await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
    await submit($, name, 'join 202611181000 WA03 skills-e1')
    expect(opened, 'join でペインを開いている').toEqual([])
    // join ではペインを自動で開かないので、利用者が /plan-dispatch-view で開く。
    await $.command.run(VIEW_COMMAND)
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect(await ui.find({ type: 'Text', text: /^202611181000$/ }), '参加したチームを表示していない').toBeTruthy()
    await ui.unmount()
  })
}

// 結果の表示とタブへのジャンプ。リーダーとWA01はセッションのIDを持ち、WA02は持たない（参加を受け付ける前）。
const LEADER_ID = '11111111-1111-4111-8111-111111111111'
const WA01_ID = '22222222-2222-4222-8222-222222222222'
const JUMP = {
  ...TEAM,
  leaderSessionId: LEADER_ID,
  workers: [{ ...TEAM.workers[0], sessionId: WA01_ID }, TEAM.workers[1]],
}
const T01_FILE = [
  '# T01：雛形を書く',
  '',
  '## 目的',
  '',
  '雛形を用意する。',
  '',
  '## 結果',
  '',
  '### 要約',
  '',
  '雛形を書いた。',
  '',
  '### 変えたファイル',
  '',
  '- templates/a.md',
  '',
].join('\n')
const T01_PATH = '20261115_sample/tasks/T01.md'
// ジャンプのリンクのURL。modは、このURLからセッションIDを取り出してタブを開く。
// Workerの節の表（Markdown）の本文。
const workersTable = async (ui: { find: (q: { key: string }) => Promise<{ props: Record<string, unknown> } | undefined> }) =>
  String((await ui.find({ key: 'workers' }))?.props.text).replaceAll('\u00a0', '')
const hrefOf = (sessionId: string) => `https://plan-dispatch.invalid/session/${sessionId}`

test('タスクの題名を押すと、担当のワーカーのタブをVS Codeのコマンドで開く', async ($, on) => {
  const { runs } = engine(on, one(JSON.stringify(JUMP)), { sessionId: LEADER_ID, files: { [T01_PATH]: T01_FILE } })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // T02の担当はWA01（セッションIDあり）。
  await ui.press({ key: 'jump-task-T02', link: { href: hrefOf(WA01_ID) } })
  expect(runs).toEqual([['code', '--open-url', `vscode://anthropic.claude-code/open?session=${WA01_ID}`]])
  // T01の担当のWA02はセッションIDが無く、T03は担当がいないので、ボタンにしない。題名はそのまま描く。
  expect(await ui.find({ key: 'jump-task-T01' })).toBeFalsy()
  expect(await ui.find({ key: 'jump-task-T03' })).toBeFalsy()
  // タスクのファイルの結果の要約は、ペインに描かない（タスクのファイルを読まない）。
  expect((await ui.find({ key: 'T01' }))?.text).toMatch(/^(?:🟢|🟠|🔵|⚪|🔴) T01: 雛形を書く\s*tab-00$/)
  expect(await ui.find({ text: /雛形を書いた|雛形を用意する/ }), 'タスクのファイルの中身を描いている').toBeFalsy()
  await ui.unmount()
})

test('ワーカーのタブでは、自分の担当のタスクをボタンにしない', async ($, on) => {
  engine(on, one(JSON.stringify(JUMP)), { sessionId: WA01_ID })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'jump-task-T02' })).toBeFalsy()
  expect((await ui.find({ key: 'T02' }))?.text).toMatch(/^(?:🟢|🟠|🔵|⚪|🔴) T02: テストを書く\s*tab-d3$/)
  await ui.unmount()
})

test('ワーカーIDを押すと、そのワーカーのセッションのタブをVS Codeのコマンドで開く', async ($, on) => {
  const { runs } = engine(on, one(JSON.stringify(JUMP)), { sessionId: LEADER_ID })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'workers', link: { href: hrefOf(WA01_ID) } })
  expect(runs).toEqual([['code', '--open-url', `vscode://anthropic.claude-code/open?session=${WA01_ID}`]])
  // 名前は、表の中のMarkdownのリンクとして描く。セッションのIDが無いワーカー（WA02）と、このタブ自身（リーダー）は、リンクにしない。
  expect(await workersTable(ui)).toBe(`| 🟢 [tab\\-d3](${hrefOf(WA01_ID)}) | 🟠 tab\\-00 |\n| :---: | :---: |\n| T02 | \\- |`)
  expect(await ui.find({ key: 'jump-leader' })).toBeFalsy()
  expect(await ui.find({ type: 'Button' }), 'ボタンを描いている').toBeFalsy()
  await ui.unmount()
})

test('ワーカーのタブでは、リーダーの名前を押すとリーダーのタブを開く', async ($, on) => {
  const { runs } = engine(on, one(JSON.stringify(JUMP)), { sessionId: WA01_ID })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await workersTable(ui), 'このタブ自身をリンクにしている').not.toContain(hrefOf(WA01_ID))
  await ui.press({ key: 'jump-leader', link: { href: hrefOf(LEADER_ID) } })
  expect(runs).toEqual([['code', '--open-url', `vscode://anthropic.claude-code/open?session=${LEADER_ID}`]])
  await ui.unmount()
})

test('Windowsでは、code を cmd.exe で実行する', async ($, on) => {
  const { runs } = engine(on, one(JSON.stringify(JUMP)), { sessionId: LEADER_ID, root: 'C:/work/repo' })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'workers', link: { href: hrefOf(WA01_ID) } })
  expect(runs[0]?.slice(0, 5)).toEqual(['cmd.exe', '/d', '/c', 'code', '--open-url'])
  await ui.unmount()
})

for (const [exitCode, message] of [
  [1, /終了コード1/],
  ['throw', /codeを実行できません/],
] as const) {
  test(`VS Codeのコマンドが失敗しても（${exitCode}）、トーストで知らせ、ペインは描き続ける`, async ($, on) => {
    const { toasts } = engine(on, one(JSON.stringify(JUMP)), { sessionId: LEADER_ID, exitCode })
    await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    await ui.press({ key: 'workers', link: { href: hrefOf(WA01_ID) } })
    expect(toasts.at(-1)).toMatch(message)
    expect(await ui.find({ key: 'workers' })).toBeTruthy()
    await ui.unmount()
  })
}

test('ターミナルでは、ジャンプのボタンを描かず、問題と対応方針と実装状況は描く', async ($, on) => {
  const team = { ...JUMP, tasks: JUMP.tasks.map(t => (t.id === 'T01' ? { ...t, problem: '雛形が無い', approach: '雛形を書く', delivery: 'implemented' } : t)) }
  const { paths } = engine(on, one(JSON.stringify(team)), { sessionId: LEADER_ID, files: { [T01_PATH]: T01_FILE } })
  await $.session.start({ cwd: REPO, surface: 'terminal', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await workersTable(ui)).not.toContain('plan-dispatch.invalid')
  expect(await ui.find({ key: 'jump-task-T02' })).toBeFalsy()
  expect((await ui.find({ key: 'problem-T01' }))?.text).toBe('問題: 雛形が無い')
  expect((await ui.find({ key: 'approach-T01' }))?.text).toBe('方針: 雛形を書く')
  expect((await ui.find({ key: 'delivery-T01' }))?.text).toBe('状況: 実装済み（コミットの指示待ち）')
  expect(paths.filter(p => p.includes('/tasks/')), 'タスクのファイルを読んでいる').toEqual([])
  await ui.unmount()
})

test('依存関係の図は、ペインの幅にかかわらず、SVGの本来の大きさで描く', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  for (const bodyColumns of [60, 200]) {
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode', props: { ...PANE.props, bodyColumns } })
    const svg = await ui.find({ type: 'Svg' })
    const size = String(svg?.props.source).match(/^<svg [^>]*width="(\d+(?:\.\d+)?)" height="(\d+(?:\.\d+)?)"/u)
    expect(svg?.props.width, `幅${bodyColumns}で幅を固定していない`).toBe(Number(size?.[1]))
    expect(svg?.props.height).toBe(Number(size?.[2]))
    await ui.unmount()
  }
})

test('ジャンプのリンクは、題名のMarkdownの記号をエスケープして描き、押すと1回だけ開く', async ($, on) => {
  const team = { ...JUMP, tasks: JUMP.tasks.map(t => (t.id === 'T02' ? { ...t, title: '[a](b) *c*' } : t)) }
  const { runs } = engine(on, one(JSON.stringify(team)), { sessionId: LEADER_ID })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const text = String((await ui.find({ key: 'jump-task-T02' }))?.props.text)
  expect(text).toBe(`**[T02: \\[a\\]\\(b\\) \\*c\\*](${hrefOf(WA01_ID)})**`)
  await ui.press({ key: 'jump-task-T02', link: { href: hrefOf(WA01_ID) } })
  expect(runs.length).toBe(1)
  await ui.unmount()
})

test('節の見出しの左に、テーマの色の縦線を描く', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  for (const name of ['Team', 'Worker', 'Task', 'Dependency']) {
    expect((await ui.find({ key: `heading-${name}` }))?.text, `${name}の見出しに縦線が無い`).toBe(`▍${name}`)
  }
  // 見出しの文字は、本文より2段大きいtitleにする。
  for (const name of ['Team', 'Worker', 'Task', 'Dependency']) {
    expect((await ui.findAll({ type: 'Text', text: new RegExp(`^${name}$`) })).at(-1)?.props.size).toBe('title')
  }
  const bars = (await ui.findAll({ type: 'Text', text: /^▍$/ })).map(t => t.props.color)
  expect(bars).toEqual(['claude', 'claude', 'claude', 'claude'])
  await ui.unmount()
})

test('blockedのタスクと、その担当のワーカーは青、いなくなったワーカーは赤の絵文字にする', async ($, on) => {
  const team = {
    ...TEAM,
    workers: [TEAM.workers[0], { ...TEAM.workers[1], status: 'gone' }],
    tasks: TEAM.tasks.map(t => (t.id === 'T02' ? { ...t, status: 'blocked' } : t)),
  }
  engine(on, one(JSON.stringify(team)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const dots = (await ui.findAll({ type: 'Text', text: /^(?:🟢|🟠|🔵|⚪|🔴) $/ })).map(t => t.text)
  // T01（完了）、T02（blocked）、T03（未着手）。ワーカーは、WA01（T02がblocked）が青、WA02（いなくなった）が赤の絵文字。
  expect(dots).toEqual(['🟠 ', '🔵 ', '⚪ '])
  expect(await workersTable(ui)).toMatch(/^\| 🔵 .* \| 🔴 /u)
  // 依存関係の図のノードも、同じ色で塗る。
  const source = String((await ui.find({ type: 'Svg' }))?.props.source)
  expect(source).toContain(`fill="${BLUE}"`)
  expect(source).toContain(`fill="${ORANGE}"`)
  await ui.unmount()
})

test('ワーカーは、IDではなくセッション名で表示し、長い名前は末尾を「…」にして省略する', async ($, on) => {
  const team = {
    ...JUMP,
    workers: [
      { ...JUMP.workers[0], session: 'a-very-long-session-name-for-test' },
      { ...JUMP.workers[1], session: '日本語のとても長いセッション名' },
    ],
  }
  engine(on, one(JSON.stringify(team)), { sessionId: LEADER_ID })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // 表示幅（全角2桁、半角1桁）で8桁に収め、収まらなければ末尾を「…」にする。リンクの文字も省略する。
  const table = await workersTable(ui)
  expect(table).toContain(`[a\\-very\\-…](${hrefOf(WA01_ID)})`)
  expect(table).toContain('| 🟠 日本語… |')
  // Taskの行の右端（担当のワーカー）も、同じ名前で表示する。
  expect((await ui.find({ key: 'T01' }))?.text).toMatch(/日本語…$/)
  expect(await ui.find({ text: /WA0\d/ }), 'ワーカーIDを表示している').toBeFalsy()
  await ui.unmount()
})

test('Copilotのワーカー（session が copilot）は、Workerの表とTaskの行の担当で「Copilot」と表示する', async ($, on) => {
  // WA02 を、Skillの決まりどおり session を copilot、ref と sessionId を空にしたCopilotのワーカーにする。T01の担当。
  const team = { ...JUMP, workers: [JUMP.workers[0], { ...JUMP.workers[1], session: 'copilot', ref: '', sessionId: '' }] }
  engine(on, one(JSON.stringify(team)), { sessionId: LEADER_ID })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const table = await workersTable(ui)
  expect(table).toContain('| 🟠 Copilot |')
  expect(table).not.toContain('copilot')
  expect((await ui.find({ key: 'T01' }))?.text).toMatch(/Copilot$/)
  // ほかのワーカーのセッション名は、今までどおり表示する。
  expect(table).toContain(`[tab\\-d3](${hrefOf(WA01_ID)})`)
  await ui.unmount()
})

// Workerの表の2行目（担当中のタスクの行）。
const taskRow = (table: string) => table.split('\n')[2] ?? ''

test('セッションが切れたCopilotのワーカー（gone）は、Workerの表の2行目に「要再接続」と描き、Claude Codeの gone は今までどおり', async ($, on) => {
  // WA01 は担当中のタスクのある、いなくなったClaude Codeのワーカー。WA02 は T01 を担当中の、切れたCopilotのワーカー。
  const team = {
    ...TEAM,
    workers: [
      { ...TEAM.workers[0], status: 'gone' },
      { ...TEAM.workers[1], session: 'copilot', ref: '', sessionId: '', status: 'gone', task: 'T01' },
    ],
  }
  engine(on, one(JSON.stringify(team)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const table = await workersTable(ui)
  expect(table).toMatch(/^\| 🔴 tab\\-d3 \| 🔴 Copilot \|$/mu)
  // 状態を先に、担当中のタスクを括弧の中に書く（「T01：要再接続」の形にしない）。
  expect(taskRow(table)).toBe('| T02 | 要再接続（T01） |')
  await ui.unmount()
})

for (const [status, task, cell] of [
  ['gone', null, '要再接続'],
  ['invited', null, '-'],
  ['idle', null, '-'],
] as const) {
  test(`Copilotのワーカーの status が ${status} で担当が無ければ、Workerの表の2行目を「${cell}」にする`, async ($, on) => {
    const team = { ...TEAM, workers: [TEAM.workers[0], { ...TEAM.workers[1], session: 'copilot', ref: '', sessionId: '', status, task }] }
    engine(on, one(JSON.stringify(team)))
    await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect(taskRow(await workersTable(ui))).toBe(`| T02 | ${cell === '-' ? '\\-' : cell} |`)
    await ui.unmount()
  })
}

test('Workerの表は、どの列も中央そろえにし、セルの左右に改行なしの空白で余白を置く', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const raw = String((await ui.find({ key: 'workers' }))?.props.text)
  const pad = '\u00a0\u00a0'
  expect(raw).toBe(
    `| ${pad}🟢 tab\\-d3${pad} | ${pad}🟠 tab\\-00${pad} |\n| :---: | :---: |\n| ${pad}T02${pad} | ${pad}\\-${pad} |`,
  )
  await ui.unmount()
})

test('タスクの題名の後ろに、担当のワーカーの最後の報告の一言（note）を「 - 」でつないで描く', async ($, on) => {
  const team = {
    ...JUMP,
    tasks: JUMP.tasks.map(t =>
      t.id === 'T01' ? { ...t, note: '雛形を3件作成' } : t.id === 'T03' ? { ...t, note: '仕様の確認待ち' } : t,
    ),
  }
  engine(on, one(JSON.stringify(team)), { sessionId: LEADER_ID })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // リンクにならないタスク（T01の担当のWA02はセッションIDが無い）は、題名を太字にし、一言は太字にしない。
  expect((await ui.find({ key: 'T01' }))?.text).toMatch(/^🟠 T01: 雛形を書く - 雛形を3件作成\s*tab-00$/u)
  expect(await ui.find({ type: 'Text', text: /^T01: 雛形を書く$/ })).toBeTruthy()
  expect((await ui.findAll({ type: 'Text', text: /^T01: 雛形を書く$/ })).at(-1)?.props.bold).toBe(true)
  // 担当のいないタスクにも、一言があれば描く。
  expect((await ui.find({ key: 'T03' }))?.text).toMatch(/^⚪ T03: READMEを書く - 仕様の確認待ち\s*-$/u)
  // 一言が無ければ、題名だけ。
  expect(String((await ui.find({ key: 'jump-task-T02' }))?.props.text)).toBe(`**[T02: テストを書く](${hrefOf(WA01_ID)})**`)
  await ui.unmount()
})

const TODO = {
  version: 1,
  todos: [
    {
      id: 'TD01',
      title: 'CIにLinuxを足す',
      summary: 'GitHub ActionsにLinuxのジョブを足す。\nランナーの費用を確かめてから。\n3行目の概要。\n4行目は描かない。',
      plan: 'plan/20261127_ci-linux.md',
      related: ['T02', 'TD02'],
      createdAt: '2026-11-27T10:00:00Z',
    },
    { id: 'TD02', title: '古い手順の削除', summary: '', plan: '', related: [], createdAt: '2026-11-27T10:05:00Z' },
  ],
  updatedAt: '2026-11-27T10:05:00Z',
}

test('ToDoは、ペインの最後に、IDとタスク名、概要（3行まで）、Planと関連するタスクを並べる', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)), { todo: [JSON.stringify(TODO)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'heading-ToDo (2)' }))?.text).toBe('▍ToDo (2)')
  // ToDoの節は、依存関係の図より後ろ（ペインの最後）に置く。
  const all = String((await ui.findAll({ type: 'Box' }))[0]?.text)
  expect(all.indexOf('▍ToDo (2)')).toBeGreaterThan(all.indexOf('▍Dependency'))
  expect(all.indexOf('▍Dependency')).toBeGreaterThan(-1)
  expect((await ui.find({ key: 'todo-TD01' }))?.text).toBe(
    '☐ TD01: CIにLinuxを足す' +
      '↳ GitHub ActionsにLinuxのジョブを足す。' +
      '  ランナーの費用を確かめてから。' +
      '  3行目の概要。' +
      'Plan: [20261127\\_ci\\-linux\\.md](https://plan-dispatch.invalid/plan/plan%2F20261127_ci-linux.md)' +
      '関連: T02, TD02',
  )
  // 概要もPlanも関連も無いToDoは、1行だけ。
  expect((await ui.find({ key: 'todo-TD02' }))?.text).toBe('☐ TD02: 古い手順の削除')
  await ui.unmount()
})

for (const [name, todo] of [
  ['todo.json が無い', undefined],
  ['ToDoが0件', [JSON.stringify({ ...TODO, todos: [] })]],
] as const) {
  test(`${name}なら、ToDoの節を描かない`, async ($, on) => {
    engine(on, one(JSON.stringify(TEAM)), todo ? { todo: [...todo] } : {})
    await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect(await ui.find({ text: /^▍ToDo/ })).toBeFalsy()
    await ui.unmount()
  })
}

test('チームが無いときと、このタブのチームがまだ無いときも、ToDoを描く', async ($, on) => {
  engine(on, null, { todo: [JSON.stringify(TODO)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /チームがありません/ })).toBeTruthy()
  expect(await ui.find({ key: 'todo-TD01' })).toBeTruthy()
  await ui.unmount()
})

test('todo.json が読めないときは前のToDoを残し、知らない版なら更新を促す', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)), {
    todo: [JSON.stringify(TODO), '{"version": 1, "todos": [書きかけ', JSON.stringify({ ...TODO, version: 2 })],
  })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  await submit($, 'plan-dispatch', 'x')
  let ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'todo-TD01' }), '書きかけのときに、前のToDoを残していない').toBeTruthy()
  await ui.unmount()
  await submit($, 'plan-dispatch', 'x')
  ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /todo\.jsonの版/ }))?.text).toMatch(/版（2）/)
  expect(await ui.find({ key: 'todo-TD01' })).toBeFalsy()
  await ui.unmount()
})

test('狭いとき（プロンプトの上）は、要約の行にToDoの件数を足す', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)), { todo: [JSON.stringify(TODO)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({
    ...PANE,
    surface: 'vscode',
    props: { ...PANE.props, placement: 'inline', bodyColumns: 60, scroll: { offset: 0, bodyRows: 12 } },
  })
  expect((await ui.find({ type: 'Text', text: /Workers 2/ }))?.text).toBe(
    'Active  Workers 2 (1 working), Tasks 1/3 done, 0 blocked, ToDo 2',
  )
  await ui.unmount()
})

// 実装状況（delivery）のあるチーム。T01はマージ済み、T02は作業中、T03は未着手、T04はPRを作ったコミット済み、
// T05はPlanだけのタスクで最後の段階まで進んだもの、T06は利用者の指示で終えた調査だけのタスク。
const TRACKED = {
  ...TEAM,
  tasks: [
    { ...TEAM.tasks[0], delivery: 'merged', prs: [33], note: '雛形を3件作成' },
    { ...TEAM.tasks[1], problem: 'テストが無い', approach: '単体テストを書く', delivery: 'planned' },
    { ...TEAM.tasks[2], problem: 'READMEが古い', delivery: 'planned' },
    { id: 'T04', title: '検査の追加', status: 'done', worker: 'WA02', dependsOn: [], problem: '検査が無い', approach: '検査を足す', note: '検査を追加', delivery: 'committed', prs: [33, 34] },
    { id: 'T05', title: '計画を書く', status: 'done', worker: 'WA02', dependsOn: [], delivery: 'planned', goal: 'planned', note: 'Planを作成' },
    { id: 'T06', title: '挙動の調査', status: 'done', worker: 'WA02', dependsOn: [], delivery: 'implemented', goal: 'implemented', closed: true },
  ],
}

test('タスクの題名の下に、問題、対応方針、報告の一言、実装状況の行を描く', async ($, on) => {
  engine(on, one(JSON.stringify(TRACKED)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // 報告の一言は、題名や対応方針の後ろではなく、対応方針の次の行に描く。
  expect((await ui.find({ key: 'T04' }))?.text).toMatch(/^🟠 T04: 検査の追加\s*tab-00問題: 検査が無い方針: 検査を足す報告: 検査を追加状況: PR #33, #34（マージ待ち）$/u)
  expect((await ui.find({ key: 'approach-T04' }))?.text).toBe('方針: 検査を足す')
  expect((await ui.find({ key: 'note-T04' }))?.text).toBe('報告: 検査を追加')
  expect((await ui.find({ key: 'T02' }))?.text).toMatch(/^🟢 T02: テストを書く\s*tab-d3問題: テストが無い方針: 単体テストを書く状況: 作業中$/u)
  // 作業が終わっていないタスクは、実装状況ではなく作業の状態を描く（T02は作業中、T03は未着手）。対応方針の無いタスクは、その行を描かない。
  expect((await ui.find({ key: 'T03' }))?.text).toMatch(/^⚪ T03: READMEを書く\s*-問題: READMEが古い状況: 未着手$/u)
  // Planだけのタスクは、最後の段階まで進んでも、Taskの節に残り、利用者の結果の確認を待つ。対応方針が無くても、一言は「報告:」の行に描く。
  expect((await ui.find({ key: 'T05' }))?.text).toMatch(/^🟠 T05: 計画を書く\s*tab-00報告: Planを作成状況: Plan済み（結果の確認待ち）$/u)
  await ui.unmount()
})

test('マージ済みのタスクと、利用者の指示で終えたタスクは、一番下のDoneの節に1行ずつ移す', async ($, on) => {
  engine(on, one(JSON.stringify(TRACKED)), { todo: [JSON.stringify(TODO)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'heading-Done (2)' }))?.text).toBe('▍Done (2)')
  // Taskの節から外れ、Doneの節に移る。
  expect(await ui.find({ key: 'T01' })).toBeFalsy()
  expect(await ui.find({ key: 'T06' })).toBeFalsy()
  // VS Code拡張の画面では、Doneの節の「タスクID: 題名」は、タスクのファイルを開くリンクになる。
  expect((await ui.find({ key: 'done-T01' }))?.text).toMatch(/^🟣 \*\*\[T01: 雛形を書く\]\([^)]+\)\*\*\s*マージ済み #33$/u)
  expect((await ui.find({ key: 'done-T06' }))?.text).toMatch(/^🟣 \*\*\[T06: 挙動の調査\]\([^)]+\)\*\*\s*実装済み$/u)
  // Doneの節は、ToDoの節より下（ペインの一番下）に置く。
  const all = String((await ui.findAll({ type: 'Box' }))[0]?.text)
  expect(all.indexOf('▍Done (2)')).toBeGreaterThan(all.indexOf('▍ToDo (2)'))
  // 進み具合は、Doneの節に移したタスクを数える。
  expect(await ui.find({ text: /2 \/ 6/ })).toBeTruthy()
  // 依存関係の図では、Doneに移したタスクを紫、作業を終えて残っているタスクをオレンジで塗る。
  const source = String((await ui.find({ type: 'Svg' }))?.props.source)
  expect(source).toContain('fill="#8250df"')
  await ui.unmount()
})

test('狭いときは、作業を終えてDoneに移っていないタスクの数を to close で示す', async ($, on) => {
  engine(on, one(JSON.stringify(TRACKED)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({
    ...PANE,
    surface: 'vscode',
    props: { ...PANE.props, placement: 'inline', bodyColumns: 60, scroll: { offset: 0, bodyRows: 12 } },
  })
  // T04（PRのマージ待ち）とT05（利用者の指示待ち）。
  expect((await ui.find({ type: 'Text', text: /Workers 2/ }))?.text).toBe('Active  Workers 2 (1 working), Tasks 2/6 done, 2 to close, 0 blocked')
  await ui.unmount()
})

test('実装状況の無いチームは、今までと同じく、題名の後ろに一言を描き、Doneの節を描かない', async ($, on) => {
  const team = { ...TEAM, tasks: TEAM.tasks.map(t => (t.id === 'T01' ? { ...t, note: '雛形を3件作成', problem: '雛形が無い' } : t)) }
  engine(on, one(JSON.stringify(team)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'T01' }))?.text).toMatch(/^🟠 T01: 雛形を書く - 雛形を3件作成\s*tab-00問題: 雛形が無い$/u)
  expect(await ui.find({ key: 'delivery-T01' })).toBeFalsy()
  expect(await ui.find({ text: /^▍Done/ })).toBeFalsy()
  expect(await ui.find({ text: /1 \/ 3/ })).toBeTruthy()
  await ui.unmount()
})

test('一部のタスクだけに実装状況があれば、無いタスクを status から決め、知らない値は無いものとして扱う', async ($, on) => {
  const team = {
    ...TEAM,
    tasks: [
      // 実装状況が無い完了のタスクは、実装済みとみなし、Doneに移さない。
      TEAM.tasks[0],
      { ...TEAM.tasks[1], delivery: 'planned' },
      // 知らない値の delivery は、無いものとみなす。知らない値の goal は merged とみなす。
      { ...TEAM.tasks[2], delivery: 'shipped', goal: 'released', prs: ['x', 0, 7] },
    ],
  }
  engine(on, one(JSON.stringify(team)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'delivery-T01' }))?.text).toBe('状況: 実装済み（コミットの指示待ち）')
  // 作業が終わっていないタスクは、実装状況が無くても、作業の状態を描く（T02は作業中、T03は未着手）。
  expect((await ui.find({ key: 'delivery-T02' }))?.text).toBe('状況: 作業中')
  expect((await ui.find({ key: 'delivery-T03' }))?.text).toBe('状況: 未着手')
  expect(await ui.find({ text: /^▍Done/ })).toBeFalsy()
  await ui.unmount()
})

test('ToDoに問題か対応方針があれば、概要の代わりにその行を描く', async ($, on) => {
  const todo = {
    ...TODO,
    todos: [{ ...TODO.todos[0], problem: 'Linuxで試していない', approach: 'CIにLinuxを足す' }, { ...TODO.todos[1], approach: '手順を消す' }],
  }
  engine(on, one(JSON.stringify(TEAM)), { todo: [JSON.stringify(todo)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'todo-TD01' }))?.text).toBe(
    '☐ TD01: CIにLinuxを足す' + '問題: Linuxで試していない' + '方針: CIにLinuxを足す' + 'Plan: [20261127\\_ci\\-linux\\.md](https://plan-dispatch.invalid/plan/plan%2F20261127_ci-linux.md)' + '関連: T02, TD02',
  )
  expect((await ui.find({ key: 'todo-TD02' }))?.text).toBe('☐ TD02: 古い手順の削除方針: 手順を消す')
  await ui.unmount()
})
test('作業中のタスクは、実装状況が無くても「Plan済み」ではなく作業の状態を描き、進められないタスクはその旨を描く', async ($, on) => {
  // 利用者が見つけた例：実装状況のあるチームで、作業中（assigned）で delivery の無いタスクが「Plan済み」と出た。
  const team = {
    ...TRACKED,
    tasks: [
      ...TRACKED.tasks,
      { id: 'T13', title: '作業中のタスク', status: 'assigned', worker: 'WA01', dependsOn: [] },
      { id: 'T14', title: '止まったタスク', status: 'blocked', worker: 'WA01', dependsOn: [], delivery: 'planned', note: '仕様の確認待ち' },
    ],
  }
  engine(on, one(JSON.stringify(team)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'delivery-T13' }))?.text).toBe('状況: 作業中')
  expect((await ui.find({ key: 'delivery-T14' }))?.text).toBe('状況: 進められない')
  expect(await ui.find({ text: /Plan済み（結果の確認待ち）/ }), '作業を終えたPlanだけのタスク（T05）に、結果の確認待ちの印が無い').toBeTruthy()
  await ui.unmount()
})

test('closed のタスクは、作業を終えていなくてもDoneに移し、保留は「保留」、作業を終えずに完了としたタスクは「完了」と描く', async ($, on) => {
  const team = {
    ...TRACKED,
    tasks: [
      ...TRACKED.tasks,
      // 利用者が保留を指示した未着手のタスクと、作業中のまま完了を指示したタスク。
      { id: 'T07', title: '保留のタスク', status: 'pending', worker: null, dependsOn: [], delivery: 'planned', closed: true, note: '保留：優先度が低い' },
      { id: 'T08', title: '打ち切ったタスク', status: 'assigned', worker: 'WA01', dependsOn: [], delivery: 'planned', closed: true },
      // closed の無い、作業を終えたPlan済みのタスクは、Taskの節に残る（T05と同じ）。
    ],
  }
  engine(on, one(JSON.stringify(team)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'heading-Done (4)' }))?.text).toBe('▍Done (4)')
  expect(await ui.find({ key: 'T07' })).toBeFalsy()
  // VS Code拡張の画面では、Doneの節の「タスクID: 題名」は、タスクのファイルを開くリンクになる。
  expect((await ui.find({ key: 'done-T07' }))?.text).toMatch(/^🟣 \*\*\[T07: 保留のタスク\]\([^)]+\)\*\*\s*保留$/u)
  expect((await ui.find({ key: 'done-T08' }))?.text).toMatch(/^🟣 \*\*\[T08: 打ち切ったタスク\]\([^)]+\)\*\*\s*完了$/u)
  expect(await ui.find({ key: 'T05' }), 'closed の無いPlan済みのタスクをDoneに移している').toBeTruthy()
  await ui.unmount()
})
// 依存関係の図から外すタスク。D は Done の節に移したタスク（マージ済みか closed）、O は終わっていないタスク。
const done = (id: string, dependsOn: string[] = []) => ({ id, title: `完了${id}`, status: 'done', worker: null, dependsOn, delivery: 'merged' })
const open = (id: string, dependsOn: string[] = []) => ({ id, title: `作業${id}`, status: 'pending', worker: null, dependsOn, delivery: 'planned' })
const nodesOf = (source: string) => [...source.matchAll(/>(T\d+):<\/text>/gu)].map(m => m[1])

test('依存関係の図では、終わっていないタスクが直接にも間接にも依存していない、Doneのタスクを外す', async ($, on) => {
  const tasks = [
    // Doneどうしがつながっているだけ（T03 → T04）。どちらも外す。
    done('T03'),
    done('T04', ['T03']),
    // 終わっていない T17 が Done の T16 に依存し、T16 は Done の T15 に依存する。T16 も T15 も残す。
    done('T15'),
    done('T16', ['T15']),
    open('T17', ['T16']),
    // 終わっていないタスクどうしの依存は、今と同じく描く。
    open('T18', ['T17']),
  ]
  engine(on, one(JSON.stringify({ ...TEAM, tasks })))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const source = String((await ui.find({ type: 'Svg' }))?.props.source)
  expect(nodesOf(source).sort()).toEqual(['T15', 'T16', 'T17', 'T18'])
  // 外したタスクへの矢印も描かない。残るのは T15 → T16、T16 → T17、T17 → T18 の3本。
  expect(source.match(/<path d="M[^"]*" fill="none"[^>]*>/gu)?.length).toBe(3)
  expect(String((await ui.find({ type: 'Svg' }))?.props.alt)).not.toContain('T04')
  // Doneの節には、外したタスクも残る。
  expect(await ui.find({ key: 'done-T04' })).toBeTruthy()
  await ui.unmount()
})

test('外した結果、依存の線が1本も無くなれば、依存関係の図を描かない', async ($, on) => {
  // 依存があるのは Done どうし（T01 → T02）だけ。T03 は終わっていないが、依存が無い。
  const tasks = [done('T01'), { ...done('T02', ['T01']), delivery: 'planned', goal: 'planned', closed: true }, open('T03')]
  engine(on, one(JSON.stringify({ ...TEAM, tasks })))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Svg' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /^Dependency$/ })).toBeFalsy()
  await ui.unmount()
})

test('実装状況の無いチームでは、作業を終えたタスクを終わったものとして、依存関係の図から外す', async ($, on) => {
  // T01（作業を終えた）→ T02（作業を終えた）は外し、T01 → T03（未着手）の T01 は残す。
  const tasks = [
    { id: 'T01', title: 'a', status: 'done', worker: null, dependsOn: [] },
    { id: 'T02', title: 'b', status: 'done', worker: null, dependsOn: ['T01'] },
    { id: 'T03', title: 'c', status: 'pending', worker: null, dependsOn: ['T01'] },
  ]
  engine(on, one(JSON.stringify({ ...TEAM, tasks })))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const source = String((await ui.find({ type: 'Svg' }))?.props.source)
  expect(nodesOf(source).sort()).toEqual(['T01', 'T03'])
  // Taskの節には、今までと同じく、作業を終えたタスクも残る。
  expect(await ui.find({ key: 'T02' })).toBeTruthy()
  await ui.unmount()
})
// Doneの節の上限。T01〜T05はマージ済みで、Doneに移した日時が違う。T06とT07は日時の無いDoneのタスク（今までの team.json）。
const DONE_AT = {
  ...TEAM,
  tasks: [
    { ...done('T01'), doneAt: '2026-11-29T01:00:00Z' },
    { ...done('T02'), doneAt: '2026-11-29T05:00:00Z' },
    { ...done('T03'), doneAt: '2026-11-29T03:00:00Z' },
    { ...done('T04'), doneAt: '2026-11-29T02:00:00Z' },
    { ...done('T05'), doneAt: 'いつか' },
    done('T06'),
    { ...done('T07'), delivery: 'planned', goal: 'planned', closed: true },
    open('T08'),
  ],
}
const doneRows = async (ui: { findAll: (q: { type: string }) => Promise<{ key?: unknown }[]> }) =>
  (await ui.findAll({ type: 'Box' })).map(b => String(b.key ?? '')).filter(k => /^done-/u.test(k))

test('Doneの節は、Doneに移した日時の新しい順に並べ、日時の無いタスクはその後ろにタスクIDの大きい順に並べる', async ($, on) => {
  engine(on, one(JSON.stringify(DONE_AT)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // T05の日時は読めないので、日時の無いタスクとして扱う。
  expect(await doneRows(ui)).toEqual(['done-T02', 'done-T03', 'done-T04', 'done-T01', 'done-T07', 'done-T06', 'done-T05'])
  expect(await ui.find({ key: 'done-more' })).toBeFalsy()
  await ui.unmount()
})

test('Doneの節は、上限（doneLimit）を超えた分を「ほか<件数>件」の1行にまとめ、Progressは全件を数える', { options: { doneLimit: 3 } }, async ($, on) => {
  engine(on, one(JSON.stringify(DONE_AT)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'heading-Done (7)' }))?.text).toBe('▍Done (7)')
  expect(await doneRows(ui)).toEqual(['done-T02', 'done-T03', 'done-T04', 'done-more'])
  expect((await ui.find({ key: 'done-more' }))?.text).toBe('ほか4件')
  expect(await ui.find({ text: /7 \/ 8/ }), 'Progressが隠した分を数えていない').toBeTruthy()
  await ui.unmount()
})

// 数でない値（文字列など）は、Claude Codeが設定の検査で受け付けないので、modには届かない。
for (const doneLimit of [0, -1, 2.5]) {
  test(`doneLimit が1以上の整数でなければ（${JSON.stringify(doneLimit)}）、既定の20件にする`, { options: { doneLimit } }, async ($, on) => {
    const tasks = Array.from({ length: 22 }, (_, i) => done(`T${String(i + 1).padStart(2, '0')}`))
    engine(on, one(JSON.stringify({ ...TEAM, tasks })))
    await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    const rows = await doneRows(ui)
    expect(rows.length).toBe(21)
    expect(rows[0]).toBe('done-T22')
    expect((await ui.find({ key: 'done-more' }))?.text).toBe('ほか2件')
    await ui.unmount()
  })
}
test('ToDoのPlanと関連は、別の行に分け、Planはファイル名だけを描き、値の無い行は描かない', async ($, on) => {
  const todo = {
    ...TODO,
    todos: [
      { ...TODO.todos[0], problem: 'Linuxで試していない', approach: 'CIにLinuxを足す' },
      // Planだけのもの（Windowsの区切りの「\」でも、ファイル名だけにする）と、関連だけのもの。
      { ...TODO.todos[1], plan: 'plan\\sub\\20261129_plan-dispatch-copilot.md' },
      { id: 'TD03', title: '関連だけ', summary: '概要。', plan: '', related: ['T05'], createdAt: '2026-11-27T10:10:00Z' },
    ],
  }
  engine(on, one(JSON.stringify(TEAM)), { todo: [JSON.stringify(todo)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // 並びは、問題、方針、Plan、関連の順。Planと関連は、今までと同じ字下げ（4桁）。
  // Planのファイル名は、押すとファイルを開くリンクになる。
  expect((await ui.find({ key: 'todo-plan-TD01' }))?.text).toBe('Plan: [20261127\\_ci\\-linux\\.md](https://plan-dispatch.invalid/plan/plan%2F20261127_ci-linux.md)')
  expect((await ui.find({ key: 'todo-related-TD01' }))?.text).toBe('関連: T02, TD02')
  expect((await ui.find({ key: 'todo-plan-TD01' }))?.props.marginLeft).toBe(4)
  expect((await ui.find({ key: 'todo-related-TD01' }))?.props.marginLeft).toBe(4)
  expect((await ui.find({ key: 'todo-TD01' }))?.text).toMatch(/問題: .*方針: .*Plan: .*関連: /u)
  expect((await ui.find({ key: 'todo-TD02' }))?.text).toBe(
    '☐ TD02: 古い手順の削除Plan: [20261129\\_plan\\-dispatch\\-copilot\\.md](https://plan-dispatch.invalid/plan/plan%5Csub%5C20261129_plan-dispatch-copilot.md)',
  )
  expect(await ui.find({ key: 'todo-related-TD02' })).toBeFalsy()
  // 問題と方針の無い今までのToDoは、概要、Plan、関連の順。
  expect((await ui.find({ key: 'todo-TD03' }))?.text).toBe('☐ TD03: 関連だけ↳ 概要。関連: T05')
  expect(await ui.find({ key: 'todo-plan-TD03' })).toBeFalsy()
  await ui.unmount()
})
// PRの番号とPlanのファイルのリンク。
const ORIGIN = (url: string) => `[core]\n\trepositoryformatversion = 0\n[remote "upstream"]\n\turl = https://github.com/other/fork.git\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
const PR_LINKS = '状況: PR [\\#33](https://github.com/owner/repo/pull/33), [\\#34](https://github.com/owner/repo/pull/34)'

for (const url of ['git@github.com:owner/repo.git', 'ssh://git@github.com/owner/repo.git', 'https://github.com/owner/repo.git', 'https://github.com/owner/repo/']) {
  test(`origin が ${url} なら、状況の行のPRの番号を、PRのページへのリンクにする`, async ($, on) => {
    engine(on, one(JSON.stringify(TRACKED)), { gitConfig: ORIGIN(url) })
    await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    const pr = await ui.find({ key: 'pr-T04' })
    expect(pr?.type).toBe('Markdown')
    expect(pr?.props.text).toBe(`${PR_LINKS}（マージ待ち）`)
    // GitHubのページは画面が開くので、modが答えるリンク（pressableLinks）にしない。
    expect(pr?.props.pressableLinks).toBeUndefined()
    await ui.unmount()
  })
}

for (const [name, options] of [
  ['origin がGitHubでない', { gitConfig: ORIGIN('https://gitlab.com/owner/repo.git') }],
  ['.git/config が読めない', {}],
  ['origin が無い', { gitConfig: '[core]\n\tbare = false\n' }],
] as const) {
  test(`${name}なら、PRの番号を文字で描く`, async ($, on) => {
    engine(on, one(JSON.stringify(TRACKED)), options)
    await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect(await ui.find({ key: 'pr-T04' })).toBeFalsy()
    expect((await ui.find({ key: 'delivery-T04' }))?.text).toBe('状況: PR #33, #34（マージ待ち）')
    await ui.unmount()
  })
}

test('ターミナルでは、PRの番号とPlanのファイルを文字で描く', async ($, on) => {
  engine(on, one(JSON.stringify(TRACKED)), { gitConfig: ORIGIN('git@github.com:owner/repo.git'), todo: [JSON.stringify(TODO)] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'pr-T04' })).toBeFalsy()
  expect(await ui.find({ key: 'todo-plan-link-TD01' })).toBeFalsy()
  expect((await ui.find({ key: 'todo-plan-TD01' }))?.text).toBe('Plan: 20261127_ci-linux.md')
  await ui.unmount()
})

test('コミット済みのままDoneに移したタスクの、右端のPRの番号もリンクにする', async ($, on) => {
  const team = { ...TRACKED, tasks: TRACKED.tasks.map(t => (t.id === 'T04' ? { ...t, closed: true } : t)) }
  engine(on, one(JSON.stringify(team)), { gitConfig: ORIGIN('git@github.com:owner/repo.git') })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'pr-done-T04' }))?.props.text).toBe(PR_LINKS.replace('状況: ', ''))
  await ui.unmount()
})

for (const [root, argv] of [
  [REPO, ['code', '-r', `${REPO}/plan/20261127_ci-linux.md`]],
  ['C:/work/repo', ['cmd.exe', '/d', '/c', 'code', '-r', 'C:/work/repo/plan/20261127_ci-linux.md']],
] as const) {
  test(`ToDoのPlanのファイル名を押すと、そのファイルをVS Codeのエディタで開く（ルートが${root}）`, async ($, on) => {
    const { runs } = engine(on, one(JSON.stringify(TEAM)), { todo: [JSON.stringify(TODO)], exists: ['plan/20261127_ci-linux.md'], root })
    await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    const link = await ui.find({ key: 'todo-plan-link-TD01' })
    const href = 'https://plan-dispatch.invalid/plan/plan%2F20261127_ci-linux.md'
    expect(link?.props.text).toBe(`Plan: [20261127\\_ci\\-linux\\.md](${href})`)
    await ui.press({ key: 'todo-plan-link-TD01', link: { href } })
    expect(runs.length).toBe(1)
    // Windowsでは、エンジンが作業ディレクトリを前に付けることがあるので、末尾の引数はルートから比べる。
    expect(runs[0]?.slice(0, -1)).toEqual(argv.slice(0, -1))
    expect(runs[0]?.at(-1)?.replace(/\\/gu, '/').endsWith('/work/repo/plan/20261127_ci-linux.md')).toBe(true)
    await ui.unmount()
  })
}

// Doneの節のタスクのファイルのリンク（ルートからの相対パスを、URLの部品としてエンコードしたもの）。
const taskFileHref = (id: string) => `https://plan-dispatch.invalid/plan/${encodeURIComponent(`plan/.dispatch/20261115_sample/tasks/${id}.md`)}`

test('Doneの節のタスクIDと題名を押すと、タブではなくタスクのファイルをVS Codeのエディタで開く', async ($, on) => {
  // T01の担当のWA02にもセッションIDを付ける。Doneの節では、タブを持つワーカーのタスクも、タスクのファイルを開く。
  const team = {
    ...TRACKED,
    workers: [{ ...TRACKED.workers[0], sessionId: WA01_ID }, { ...TRACKED.workers[1], sessionId: '33333333-3333-4333-8333-333333333333' }],
    tasks: [...TRACKED.tasks, { id: 'T07', title: '担当なし', status: 'done', worker: null, dependsOn: [], delivery: 'implemented', goal: 'implemented', closed: true }],
  }
  const { runs, readPaths } = engine(on, one(JSON.stringify(team)), {
    exists: ['plan/.dispatch/20261115_sample/tasks/T01.md', 'plan/.dispatch/20261115_sample/tasks/T07.md'],
    // タスクのファイルの中身も用意しておく。modが読もうとすれば読めるので、読まないことを確かめられる。
    files: { '20261115_sample/tasks/T01.md': T01_FILE, '20261115_sample/tasks/T02.md': T01_FILE, '20261115_sample/tasks/T07.md': T01_FILE },
  })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'open-task-T01' }))?.props.text).toBe(`**[T01: 雛形を書く](${taskFileHref('T01')})**`)
  expect(await ui.find({ key: 'jump-task-T01' }), 'Doneの節のタスクを、タブへのジャンプにしている').toBeFalsy()
  await ui.press({ key: 'open-task-T01', link: { href: taskFileHref('T01') } })
  expect(runs.length).toBe(1)
  expect(runs[0]?.slice(0, 2)).toEqual(['code', '-r'])
  expect(runs[0]?.at(-1)?.replace(/\\/gu, '/').endsWith('/work/repo/plan/.dispatch/20261115_sample/tasks/T01.md')).toBe(true)
  // 担当のワーカーがいないタスクも、Doneの節ではタスクのファイルを開ける。
  await ui.press({ key: 'open-task-T07', link: { href: taskFileHref('T07') } })
  expect(runs.at(-1)?.at(-1)?.replace(/\\/gu, '/').endsWith('/work/repo/plan/.dispatch/20261115_sample/tasks/T07.md')).toBe(true)
  // Taskの節のタスク（T02）は、今のとおり担当のワーカーのタブへジャンプする。
  await ui.press({ key: 'jump-task-T02', link: { href: hrefOf(WA01_ID) } })
  expect(runs.at(-1)).toEqual(['code', '--open-url', `vscode://anthropic.claude-code/open?session=${WA01_ID}`])
  expect(await ui.find({ key: 'open-task-T02' })).toBeFalsy()
  // 描くときも、Doneのタスクのファイルを開くときも、タスクのファイルを読まない（有無は fs.exists で見る）。
  await submit($, 'plan-dispatch', 'x')
  expect(readPaths.filter(p => p.includes('/tasks/')), 'modがタスクのファイルを読んでいる').toEqual([])
  expect(readPaths.some(p => p.endsWith('/team.json')), 'team.json を読んだことを記録できていない').toBe(true)
  await ui.unmount()
})

test('Doneの節のタスクのファイルが無ければ、開かずにトーストで知らせる', async ($, on) => {
  const { runs, toasts } = engine(on, one(JSON.stringify(TRACKED)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'open-task-T06', link: { href: taskFileHref('T06') } })
  expect(runs).toEqual([])
  expect(toasts.at(-1)).toMatch(/タスクのファイルがありません/u)
  await ui.unmount()
})

test('ターミナルでは、Doneの節のタスクを文字で描く', async ($, on) => {
  engine(on, one(JSON.stringify(TRACKED)))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'open-task-T01' })).toBeFalsy()
  expect((await ui.find({ key: 'done-T01' }))?.text).toMatch(/^🟣 T01: 雛形を書く\s*マージ済み #33$/u)
  await ui.unmount()
})

test('Planのファイルが無ければ、開かずにトーストで知らせ、形の合わないパスはリンクにしない', async ($, on) => {
  const todo = { ...TODO, todos: [TODO.todos[0], { ...TODO.todos[1], plan: 'plan/a&b c.md' }] }
  const { runs, toasts } = engine(on, one(JSON.stringify(TEAM)), { todo: [JSON.stringify(todo)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'todo-plan-link-TD01', link: { href: 'https://plan-dispatch.invalid/plan/plan%2F20261127_ci-linux.md' } })
  expect(runs).toEqual([])
  expect(toasts.at(-1)).toMatch(/Planのファイルがありません/u)
  // cmd.exe が解釈する記号や空白を含むパスは、文字で描く。
  expect(await ui.find({ key: 'todo-plan-link-TD02' })).toBeFalsy()
  expect((await ui.find({ key: 'todo-plan-TD02' }))?.text).toBe('Plan: a&b c.md')
  await ui.unmount()
})
// マージ済みと実装済みのタスクにも、PRの番号を添える。T09とT10は作業を終えてPRのあるタスク、T11はPRの無いマージ済みのタスク。
const WITH_PRS = {
  ...TRACKED,
  tasks: [
    ...TRACKED.tasks,
    { id: 'T09', title: '三つのPR', status: 'done', worker: null, dependsOn: [], delivery: 'merged', prs: [40, 41, 42] },
    { id: 'T10', title: '実装済みのPR', status: 'done', worker: null, dependsOn: [], delivery: 'implemented', prs: [43] },
    { id: 'T11', title: 'PRの無いマージ', status: 'done', worker: null, dependsOn: [], delivery: 'merged', prs: [] },
  ],
}

test('マージ済みと実装済みのタスクは、語の後ろにPRの番号を2つまで添え、残りは「ほか<件数>件」にする', async ($, on) => {
  engine(on, one(JSON.stringify(WITH_PRS)))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // Doneの節の行の右端。
  expect((await ui.find({ key: 'done-T01' }))?.text).toMatch(/マージ済み #33$/u)
  expect((await ui.find({ key: 'done-T09' }))?.text).toMatch(/マージ済み #40, #41 ほか1件$/u)
  expect((await ui.find({ key: 'done-T11' }))?.text).toMatch(/マージ済み$/u)
  // Taskの節の状況の行。コミット済み（T04）の表示は変えない。
  expect((await ui.find({ key: 'delivery-T10' }))?.text).toBe('状況: 実装済み #43')
  expect((await ui.find({ key: 'delivery-T04' }))?.text).toBe('状況: PR #33, #34（マージ待ち）')
  // ターミナルでは、リンクにしない。
  expect(await ui.find({ key: 'pr-done-T09' })).toBeFalsy()
  expect(await ui.find({ key: 'pr-T10' })).toBeFalsy()
  await ui.unmount()
})

test('VS Code拡張の画面では、マージ済みと実装済みに添えたPRの番号も、PRのページへのリンクにする', async ($, on) => {
  engine(on, one(JSON.stringify(WITH_PRS)), { gitConfig: ORIGIN('git@github.com:owner/repo.git') })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const url = (n: number) => `https://github.com/owner/repo/pull/${n}`
  expect((await ui.find({ key: 'pr-done-T01' }))?.props.text).toBe(`マージ済み [\\#33](${url(33)})`)
  expect((await ui.find({ key: 'pr-done-T09' }))?.props.text).toBe(`マージ済み [\\#40](${url(40)}), [\\#41](${url(41)}) ほか1件`)
  expect((await ui.find({ key: 'pr-T10' }))?.props.text).toBe(`状況: 実装済み [\\#43](${url(43)})`)
  expect((await ui.find({ key: 'pr-T04' }))?.props.text).toBe(`${PR_LINKS}（マージ待ち）`)
  // PRの無いタスクは、リンクにせず「マージ済み」だけを描く。
  expect(await ui.find({ key: 'pr-done-T11' })).toBeFalsy()
  expect((await ui.find({ key: 'done-T11' }))?.text).toMatch(/マージ済み$/u)
  await ui.unmount()
})
// PRをマージせずに閉じたタスク（unmerged --close）。T12は閉じたPRだけのタスク、T13は閉じたPRのほかに別のPRでマージ済みのタスク、
// T14は閉じたPRがあるがDoneに移していない（作り直す）タスク。
const WITH_CLOSED_PRS = {
  ...TRACKED,
  tasks: [
    ...TRACKED.tasks,
    { id: 'T12', title: '閉じたPR', status: 'done', worker: null, dependsOn: [], delivery: 'implemented', prs: [], closedPrs: [61], closed: true, note: 'PR #61を閉じた（未マージ）' },
    { id: 'T13', title: '作り直してマージ', status: 'done', worker: null, dependsOn: [], delivery: 'merged', prs: [62], closedPrs: [61] },
    { id: 'T14', title: '作り直し中', status: 'done', worker: null, dependsOn: [], delivery: 'implemented', prs: [], closedPrs: [63] },
  ],
}

test('PRをマージせずに閉じてDoneに移したタスクは、右端を「未マージ」と閉じたPRの番号にする', async ($, on) => {
  engine(on, one(JSON.stringify(WITH_CLOSED_PRS)), { gitConfig: ORIGIN('git@github.com:owner/repo.git') })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const url = (n: number) => `https://github.com/owner/repo/pull/${n}`
  expect((await ui.find({ key: 'pr-done-T12' }))?.props.text).toBe(`未マージ [\\#61](${url(61)})`)
  // 別のPRでマージ済みになったタスクは、今までどおりマージ済みのPRを示す。
  expect((await ui.find({ key: 'pr-done-T13' }))?.props.text).toBe(`マージ済み [\\#62](${url(62)})`)
  // Doneに移していないタスクは、Taskの節に残り、状況の行は実装済みのまま。
  expect(await ui.find({ key: 'done-T14' })).toBeFalsy()
  expect((await ui.find({ key: 'delivery-T14' }))?.text).toBe('状況: 実装済み（コミットの指示待ち）')
  await ui.unmount()
})

test('ターミナルでは、未マージの表示もリンクにしない', async ($, on) => {
  engine(on, one(JSON.stringify(WITH_CLOSED_PRS)))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ key: 'done-T12' }))?.text).toMatch(/未マージ #61$/u)
  expect(await ui.find({ key: 'pr-done-T12' })).toBeFalsy()
  await ui.unmount()
})
// エンジンがリポジトリを答えない（session.repo が null）worktree のセッション。セッションのプロジェクトのルートは WORKTREE。
for (const [name, gitdir, commondir] of [
  ['絶対パスの gitdir', 'gitdir: /work/repo/.git/worktrees/fix', '../..'],
  ['相対パスの gitdir', 'gitdir: ../../../.git/worktrees/fix', '../..'],
  ['Windowsの区切りとドライブ名の gitdir', 'gitdir: C:\\work\\repo\\.git\\worktrees\\fix', '../..\n'],
  ['絶対パスの commondir', 'gitdir: /work/repo/.git/worktrees/fix', '/work/repo/.git'],
] as const) {
  test(`session.repo が null の worktree では、.git（${name}）からメインの作業ツリーのチームを読む`, async ($, on) => {
    const { paths } = engine(on, one(JSON.stringify(TEAM)), {
      repo: false,
      git: { [`${WORKTREE}/.git`]: `${gitdir}\n`, [`${REPO}/.git/worktrees/fix/commondir`]: commondir },
    })
    await $.session.start({ cwd: WORKTREE, surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect(await ui.find({ type: 'Text', text: /^20261115_sample$/ }), 'メインの作業ツリーのチームを表示していない').toBeTruthy()
    expect(paths.filter(p => p.startsWith(`${WORKTREE}/plan`)), 'worktree の plan/.dispatch を探している').toEqual([])
    await ui.unmount()
  })
}

for (const [name, git] of [
  ['.git がディレクトリ（メインの作業ツリー）', { [`${WORKTREE}/.git`]: 'dir' }],
  ['.git が無い', {}],
  ['.git に gitdir の行が無い', { [`${WORKTREE}/.git`]: 'これは worktree ではない\n' }],
  ['commondir が読めない', { [`${WORKTREE}/.git`]: 'gitdir: /work/repo/.git/worktrees/fix\n' }],
] as const) {
  test(`session.repo が null で、${name}ときは、セッションのプロジェクトのルートを使う`, async ($, on) => {
    engine(on, null, { repo: false, git })
    await $.session.start({ cwd: WORKTREE, surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect((await ui.find({ type: 'Text', text: /チームがありません/ }))?.text).toContain(`${WORKTREE}/plan/.dispatch`)
    await ui.unmount()
  })
}

test('session.repo がメインの作業ツリーのルートを返すときは、その root を使い、セッションのフォルダーの .git は読まない', async ($, on) => {
  const { readPaths } = engine(on, one(JSON.stringify(TEAM)), {
    git: { [`${WORKTREE}/.git`]: 'gitdir: /elsewhere/.git/worktrees/fix\n', [`${REPO}/.git`]: 'dir' },
  })
  await $.session.start({ cwd: WORKTREE, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^20261115_sample$/ })).toBeTruthy()
  expect(readPaths.filter(p => p.endsWith('/.git') || p.endsWith('/commondir'))).toEqual([])
  await ui.unmount()
})

// Claude Code 2.1.332 のVS Code拡張で、リポジトリのフォルダーの外に作ったworktreeのセッションでは、session.repo が
// worktreeのフォルダーを root として返した（型定義では、メインの作業ツリーのルートを返すはずのもの）。
test('session.repo が worktree のフォルダーを返すときも、その .git をたどってメインの作業ツリーのチームを読む', async ($, on) => {
  const { paths } = engine(on, one(JSON.stringify(TEAM)), {
    root: WORKTREE,
    git: { [`${WORKTREE}/.git`]: 'gitdir: /work/repo/.git/worktrees/fix\n', [`${REPO}/.git/worktrees/fix/commondir`]: '../..\n' },
  })
  await $.session.start({ cwd: WORKTREE, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^20261115_sample$/ }), 'メインの作業ツリーのチームを表示していない').toBeTruthy()
  expect(paths.filter(p => p.startsWith(`${WORKTREE}/plan`)), 'worktree の plan/.dispatch を探している').toEqual([])
  await ui.unmount()
})

// ---- 届いた報告の記録と、リーダーのタブのリマインド ----

// ワーカーのメッセージがリーダーのタブに届いたときの本文（T68で確かめた形）。
const PEER = { kind: 'peer' } as const
const message = (body: string, from = 'WA01') =>
  `<cross-session-message from="11111111-1111-4111-8111-111111111111" from-name="${from}" from-mode="prompting">\n${body}\n</cross-session-message>`
const REPORTS = `${BASE}/20261115_sample/reports`
// 決まりの念押しの2行。どのプロンプトにも足す。
const RULES = [
  '決まり：このターンで利用者に判断を求めたら team_update.mjs の ask で記録し、答えを受けたら resolve、あとで決めると言われたら hold を実行する。',
  '決まり：利用者への返答でタスクに初めて触れる箇所には、T55（WA04）の形で担当のワーカーを添える。',
]
const HEADER = 'plan-dispatch（チーム20261115_sample）の記録の状況。このタブがリーダーなので、modがプロンプトごとに足している。'

test('リーダーのタブに届いた報告を、reports/ に、受け取った日時と対象と種類の名前で書き、配達は変えない', async ($, on) => {
  const { writes } = engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  const text = message('plan-dispatch 20261115_sample done T02\nテストを追加')
  expect(await $.session.receive({ origin: PEER, text })).toEqual({ text })
  expect(writes.length).toBe(1)
  // 日時は「:」を含まない形（team_file.mjs の listReports が読む名前）。
  expect(writes[0]?.path).toMatch(new RegExp(`^${REPORTS}/\\d{8}T\\d{9}Z-T02-done\\.json$`, 'u'))
  const body = JSON.parse(writes[0]!.text)
  expect({ ...body, receivedAt: undefined }).toEqual({ kind: 'done', target: 'T02', word: 'テストを追加', from: 'WA01', receivedAt: undefined, team: '20261115_sample' })
  expect(Number.isNaN(Date.parse(body.receivedAt))).toBe(false)

  // 一言の無い参加の報告。2行目がメッセージの包みの行なら、一言は空にする。
  await $.session.receive({ origin: { kind: 'peer-send-message' }, text: message('plan-dispatch 20261115_sample join WA03', 'WA03') })
  expect(writes.length).toBe(2)
  expect(writes[1]?.path).toMatch(/-WA03-join\.json$/u)
  expect(JSON.parse(writes[1]!.text)).toMatchObject({ kind: 'join', target: 'WA03', word: '', from: 'WA03' })
})

test('ほかのチーム、報告の形でない本文、ほかの送り元の配達は、記録しない', async ($, on) => {
  const { writes } = engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  for (const [origin, body] of [
    [PEER, 'plan-dispatch 20261101_other done T02\n一言'],
    [PEER, 'plan-dispatch ../20261115_sample done T02\n一言'],
    [PEER, 'plan-dispatch 20261115_sample stop T02\n一言'],
    [PEER, 'T02 は終わった'],
    [{ kind: 'bridge' }, 'plan-dispatch 20261115_sample done T02\n一言'],
  ] as const) {
    const text = message(body)
    expect(await $.session.receive({ origin, text })).toEqual({ text })
  }
  expect(writes).toEqual([])
})

for (const [name, team, sessionId] of [
  ['このタブがリーダーでない', TEAM, 'session-other'],
  ['チームが進行中でない', { ...TEAM, status: 'stopped' }, ME],
] as const) {
  test(`${name}ときは、報告を記録せず、プロンプトに記録の状況を足さない`, async ($, on) => {
    const { writes, contexts } = engine(on, one(JSON.stringify(team)), { sessionId })
    await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
    await $.session.receive({ origin: PEER, text: message('plan-dispatch 20261115_sample done T02\n一言') })
    await $.prompt.submit({ ...TYPED, text: '状況を確かめて' })
    expect(writes).toEqual([])
    expect(contexts).toEqual([[]])
  })
}

test('リーダーのタブのプロンプトには、一覧が無くても、決まりの念押しの2行を足す', async ($, on) => {
  const { contexts } = engine(on, one(JSON.stringify(TEAM)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.prompt.submit({ ...TYPED, text: '状況を確かめて' })
  // 通知（isMeta）で始まるターンにも足す。
  await $.prompt.submit({ wait: false, origin: { kind: 'unclassified' }, isMeta: true, text: '<task-notification>idle</task-notification>' })
  expect(contexts).toEqual([[[HEADER, ...RULES].join('\n')], [[HEADER, ...RULES].join('\n')]])
})

// 未記録の報告と判断待ちのあるチーム。
const ASKING = {
  ...TEAM,
  asks: [
    { id: 'Q01', task: 'T02', text: 'APIの名前をどうするか', askedAt: '2026-12-07T01:00:00Z', answer: '' },
    { id: 'Q02', task: '', text: '次のチームの方針', askedAt: '2026-12-07T02:00:00Z' },
    { id: 'Q03', task: 'T02', text: '答え済み', askedAt: '2026-12-07T03:00:00Z', answer: 'Aにする' },
    { id: 'Q04', task: 'T03', text: '保留にした', askedAt: '2026-12-07T04:00:00Z', heldAs: 'TD08' },
  ],
}
const ASKING_REPORTS = {
  '20261115_sample/reports/20261207T010000000Z-T02-done.json': JSON.stringify({ kind: 'done', word: 'テストを追加', from: 'WA01' }),
  // 中身が読めなくても、名前から分かる対象と種類で示す。
  '20261115_sample/reports/20261207T020000000Z-WA03-join.json': '{',
  '20261115_sample/reports/20261207T030000000Z-WA04-decline.json': '{}',
  // 名前の形に合わないファイルは数えない。
  '20261115_sample/reports/memo.txt': '',
}

test('リーダーのタブのプロンプトに、未記録の報告と記録のコマンド、答えを待っている事項を、新しい順に足す', async ($, on) => {
  const { contexts, readPaths } = engine(on, one(JSON.stringify(ASKING)), { reports: ASKING_REPORTS })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.prompt.submit({ ...TYPED, text: '状況を確かめて' })
  const lines = contexts[0]?.[0]?.split('\n') ?? []
  expect(lines[0]).toBe(HEADER)
  expect(lines[1]).toMatch(
    /^未記録の報告（plan\/\.dispatch\/20261115_sample\/reports\/。新しい順）。記録のコマンドは node <このSkillのディレクトリ>\/scripts\/team_update\.mjs ".*\/work\/repo" 20261115_sample <操作> の形で、操作を次に示す：$/u,
  )
  expect(lines.slice(2)).toEqual([
    '- WA04 decline：discard 20261207T030000000Z-WA04-decline.json',
    '- WA03 join：join WA03 <セッション名> <セッションのID>',
    '- T02（WA01） done「テストを追加」、送り主 WA01：done T02 "テストを追加"',
    '利用者の答えを待っている事項（新しい順）。利用者への返答の最後に並べて尋ねる：',
    '- Q02（2026-12-07T02:00:00Zに尋ねた）：次のチームの方針',
    '- Q01（T02（WA01）、2026-12-07T01:00:00Zに尋ねた）：APIの名前をどうするか',
    ...RULES,
  ])
  expect(readPaths.filter(p => p.includes('/tasks/')), 'タスクのファイルを読んでいる').toEqual([])
})

test('一覧は10件までにし、残りは件数だけを書く', async ($, on) => {
  const reports = Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => {
      const n = String(i + 10)
      return [`20261115_sample/reports/20261207T0${n}000000Z-T${n}-done.json`, '{}']
    }),
  )
  const { contexts } = engine(on, one(JSON.stringify(TEAM)), { reports })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.prompt.submit({ ...TYPED, text: 'x' })
  const lines = contexts[0]?.[0]?.split('\n') ?? []
  // 新しいもの（T21）から10件を並べる。
  expect(lines.filter(l => /^- T\d+（未割り当て） done：/u.test(l)).length).toBe(10)
  expect(lines[2]).toBe('- T21（未割り当て） done：done T21 "<一言>"')
  expect(lines[11]).toMatch(/^- T12（/u)
  expect(lines[12]).toBe('- ほか2件')
})

test('Copilotのワーカーがいるチームでは、送信箱に残っている報告も足し、ワーカーIDとの対応を書く', async ($, on) => {
  const team = {
    ...TEAM,
    workers: [...TEAM.workers, { id: 'WA03', session: 'copilot', status: 'working', task: 'T03' }],
    tasks: TEAM.tasks.map(t => (t.id === 'T03' ? { ...t, status: 'assigned', worker: 'WA03' } : t)),
  }
  const { contexts } = engine(on, one(JSON.stringify(team)), { outbox: ['20261129T153000123Z-done-T03.md', 'memo.md'] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  expect(contexts[0]?.[0]?.split('\n').slice(1, -2)).toEqual([
    'Copilotの送信箱（plan/.dispatch/copilot/outbox/。新しい順）に残っている報告。outbox/done/ に移してから読み、ほかの報告と同じく記録する：',
    '- T03（Copilot） done：20261129T153000123Z-done-T03.md',
    'Copilot：WA03',
  ])
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'delivery-T03' }))?.text).toBe('状況: 報告あり（未記録）')
  await ui.unmount()
})

test('Copilotのワーカーがいないチームでは、送信箱を読まない', async ($, on) => {
  const { contexts } = engine(on, one(JSON.stringify(TEAM)), { outbox: ['20261129T153000123Z-done-T03.md'] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.prompt.submit({ ...TYPED, text: 'x' })
  expect(contexts[0]).toEqual([[HEADER, ...RULES].join('\n')])
})

test('ワーカー名の書き方は、Skillの team_file.mjs と同じ例で同じ結果になる', async ($, on) => {
  // tests/plan-dispatch-team-file.test.mjs の TEAM と同じワーカーとタスク。
  const team = {
    ...TEAM,
    workers: [
      { id: 'WA01', session: 'WA01', status: 'working', task: 'T01' },
      { id: 'WA02', session: 'skills-35', status: 'gone', task: 'T02' },
      { id: 'WA03', session: 'copilot', status: 'idle', task: '' },
      { id: 'WA05', session: 'copilot', status: 'gone', task: 'T05' },
    ],
    tasks: [
      { id: 'T01', title: 'a', status: 'assigned', worker: 'WA01', dependsOn: [] },
      { id: 'T02', title: 'b', status: 'assigned', worker: 'WA02', dependsOn: [] },
      { id: 'T03', title: 'c', status: 'pending', worker: null, dependsOn: [] },
      { id: 'T04', title: 'd', status: 'blocked', worker: 'WA09', dependsOn: [] },
      { id: 'T05', title: 'e', status: 'assigned', worker: 'WA05', dependsOn: [] },
      { id: 'T06', title: 'f', status: 'done', worker: 'WA01', dependsOn: [] },
      { id: 'T07', title: 'g', status: 'blocked', worker: 'WA03', dependsOn: [], closed: true },
    ],
  }
  // 事項を1つずつのタスクに結び付け、事項の行のタスクの書き方を比べる。日時が同じなので、並びは事項の順のまま。
  const asks = team.tasks.map((t, i) => ({ id: `Q0${i + 1}`, task: t.id, text: 'x', askedAt: '' }))
  const { contexts } = engine(on, one(JSON.stringify({ ...team, asks })))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.prompt.submit({ ...TYPED, text: 'x' })
  const refs = (contexts[0]?.[0]?.split('\n') ?? []).flatMap(l => l.match(/^- Q\d+（(.+)）：x$/u)?.[1] ?? [])
  expect(refs).toEqual(['T01（WA01）', 'T02（WA02、いなくなった）', 'T03（未割り当て）', 'T04（WA09、記録に無いワーカー）', 'T05（Copilot、要再接続）', 'T06（WA01）', 'T07（Copilot）'])
  expect(contexts[0]?.[0]?.split('\n')).toContain('Copilot：WA03、WA05')
})

test('ペインに、Taskの節の前に答えを待っている事項の節を描き、未記録の報告のあるタスクに「報告あり（未記録）」を添える', async ($, on) => {
  const team = { ...ASKING, tasks: ASKING.tasks.map(t => (t.id === 'T02' ? { ...t, delivery: 'planned' } : t)) }
  engine(on, one(JSON.stringify(team)), { reports: ASKING_REPORTS })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'heading-Ask (2)' }))?.text).toBe('▍Ask (2)')
  const all = String((await ui.findAll({ type: 'Box' }))[0]?.text)
  expect(all.indexOf('▍Ask (2)')).toBeLessThan(all.indexOf('▍Task'))
  expect(all.indexOf('▍Ask (2)')).toBeGreaterThan(all.indexOf('▍Worker'))
  expect((await ui.find({ key: 'ask-Q01' }))?.text).toBe('❓ Q01: APIの名前をどうするかT02（WA01）、2026-12-07T01:00:00Zに尋ねた')
  expect((await ui.find({ key: 'ask-Q02' }))?.text).toBe('❓ Q02: 次のチームの方針2026-12-07T02:00:00Zに尋ねた')
  expect(await ui.find({ key: 'ask-Q03' }), '答え済みの事項を描いている').toBeFalsy()
  expect(await ui.find({ key: 'ask-Q04' }), '保留にした事項を描いている').toBeFalsy()
  // 実装状況のあるタスクは、状況の語の後ろに添える。
  expect((await ui.find({ key: 'delivery-T02' }))?.text).toBe('状況: 作業中（Q01の答え待ち） · 報告あり（未記録）')
  expect((await ui.find({ key: 'delivery-T03' }))?.text).toBe('状況: 未着手')
  await ui.unmount()

  const inline = await $.ui.mount({ ...PANE, surface: 'vscode', props: { ...PANE.props, placement: 'inline' } })
  expect((await inline.find({ type: 'Text', text: /Workers 2/ }))?.text).toBe('Active  Workers 2 (1 working), Tasks 0/3 done, 1 to close, 0 blocked, Ask 2')
  await inline.unmount()
})

test('答えを待っている事項が無ければ、事項の節を描かない', async ($, on) => {
  engine(on, one(JSON.stringify({ ...ASKING, asks: ASKING.asks.slice(2) })))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ text: /^▍Ask/u })).toBeFalsy()
  expect((await ui.find({ key: 'delivery-T02' })), '報告の無いタスクに状況の行を描いている').toBeFalsy()
  await ui.unmount()
})

test('保留から入ったToDoに「保留（T55）」の印を添え、元のチームが違えばチームIDも添える', async ($, on) => {
  const todo = {
    ...TODO,
    todos: [
      { ...TODO.todos[1], id: 'TD08', title: '保留したタスク', from: 'T55', fromTeam: '20261115_sample' },
      { ...TODO.todos[1], id: 'TD09', title: '保留した事項', from: 'Q03', fromTeam: '20261101_old' },
      TODO.todos[1],
    ],
  }
  engine(on, one(JSON.stringify(TEAM)), { todo: [JSON.stringify(todo)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'todo-TD08' }))?.text).toBe('☐ TD08: 保留したタスク — 保留（T55）')
  expect((await ui.find({ key: 'todo-TD09' }))?.text).toBe('☐ TD09: 保留した事項 — 保留（Q03、チーム20261101_old）')
  expect((await ui.find({ key: 'todo-TD02' }))?.text).toBe('☐ TD02: 古い手順の削除')
  await ui.unmount()
})
// 状況の語の一覧（modのREADMEの「状況:」の表）のタスク。delivery と goal を省くと planned にする。
const situationTask = (id: string, values: Record<string, unknown> = {}) => ({
  id,
  title: `タスク${id}`,
  status: 'done',
  worker: null,
  dependsOn: [],
  delivery: 'planned',
  goal: 'planned',
  prs: [],
  closed: false,
  ...values,
})

async function situations($: Engine, on: On, tasks: Record<string, unknown>[], asks: Record<string, unknown>[] = []) {
  engine(on, one(JSON.stringify({ ...TEAM, workers: [], tasks, asks })))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const out: Record<string, string | undefined> = {}
  for (const t of tasks) out[t.id as string] = (await ui.find({ key: `delivery-${t.id}` }))?.text
  await ui.unmount()
  return out
}

test('状況の行の括弧の語は、状況の語の一覧の表の行ごとの条件で決まる', async ($, on) => {
  const out = await situations($, on, [
    situationTask('T01', { status: 'blocked' }),
    situationTask('T02', { chain: 'T02' }),
    situationTask('T03', { chain: 'T02', dependsOn: ['T02'] }),
    situationTask('T04', { status: 'pending', dependsOn: ['T05', 'T01'] }),
    situationTask('T05', { status: 'assigned' }),
    situationTask('T06', { delivery: 'implemented', goal: 'implemented' }),
    situationTask('T07', { delivery: 'implemented', goal: 'merged' }),
    situationTask('T08', { delivery: 'committed', goal: 'merged', prs: [70] }),
    situationTask('T09', { delivery: 'committed', goal: 'merged' }),
    situationTask('T10', { delivery: 'merged', goal: 'merged', status: 'done', closed: false, prs: [71], dependsOn: [] }),
    situationTask('T11', { status: 'pending', dependsOn: ['T02'] }),
    situationTask('T12', { delivery: 'implemented', goal: 'merged', prs: [43] }),
  ], [{ id: 'Q01', task: 'T01', text: '尋ねる', answer: '' }])
  expect(out).toEqual({
    // 答え待ち
    T01: '状況: 進められない（Q01の答え待ち）',
    // 引き継ぎ：同じ chain の直後のタスク。引き継ぎ先の T03 は、続くタスクが無いので結果の確認待ち
    T02: '状況: Plan済み（T03へ引き継ぎ）',
    T03: '状況: Plan済み（結果の確認待ち）',
    // 先のタスクの完了待ち：終わっていない先のタスクだけを並べる
    T04: '状況: 未着手（T05、T01の完了待ち）',
    T05: '状況: 作業中',
    T06: '状況: 実装済み（結果の確認待ち）',
    T07: '状況: 実装済み（コミットの指示待ち）',
    T08: '状況: PR #70（マージ待ち）',
    // PRの無いコミット済みには、括弧を付けない
    T09: '状況: コミット済み',
    T10: undefined,
    // 先のタスクが作業を終えていれば、括弧を付けない
    T11: '状況: 未着手',
    // PRのある実装済み（閉じたPRのほかにPRが残っているときなど）は、コミットを待っているとは限らないので、括弧を付けない
    T12: '状況: 実装済み #43',
  })
})

test('2つ以上の状況に当たるときは、優先の順の語にし、3つ以上のIDは「ほか」にまとめる', async ($, on) => {
  const out = await situations($, on, [
    // 答え待ちは、引き継ぎより先
    situationTask('T01', { chain: 'T01' }),
    situationTask('T02', { chain: 'T01', dependsOn: ['T01'], status: 'assigned' }),
    // 引き継ぎは、結果の確認待ちより先（T02が作業中でも、引き継ぎ先として示す）
    situationTask('T03', { chain: 'T03' }),
    situationTask('T04', { chain: 'T03', status: 'pending', dependsOn: ['T05', 'T06', 'T07'] }),
    situationTask('T05', { status: 'pending' }),
    situationTask('T06', { status: 'pending' }),
    situationTask('T07', { status: 'pending' }),
    // 答え待ちは、完了待ちより先
    situationTask('T08', { status: 'pending', dependsOn: ['T05'] }),
  ], [
    { id: 'Q01', task: 'T01', text: 'a', answer: '' },
    { id: 'Q02', task: 'T08', text: 'b', answer: '' },
    { id: 'Q03', task: 'T08', text: 'c', answer: '' },
    { id: 'Q04', task: 'T08', text: 'd', answer: '' },
    // 答えた事項と保留にした事項は数えない
    { id: 'Q05', task: 'T03', text: 'e', answer: '済み' },
    { id: 'Q06', task: 'T03', text: 'f', answer: '', heldAs: 'TD01' },
  ])
  expect(out.T01).toBe('状況: Plan済み（Q01の答え待ち）')
  expect(out.T03).toBe('状況: Plan済み（T04へ引き継ぎ）')
  expect(out.T04).toBe('状況: 未着手（T05、T06ほか1件の完了待ち）')
  expect(out.T08).toBe('状況: 未着手（Q02、Q03ほか1件の答え待ち）')
})

test('記録していない報告は、括弧の語の後ろに添える', async ($, on) => {
  engine(on, one(JSON.stringify({ ...TEAM, workers: [], tasks: [situationTask('T01', { chain: 'T01' }), situationTask('T02', { chain: 'T01', status: 'assigned' })] })), {
    reports: { '20261115_sample/reports/WA01-T01-done.json': '{}' },
  })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'delivery-T01' }))?.text).toBe('状況: Plan済み（T02へ引き継ぎ） · 報告あり（未記録）')
  await ui.unmount()
})

test('チーム202611290003のT111〜T121の記録を直したあとの値で、Planの表のとおりの状況の行になる', async ($, on) => {
  const out = await situations($, on, [
    situationTask('T111', { chain: 'T111' }),
    situationTask('T112'),
    situationTask('T113', { chain: 'T113' }),
    situationTask('T114', { chain: 'T113', dependsOn: ['T113'] }),
    situationTask('T115', { chain: 'T111', dependsOn: ['T111'] }),
    situationTask('T116', { chain: 'T116' }),
    situationTask('T117', { delivery: 'implemented', goal: 'merged', dependsOn: ['T114'] }),
    situationTask('T118', { chain: 'T118' }),
    situationTask('T119', { chain: 'T111', dependsOn: ['T115'] }),
    situationTask('T120', { chain: 'T116', dependsOn: ['T116'] }),
    situationTask('T121', { chain: 'T118', dependsOn: ['T118'], status: 'assigned' }),
  ])
  expect(out).toEqual({
    T111: '状況: Plan済み（T115へ引き継ぎ）',
    T112: '状況: Plan済み（結果の確認待ち）',
    T113: '状況: Plan済み（T114へ引き継ぎ）',
    T114: '状況: Plan済み（結果の確認待ち）',
    T115: '状況: Plan済み（T119へ引き継ぎ）',
    T116: '状況: Plan済み（T120へ引き継ぎ）',
    T117: '状況: 実装済み（コミットの指示待ち）',
    T118: '状況: Plan済み（T121へ引き継ぎ）',
    T119: '状況: Plan済み（結果の確認待ち）',
    T120: '状況: Plan済み（結果の確認待ち）',
    T121: '状況: 作業中',
  })
})

// ---- ワーカーのつながり（ListAgents の一覧との照らし合わせ）----
// WA01（tab-d3、T02を作業中）とWA02（tab-00、待機中）が ref とセッションのIDを持つチーム。このタブはリーダー（ME）。
const WA02_ID = '33333333-3333-4333-8333-333333333333'
const LINKED = {
  ...TEAM,
  workers: [
    { ...TEAM.workers[0], ref: 'aaa111', sessionId: WA01_ID },
    { ...TEAM.workers[1], ref: 'bbb222', sessionId: WA02_ID },
  ],
}
// ListAgents の結果。行は、Claude Code 2.1.355で確かめた形（name、ref、type、status。id は無い）にする。
const agentsOf = (...rows: { name: string; ref: string }[]) => ({
  listing: '',
  sections: [{ kind: 'sessions', source: 'peers', total: rows.length, rows: rows.map(r => ({ ...r, type: 'interactive', status: 'idle' })) }],
  notes: [],
})
const WA01_ROW = { name: 'tab-d3', ref: 'aaa111' }
const WA02_ROW = { name: 'tab-00', ref: 'bbb222' }
// 一覧を読む間隔（team.json の読み直しの10回分）。
const CHECK_MS = 30000
// Workerの表の本文から、タブを開くリンクを外したもの。名前の前の絵文字だけを比べる。
const plainTable = async (ui: Parameters<typeof workersTable>[0]) =>
  (await workersTable(ui)).replace(/\[((?:\\.|[^\]])*)\]\([^)]*\)/gu, '$1')
// Taskの節の行の文字から、題名のリンクの記法を外したもの。
const plainLine = async (ui: { find: (q: { key: string }) => Promise<{ text: string } | undefined> }, key: string) =>
  ((await ui.find({ key }))?.text ?? '').replace(/\*\*\[((?:\\.|[^\]])*)\]\([^)]*\)\*\*/gu, '$1 ')
const INLINE = { ...PANE.props, placement: 'inline', bodyColumns: 60, scroll: { offset: 0, bodyRows: 12 } } as const

test('一覧に2回続けて無かったワーカーを赤にし、一覧に戻ると元の色に戻す（vscodeとterminal）', async ($, on) => {
  // 1回目（ペインを開いたとき）と2回目は、WA01が一覧に無い。3回目で戻る。
  const { clock, agentCalls } = engine(on, one(JSON.stringify(LINKED)), {
    agents: [agentsOf(WA02_ROW), agentsOf(WA02_ROW), agentsOf(WA01_ROW, WA02_ROW)],
  })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  await clock.settle()
  expect(agentCalls.count, 'ペインを開いたときに一覧を読んでいない').toBe(1)
  let ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await plainTable(ui), '1回だけで赤にしている').toBe('| 🟢 tab\\-d3 | 🟠 tab\\-00 |\n| :---: | :---: |\n| T02 | \\- |')
  await ui.unmount()

  await clock.advance(CHECK_MS)
  expect(agentCalls.count).toBe(2)
  for (const surface of ['vscode', 'terminal'] as const) {
    const pane = await $.ui.mount({ ...PANE, surface })
    // 見出しの行だけを赤にし、2行目の担当中のタスクは変えない。
    expect(await plainTable(pane), `${surface}の画面`).toBe('| 🔴 tab\\-d3 | 🟠 tab\\-00 |\n| :---: | :---: |\n| T02 | \\- |')
    // Taskの節の行の先頭はタスクの状態のまま、右端の担当のワーカーの前に赤を付ける。
    expect(await plainLine(pane, 'T02'), `${surface}の画面のT02の行`).toMatch(/^🟢 T02: テストを書く\s*🔴 tab-d3$/)
    expect(await plainLine(pane, 'T01')).toMatch(/^🟠 T01: 雛形を書く\s*tab-00$/)
    expect(await pane.find({ text: /未接続/ }), `${surface}の画面に「未接続」の語を書いている`).toBeFalsy()
    await pane.unmount()
    const inline = await $.ui.mount({ ...PANE, surface, props: INLINE })
    expect((await inline.find({ type: 'Text', text: /Workers 2/ }))?.text).toBe('Active  Workers 2 (1 working, 🔴 1), Tasks 1/3 done, 0 blocked')
    expect(await inline.find({ text: /未接続/ })).toBeFalsy()
    await inline.unmount()
  }

  await clock.advance(CHECK_MS)
  expect(agentCalls.count).toBe(3)
  ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await plainTable(ui), '一覧に戻っても赤のまま').toBe('| 🟢 tab\\-d3 | 🟠 tab\\-00 |\n| :---: | :---: |\n| T02 | \\- |')
  expect(await plainLine(ui, 'T02')).toMatch(/^🟢 T02: テストを書く\s*tab-d3$/)
  await ui.unmount()
})

for (const [label, rows, red] of [
  ['ref が同じ行', [{ name: 'renamed', ref: 'aaa111' }], false],
  ['名前が同じ行が1つだけ', [{ name: 'tab-d3', ref: 'zzz999' }], false],
  ['名前が同じ行が2つ', [{ name: 'tab-d3', ref: 'zzz998' }, { name: 'tab-d3', ref: 'zzz999' }], true],
] as const) {
  test(`一覧に${label}があれば、${red ? '名前では照らし合わせず赤にする' : 'つながっているものとする'}`, async ($, on) => {
    const { clock } = engine(on, one(JSON.stringify(LINKED)), { agents: [agentsOf(...rows, WA02_ROW)] })
    await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    await clock.settle()
    await clock.advance(CHECK_MS)
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect(await plainTable(ui)).toMatch(red ? /^\| 🔴 tab\\-d3 \| 🟠 tab\\-00 \|$/mu : /^\| 🟢 tab\\-d3 \| 🟠 tab\\-00 \|$/mu)
    await ui.unmount()
  })
}

test('このタブ自身、Copilot、参加前（invited）のワーカーは、一覧に無くても赤にしない', async ($, on) => {
  const team = {
    ...TEAM,
    workers: [
      // このタブ自身（WA01）。一覧は、呼んだセッションを出さない。
      { ...LINKED.workers[0] },
      { id: 'WA02', session: 'copilot', ref: '', sessionId: '', status: 'idle', task: null },
      { id: 'WA03', session: 'tab-new', ref: 'ccc333', sessionId: '', status: 'invited', task: null },
    ],
  }
  const { clock, agentCalls } = engine(on, one(JSON.stringify(team)), { sessionId: WA01_ID, agents: [agentsOf()] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  await clock.settle()
  await clock.advance(CHECK_MS * 2)
  expect(agentCalls.count).toBe(3)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await plainTable(ui)).not.toContain('🔴')
  await ui.unmount()
})

test('gone のワーカーは一覧にいても赤のままにし、Taskの節の担当と狭いときの要約でも、一覧に無いワーカーと合わせて示す', async ($, on) => {
  // WA01 は一覧に無い。WA02（tab-00、T01の担当）は gone と記録されているが、一覧にいる。WA03 は切れたCopilotのワーカー。
  const team = {
    ...LINKED,
    workers: [
      LINKED.workers[0],
      { ...LINKED.workers[1], status: 'gone' },
      { id: 'WA03', session: 'copilot', ref: '', sessionId: '', status: 'gone', task: 'T03' },
    ],
    tasks: LINKED.tasks.map(t => (t.id === 'T03' ? { ...t, status: 'assigned', worker: 'WA03' } : t)),
  }
  const { clock } = engine(on, one(JSON.stringify(team)), { agents: [agentsOf(WA02_ROW)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  await clock.settle()
  await clock.advance(CHECK_MS)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const table = await plainTable(ui)
  expect(table).toMatch(/^\| 🔴 tab\\-d3 \| 🔴 tab\\-00 \| 🔴 Copilot \|$/mu)
  expect(taskRow(table)).toBe('| T02 | \\- | 要再接続（T03） |')
  expect(await plainLine(ui, 'T01')).toMatch(/^🟠 T01: 雛形を書く\s*🔴 tab-00$/)
  expect(await plainLine(ui, 'T02')).toMatch(/^🟢 T02: テストを書く\s*🔴 tab-d3$/)
  expect(await plainLine(ui, 'T03')).toMatch(/^🟢 T03: READMEを書く\s*🔴 Copilot$/)
  await ui.unmount()
  const inline = await $.ui.mount({ ...PANE, surface: 'vscode', props: INLINE })
  expect((await inline.find({ type: 'Text', text: /Workers 3/ }))?.text).toBe('Active  Workers 3 (1 working, 🔴 3), Tasks 1/3 done, 0 blocked')
  await inline.unmount()
})

for (const [label, agents] of [
  ['ListAgents が無い', undefined],
  ['呼び出しが失敗した', ['throw'] as const],
  ['結果に構造化した行が無い', [{ listing: 'This session is x' }]],
] as const) {
  test(`${label}ときは、今と同じ表示にする`, async ($, on) => {
    const { clock } = engine(on, one(JSON.stringify(LINKED)), { agents: agents === undefined ? undefined : [...agents] })
    await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
    await submit($, 'plan-dispatch', 'x')
    await clock.settle()
    await clock.advance(CHECK_MS * 2)
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    expect(await plainTable(ui)).toBe('| 🟢 tab\\-d3 | 🟠 tab\\-00 |\n| :---: | :---: |\n| T02 | \\- |')
    await ui.unmount()
  })
}

test('赤にしたあとで一覧の読み取りが失敗したら、前の結果を消して今と同じ表示にする', async ($, on) => {
  const { clock } = engine(on, one(JSON.stringify(LINKED)), { agents: [agentsOf(WA02_ROW), agentsOf(WA02_ROW), 'throw'] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  await clock.settle()
  await clock.advance(CHECK_MS)
  let ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await plainTable(ui)).toMatch(/^\| 🔴 tab\\-d3 /u)
  await ui.unmount()
  await clock.advance(CHECK_MS)
  ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await plainTable(ui)).toMatch(/^\| 🟢 tab\\-d3 /u)
  await ui.unmount()
})

test('一覧は30秒ごとに読み、team.json の読み直しのたびには読まない', async ($, on) => {
  const { clock, agentCalls } = engine(on, one(JSON.stringify(LINKED)), { agents: [agentsOf(WA01_ROW, WA02_ROW)] })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  await clock.settle()
  await clock.advance(CHECK_MS - 3000)
  expect(agentCalls.count).toBe(1)
  await clock.advance(3000)
  expect(agentCalls.count).toBe(2)
  // 結果があるときは、ペインを開き直しても、すぐには読まない（続けて読むと、1分より早く赤になるため）。
  await submit($, 'plan-dispatch', 'x')
  await clock.settle()
  expect(agentCalls.count).toBe(2)
})

// ---- ワーカーの並び順 ----
// Workerの表の見出しの行の名前（状態の絵文字を除く）と、2行目の担当中のタスク。
const headNames = (table: string) => (table.split('\n')[0] ?? '').split('|').slice(1, -1).map(c => c.trim().replace(/^\S+ /u, ''))
const taskCells = (table: string) => taskRow(table).split('|').slice(1, -1).map(c => c.trim())
const ID_01 = '44444444-4444-4444-8444-444444444401'
const ID_02 = '44444444-4444-4444-8444-444444444402'
const ID_04 = '44444444-4444-4444-8444-444444444404'

test('Workerの表は、参加した順によらず、Claude CodeのワーカーをIDの順に並べ、Copilotを右端に置く', async ($, on) => {
  // 今のチームの形。参加した順は WA04、WA03（Copilot）、WA01、WA02。担当中のタスクは、ワーカーごとに違うものにする。
  const worker = (id: string, session: string, sessionId: string, task: string) => ({ id, session, ref: '', sessionId, status: 'working', task })
  const team = {
    ...TEAM,
    leaderSessionId: LEADER_ID,
    workers: [
      worker('WA04', 'tab-04', ID_04, 'T04'),
      worker('WA03', 'copilot', '', 'T03'),
      worker('WA01', 'tab-01', ID_01, 'T01'),
      worker('WA02', 'tab-02', ID_02, 'T02'),
    ],
  }
  const { runs, writes } = engine(on, one(JSON.stringify(team)), { sessionId: LEADER_ID })
  await $.session.start({ cwd: REPO, surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  for (const surface of ['vscode', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const table = await plainTable(ui)
    expect(headNames(table), `${surface}の画面`).toEqual(['tab\\-01', 'tab\\-02', 'tab\\-04', 'Copilot'])
    // 2行目のセルも、見出しと同じワーカーのものが並ぶ。
    expect(taskCells(table), `${surface}の画面`).toEqual(['T01', 'T02', 'T04', 'T03'])
    await ui.unmount()
  }
  // タブを開くリンクも、見出しの名前と同じワーカーを指す。
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const raw = await workersTable(ui)
  for (const [name, id] of [['01', ID_01], ['02', ID_02], ['04', ID_04]] as const) expect(raw).toContain(`[tab\\-${name}](${hrefOf(id)})`)
  await ui.press({ key: 'workers', link: { href: hrefOf(ID_04) } })
  expect(runs).toEqual([['code', '--open-url', `vscode://anthropic.claude-code/open?session=${ID_04}`]])
  await ui.unmount()
  // 並べるのは描くときだけで、team.json は書き換えない。
  expect(writes.filter(w => w.path.endsWith('team.json'))).toEqual([])
})

test('ワーカーの番号は数として比べ、IDを読み取れないワーカーも落とさず、Copilotが複数なら右側でIDの順にする', async ($, on) => {
  const worker = (id: string, session: string, task: string) => ({ id, session, ref: '', sessionId: '', status: 'working', task })
  const team = {
    ...TEAM,
    workers: [
      worker('WA100', 'w100', 'T100'),
      worker('WA12', 'copilot', 'T12'),
      worker('manual', 'w-manual', 'TM'),
      worker('WA10', 'w10', 'T10'),
      worker('WA05', 'copilot', 'T05'),
      worker('WA9', 'w9', 'T9'),
    ],
  }
  engine(on, one(JSON.stringify(team)))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'plan-dispatch', 'x')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const table = await plainTable(ui)
  expect(headNames(table)).toEqual(['w9', 'w10', 'w100', 'w\\-manual', 'Copilot', 'Copilot'])
  expect(taskCells(table)).toEqual(['T9', 'T10', 'T100', 'TM', 'T05', 'T12'])
  await ui.unmount()
})

// ---- リーダーのタブで呼ばれたスキルの委任 ----

const REVIEW_BODY = 'Base directory for this skill: /skills/plan-review\n\n# Planのレビュー\n\n$ARGUMENTS をレビューする。'
const SKILLS = { 'ngram:plan-review': REVIEW_BODY, 'ngram:git-commit': 'コミットする', 'code-review': 'レビューする' }

test('リーダーのタブで打った委任するスキルは、本文を delegate のコマンドの文に差し替える', async ($, on) => {
  const { skillTexts } = engine(on, one(JSON.stringify(TEAM)), { skills: SKILLS, self: $ })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'ngram:plan-review', 'plan/20261205_x.md codex')
  expect(skillTexts.length).toBe(1)
  const text = skillTexts[0]!
  expect(text).not.toContain('$ARGUMENTS をレビューする')
  expect(text).toContain(`node <このSkillのディレクトリ>/scripts/team_update.mjs "${REPO}" 20261115_sample delegate --skill /ngram:plan-review --args 'plan/20261205_x.md codex'`)
  expect(text).toContain('/skills/ngram:plan-review/SKILL.md を読み')
  expect(text).toContain('利用者が打った引数（plan/20261205_x.md codex）')
})

test('引数の無いスキルは --args を付けず、単一引用符のある引数は二重引用符で囲む', async ($, on) => {
  const { skillTexts } = engine(on, one(JSON.stringify(TEAM)), { skills: SKILLS, self: $ })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await submit($, 'code-review', '')
  await submit($, 'code-review', "it's")
  expect(skillTexts[0]).toMatch(/delegate --skill \/code-review\n/u)
  expect(skillTexts[1]).toContain('delegate --skill /code-review --args "it\'s"')
})

const KEEP_CASES: [string, string, string | undefined, string][] = [
  ['委任しないスキル', JSON.stringify(TEAM), undefined, 'ngram:git-commit'],
  ['ワーカーのタブ', JSON.stringify(TEAM), 'session-other', 'ngram:plan-review'],
  ['終えたチームのリーダーのタブ', JSON.stringify({ ...TEAM, status: 'done' }), undefined, 'ngram:plan-review'],
  ['壊れた team.json', '{', undefined, 'ngram:plan-review'],
]
for (const [label, record, sessionId, name] of KEEP_CASES) {
  test(`${label}では、打ったスキルの本文のまま`, async ($, on) => {
    const { skillTexts } = engine(on, one(record), { skills: SKILLS, self: $, sessionId })
    await submit($, name, 'plan/20261205_x.md')
    expect(skillTexts).toEqual([SKILLS[name as keyof typeof SKILLS]])
  })
}

test('プロンプトを経ない skill.prompt（リーダーがSkillツールで呼んだもの）は、リーダーのタブでも本文のまま', async ($, on) => {
  engine(on, one(JSON.stringify(TEAM)), { skills: SKILLS, self: $ })
  await submit($, 'ngram:plan-review', 'plan/20261205_x.md')
  const direct = await $.skill.prompt({ skill: 'ngram:plan-review', text: REVIEW_BODY, frontmatter: {}, source: 'plugin' })
  expect(direct.text).toBe(REVIEW_BODY)
})

test('keepSkills に足したスキルは委任しない', { options: { keepSkills: 'ngram:plan-review, simplify' } }, async ($, on) => {
  const { skillTexts } = engine(on, one(JSON.stringify(TEAM)), { skills: SKILLS, self: $ })
  await submit($, 'ngram:plan-review', 'plan/20261205_x.md')
  await submit($, 'code-review', '')
  expect(skillTexts[0]).toBe(REVIEW_BODY)
  expect(skillTexts[1]).toContain('delegate --skill /code-review')
})

test('delegateSkills が無効なら、リーダーのタブでも本文のまま', { options: { delegateSkills: false } }, async ($, on) => {
  const { skillTexts } = engine(on, one(JSON.stringify(TEAM)), { skills: SKILLS, self: $ })
  await submit($, 'ngram:plan-review', 'plan/20261205_x.md')
  expect(skillTexts).toEqual([REVIEW_BODY])
})

// ワーカーのタブ（WA01、セッションのID session-wa01）に、スキルの呼び出しのタスク T02 を割り当てたチーム。
const WA01_SESSION = 'session-wa01'
const SKILL_TASK = [
  '# T02：plan-review：20261205_x',
  '',
  '## 目的',
  '',
  '## スキルの呼び出し',
  '',
  '```text',
  '/ngram:plan-review plan/20261205_x.md',
  '```',
  '',
  '## 編集してよいファイル',
  '',
  '- `plan/20261205_x.md`',
  '',
].join('\n')
const WORKER_TEAM = {
  ...TEAM,
  leaderSessionId: 'session-leader',
  workers: [
    { id: 'WA01', session: 'tab-d3', sessionId: WA01_SESSION, status: 'working', task: 'T02' },
    { id: 'WA02', session: 'tab-00', sessionId: 'session-wa02', status: 'idle', task: null },
  ],
}
const ASSIGN_T02 = message('plan-dispatch 20261115_sample assign T02\n/work/repo/plan/.dispatch/20261115_sample/tasks/T02.md', 'skills-e1')
const TURN = { answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as const

test('ワーカーのタブで、自分のスキルの呼び出しのタスクを受けると、ターンのあとに1回だけ起動し、本文の末尾に手順を足す', async ($, on) => {
  const { commands, clock } = engine(on, one(JSON.stringify(WORKER_TEAM)), { sessionId: WA01_SESSION, files: { '20261115_sample/tasks/T02.md': SKILL_TASK } })
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  const received = await $.session.receive({ origin: PEER, text: ASSIGN_T02 })
  expect(received.text).toContain('modが /ngram:plan-review plan/20261205_x.md を起動する')
  expect(commands).toEqual([])
  await $.turn.complete({ ...TURN, agentId: 'sub-1' })
  await clock.settle()
  expect(commands).toEqual([])
  await $.turn.complete(TURN)
  await clock.settle()
  expect(commands).toEqual(['ngram:plan-review plan/20261205_x.md'])
  const skill = await $.skill.prompt({ skill: 'ngram:plan-review', text: REVIEW_BODY, frontmatter: {}, source: 'plugin' })
  expect(skill.text.startsWith(REVIEW_BODY)).toBe(true)
  expect(skill.text).toContain('タスクT02として、modが起動した')
  expect(skill.text).toContain('/work/repo/plan/.dispatch/20261115_sample/worker.md の「割り当てられたタスクを実行する」の3〜5')
  // 2回目のターンでは起動せず、2回目の skill.prompt には足さない。
  await $.turn.complete(TURN)
  await clock.settle()
  expect(commands.length).toBe(1)
  expect((await $.skill.prompt({ skill: 'ngram:plan-review', text: REVIEW_BODY, frontmatter: {}, source: 'plugin' })).text).toBe(REVIEW_BODY)
})

const NO_LAUNCH: [string, string, string, string][] = [
  ['ほかのワーカーのタスク', JSON.stringify(WORKER_TEAM), 'session-wa02', SKILL_TASK],
  ['スキルの呼び出しの節の無いタスク', JSON.stringify(WORKER_TEAM), WA01_SESSION, SKILL_TASK.replace('## スキルの呼び出し', '## 補足')],
  ['assigned でないタスク', JSON.stringify({ ...WORKER_TEAM, tasks: WORKER_TEAM.tasks.map(t => (t.id === 'T02' ? { ...t, status: 'done' } : t)) }), WA01_SESSION, SKILL_TASK],
  ['委任しないスキルのタスク', JSON.stringify(WORKER_TEAM), WA01_SESSION, SKILL_TASK.replace('/ngram:plan-review', '/ngram:git-commit')],
  ['壊れた team.json', '{', WA01_SESSION, SKILL_TASK],
]
for (const [label, record, sessionId, task] of NO_LAUNCH) {
  test(`ワーカーのタブで、${label}の割り当てを受けても、本文を変えず、起動しない`, async ($, on) => {
    const { commands, clock } = engine(on, one(record), { sessionId, files: { '20261115_sample/tasks/T02.md': task } })
    expect((await $.session.receive({ origin: PEER, text: ASSIGN_T02 })).text).toBe(ASSIGN_T02)
    await $.turn.complete(TURN)
    await clock.settle()
    expect(commands).toEqual([])
  })
}

test('delegateSkills が無効なら、ワーカーのタブでも起動しない', { options: { delegateSkills: false } }, async ($, on) => {
  const { commands, clock } = engine(on, one(JSON.stringify(WORKER_TEAM)), { sessionId: WA01_SESSION, files: { '20261115_sample/tasks/T02.md': SKILL_TASK } })
  expect((await $.session.receive({ origin: PEER, text: ASSIGN_T02 })).text).toBe(ASSIGN_T02)
  await $.turn.complete(TURN)
  await clock.settle()
  expect(commands).toEqual([])
})

test('ワーカーのタブで、スキルのコマンドを起動できなければ、トーストで入力を促し、本文の末尾に手順を足さない', async ($, on) => {
  const { commands, clock, toasts } = engine(on, one(JSON.stringify(WORKER_TEAM)), {
    sessionId: WA01_SESSION,
    files: { '20261115_sample/tasks/T02.md': SKILL_TASK },
    commandFails: true,
  })
  await $.session.receive({ origin: PEER, text: ASSIGN_T02 })
  await $.turn.complete(TURN)
  await clock.settle()
  expect(commands).toEqual([])
  expect(toasts).toEqual(['plan-dispatch：T02のスキルを起動できなかった。このタブで /ngram:plan-review plan/20261205_x.md と入力する'])
  expect((await $.skill.prompt({ skill: 'ngram:plan-review', text: REVIEW_BODY, frontmatter: {}, source: 'plugin' })).text).toBe(REVIEW_BODY)
})
