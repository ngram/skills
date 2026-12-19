# ngram/skills

日本語の技術文書とGitの作業手順のための、エージェント用のSkill集。
各ディレクトリが[Agent Skills](https://agentskills.io/specification)形式の独立したSkillで、Skillごとに個別にインストールできる。

## インストール

### Claude Codeのプラグインで入れる

Claude Code（CLI、Claude Desktop、VS Code拡張）では、Skillを1つずつ入れるか、すべてのSkillをまとめたプラグイン`ngram`で入れる。呼び出す名前が違うので、次の表で選ぶ。

| 入れ方 | 呼び出す名前 | 向いている場面 |
| --- | --- | --- |
| Skillごとのプラグイン | `/<name>:<name>`（`/plan-dispatch:plan-dispatch`など） | 使うSkillだけを入れるとき |
| すべてのSkillをまとめたプラグイン（`ngram`） | `/ngram:<name>`（`/ngram:plan-dispatch`など） | すべてのSkillを短い名前で呼び出すとき |
| gh skill、APM、skills CLIでの`~/.claude/skills/`への導入（「ほかの入れ方」） | `/<name>` | プラグインの名前を付けずに呼び出すとき |

Claude CodeのCLIとClaude Desktopでは、プロンプトに`/plugin`のコマンドを入力する。VS Code拡張のプロンプトでは`/plugin`を使えないので、ターミナルで`claude plugin`のコマンドを実行する。ターミナルで入れたプラグインは、VS Code拡張でも読み込まれる。

**Skillを1つずつ入れる**：`<name>`をSkill名に置き換える。Skillごとのコマンドは、各ディレクトリのREADMEにある。
```text
/plugin marketplace add ngram/skills
/plugin install <name>@ngram-skills
```

```bash
claude plugin marketplace add ngram/skills
claude plugin install <name>@ngram-skills
```

**すべてのSkillをまとめて入れる**：Skillを足すと、このプラグインにも入る。modは含まない。
```text
/plugin marketplace add ngram/skills
/plugin install ngram@ngram-skills
```

```bash
claude plugin marketplace add ngram/skills
claude plugin install ngram@ngram-skills
```

- Skillごとのプラグインと`ngram`は、どちらか一方だけを入れる。両方を入れると、同じSkillが2つの名前（`/plan-dispatch:plan-dispatch`と`/ngram:plan-dispatch`）で出るか、どちらか1つの名前にまとめられる（このリポジトリのパスから入れたときは、`/ngram:plan-dispatch`だけが出た）
- Skillごとのプラグインから移るときは、`claude plugin uninstall <name>@ngram-skills`で外してから入れる

### ほかの入れ方

| 経路 | コマンド（`<name>`はSkill名） |
| --- | --- |
| claude.ai（Cowork・クラウドセッション） | [リリース](https://github.com/ngram/skills/releases/latest)に添付した`<name>.skill`の、セッションのファイルのカードの「Save skill」か、claude.aiのCustomize > Skillsのアップロードでの導入 |
| GitHub CLI（gh 2.90以降） | `gh skill install ngram/skills <name> --agent claude-code --scope user` |
| [APM](https://github.com/microsoft/apm) | `apm install -g ngram/skills/<name>` |
| [skills CLI](https://github.com/vercel-labs/skills) | `npx skills add ngram/skills --skill <name>` |
| フォルダのコピー | `npx degit ngram/skills/<name> ~/.claude/skills/<name>` |

claude.aiに入れたSkillは、Coworkとクラウドセッション、claude.aiにログインした手元のClaude Codeにも同期される。クラウドセッションは手元の`~/.claude/skills/`とプラグインを読まないので、クラウドセッションで使うときはclaude.aiに入れる。

### バージョンを指定したインストール

バージョンは、リポジトリ全体で1つのタグ（`v0.1.0`など）で表す。タグを指定して入れる方法は次のとおり。

- gh skill：`gh skill install ngram/skills <name>@v0.1.0`。`@v0.1.0`の代わりに`--pin v0.1.0`を付けた導入では、`gh skill update`の対象外（`@v0.1.0`と`--pin`の併用は不可）
- APM：`apm install -g ngram/skills/<name>#v0.1.0`
- Claude Code：`/plugin marketplace add ngram/skills@v0.1.0`
- claude.ai：そのタグのリリースに添付した`<name>.skill`のアップロード

## Skill一覧

<!-- skills:list:begin（scripts/sync-skills.mjs が生成する。このブロックは手で編集しない） -->
| Skill | 説明 | 必要なもの | ライセンス |
| --- | --- | --- | --- |
| [git-commit](git-commit/) | Gitのステージング、日本語のコミットメッセージ案とプルリクエストのタイトル・本文の作成、コミットの手順と書式 | gitとNode.js 18以降が必要。スペルの確認にはspell-checkのSkillが必要で、無ければその確認だけを省略 | [MIT](LICENSE) |
| [japanese-tech-writing](japanese-tech-writing/) | 日本語の技術文書・書籍原稿の文章規範 | 空白の検査と修正（scripts/fix_spacing.mjs）にはNode.js 18以降が必要 | Unlicense AND MIT。取り込み元の部分はUnlicense（[LICENSE.txt](japanese-tech-writing/LICENSE.txt)）、ngram/skillsで足した部分はMIT（[LICENSE-MIT.txt](japanese-tech-writing/LICENSE-MIT.txt)） |
| [plan-create](plan-create/) | 実装の前の計画（Plan）の作成と、plan/YYYYMMDD_機能名.mdへの保存 | なし | [MIT](LICENSE) |
| [plan-dispatch](plan-dispatch/) | Planやタスクの説明の、複数のClaude Codeのセッションへの振り分け | Claude Code（同じマシンのセッション間のメッセージを使う。ネイティブのWindowsではv2.1.234以降）が前提。--copilotで使うときは、Node.js 18以降も必要。claude.aiのチャットは対象外 | [MIT](LICENSE) |
| [plan-review](plan-review/) | Codex、Claude、Copilotによる、plan/配下のPlanファイルのレビュー | Claude Code（手元とクラウドセッション）向け（引数の置換とdisable-model-invocationを使う）。bashと、codex CLI、claude CLI、copilot CLIのどれかが必要。claude.aiのチャットは対象外 | [MIT](LICENSE) |
| [readme-writing](readme-writing/) | 初めての人が使い始めるための入口としての、短いREADMEの作成と見直し | 計測のスクリプト（scripts/readme_stats.mjs）にはNode.js 18以降が必要 | [MIT](LICENSE) |
| [repo-privacy-audit](repo-privacy-audit/) | リポジトリと公開済みのパッケージの、個人情報・秘密情報・機微情報の検査と、値を伏せた報告 | gitとNode.js 18以降が必要。公開済みのパッケージを調べるときは、各レジストリのコマンド（gem、npmなど）とネットワーク接続も必要 | [MIT](LICENSE) |
| [spell-check](spell-check/) | typosによる英単語の綴りの確認と、誤字の直し方、リポジトリのtyposの設定ファイルへの語の登録（ユーザー辞書） | Node.js 18以降とtyposが必要。ステージした内容を確かめるときはgitも必要 | [MIT](LICENSE) |
<!-- skills:list:end -->

`git-commit`、`plan-create`、`readme-writing`は、`japanese-tech-writing`が入っていれば、書く文章（コミットメッセージやプルリクエストの本文、Plan、README）をその規範に合わせる。

`japanese-tech-writing`は、keiichiro shikano氏が[gist](https://gist.github.com/fd287c3133457c4fd8f5601d34aa817d)で公開しているSkillに、見出しと用語の逐語訳、手順の書き方、表のセルの書き方、日本語と英数字の間の空白の4つの節と、空白を除くスクリプトを足して収録したものである。取り込み元の行は、frontmatterの`license`を除いて変えていない。

## mod一覧

modは、Claude Codeの画面に表示を足すプラグインで、Skillとは別に入れる。入れ方は、Skillをプラグインとして入れるときと同じ（「インストール」の節。VS Code拡張ではターミナルで実行する）。必要なものと使い方は、各modのREADMEにある。

<!-- skills:mods:begin（scripts/sync-skills.mjs が生成する。このブロックは手で編集しない） -->
| mod | 説明 | ライセンス |
| --- | --- | --- |
| [plan-dispatch-view](mods/plan-dispatch-view/) | plan-dispatchのチームの進捗（ワーカーとタスクの状態、タスクの問題・対応方針・実装状況、全体の進み具合）と、利用者の判断待ちと、ToDoと、終わったタスク（Done）を表示するペイン | [MIT](LICENSE) |
<!-- skills:mods:end -->

## 開発

- [開発とリリースの手順](docs/development.md)

## ライセンス

Skillごとに独自のライセンスを持つ。各Skillフォルダを参照のこと。
