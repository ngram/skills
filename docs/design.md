# Skill公開の設計

zipを展開した3つのSkillを、1つのGitHubリポジトリ（`ngram/skills`）から、Skillごとに個別にインストールできるように配布するための設計。
配置と生成の仕組みは[mizchi/skills](https://github.com/mizchi/skills)に合わせた。

## 収録したSkill

| Skill | ファイル | 作者・ライセンス | 実行に必要なもの |
| --- | --- | --- | --- |
| `git-commit` | `SKILL.md`、`scripts/check_message.mjs`、`scripts/check_draft.mjs`、`scripts/check_staged.mjs`、`scripts/pr_draft.mjs`、`scripts/skill_paths.mjs`、`assets/gitmessage` | ngram・MIT | git、Node.js 18以降。スペルの確認には`spell-check`、秘密情報の検査には`repo-privacy-audit` |
| `spell-check` | `SKILL.md`、`scripts/check_spelling.mjs` | ngram・MIT | Node.js 18以降、typos。ステージした内容の確認にはgit |
| `japanese-tech-writing` | `SKILL.md`、`scripts/fix_spacing.mjs`、`LICENSE.txt`、`LICENSE-MIT.txt` | keiichiro shikano・Unlicense（ngram/skillsで足した部分はngram・MIT） | なし（スクリプトにはNode.js 18以降） |
| `plan-review` | `SKILL.md`、`scripts/plan_review.sh` | ngram・MIT | bash、codex CLI、claude CLI、copilot CLIのどれか |
| `plan-dispatch` | `SKILL.md`、`scripts/team_update.mjs`、`scripts/team_check.mjs`、`scripts/team_report.mjs`、`scripts/team_review.mjs`、`scripts/team_file.mjs`、`scripts/worker_report.mjs`、`scripts/wait_message.mjs`、`scripts/copilot_status.mjs`、`scripts/copilot_setup.mjs`、`scripts/stop_hook.mjs`、`assets/team.json`、`assets/todo.json`、`assets/task.md`、`assets/worker.md`、`assets/copilot-worker.md` | ngram・MIT | Claude Code（同じマシンのセッション間のメッセージ。ネイティブのWindowsではv2.1.234以降）。スクリプトにはNode.js 18以降 |
| `plan-create` | `SKILL.md` | ngram・MIT | なし |
| `readme-writing` | `SKILL.md`、`scripts/readme_stats.mjs`、`references/`の`budget.md`、`placement.md`、`survey.md`、`templates.md`、`lang/go.md` | ngram・MIT | なし（スクリプトにはNode.js 18以降） |
| `repo-privacy-audit` | `SKILL.md`、`scripts/scan.mjs`、`references/patterns.md`、`references/remediation.md` | ngram・MIT | git、Node.js 18以降。公開済みのパッケージの検査には、各レジストリのコマンドとネットワーク接続 |

Skillのほかに、mod（Claude Codeの画面に表示を足すフックモジュールのプラグイン）を1つ収録している。

| mod | ファイル | 作者・ライセンス | 実行に必要なもの |
| --- | --- | --- | --- |
| `plan-dispatch-view` | `mods/plan-dispatch-view/`の`.claude-plugin/plugin.json`、`hooks/hooks.json`、`hooks/register.tsx`、`types/index.d.ts` | ngram・MIT | Claude Code。VS Code拡張で表示するときは2.1.299以降 |

`japanese-tech-writing`は、gist（`fd287c3133457c4fd8f5601d34aa817d`）のコミット`8f2d576`の内容に、日本語と英数字の間の空白の節とスクリプトを足したものである（「各Skillに加えた変更」の節）。
zipに入っていたこのgistのクローン（`.git`）は収録していない。

## ライセンス

[mizchi/skills](https://github.com/mizchi/skills#license)と同じく、Skillごとに独自のライセンスを持てるようにし、明示していないSkillはMITとする。

- ルートの`LICENSE`：MIT License（Copyright (c) 2026 ngram）
- `git-commit`と`plan-review`：frontmatterに`license: MIT`
- `japanese-tech-writing`：取り込み元の部分はUnlicense。取り込み元のfrontmatterの`license`が指していたgistに作者が置いた本文を、`japanese-tech-writing/LICENSE.txt`としてそのまま収録した。このリポジトリで足した部分（末尾の節、`scripts/fix_spacing.mjs`、frontmatterの`compatibility`の行）はMITで、本文を`japanese-tech-writing/LICENSE-MIT.txt`に置いた。Skillのディレクトリごと利用者の環境にコピーされるので、どちらの本文も一緒に届く
  - frontmatterの`license`は、両方を示す`Unlicense AND MIT。取り込み元の部分はUnlicense（LICENSE.txt）、ngram/skillsで足した部分はMIT（LICENSE-MIT.txt）`に書き換えた。取り込み元の行のうち、書き換えたのはこの行だけである
  - `scripts/fix_spacing.mjs`の先頭には`SPDX-License-Identifier: MIT`と著作権表示を、`SKILL.md`の足した節の目印のコメントには「MIT License」を書いた

## 個別にインストールする経路

どの経路も、リポジトリ直下の`<name>/SKILL.md`を1つのSkillとして扱う。

| 経路 | 利用者の操作 | リポジトリ側に要るもの |
| --- | --- | --- |
| Claude Code（プラグイン） | `/plugin marketplace add ngram/skills`のあと`/plugin install <name>@ngram-skills` | `.claude-plugin/marketplace.json` |
| claude.ai（Cowork・クラウドセッション） | リリースに添付した`<name>.skill`を、セッションのファイルのカードの「Save skill」か、claude.aiのCustomize > Skillsのアップロードで入れる | リリースへの`.skill`の添付（`release.yml`、`release-assets.yml`） |
| GitHub CLI（gh 2.90以降） | `gh skill install ngram/skills <name> --agent claude-code --scope user` | `<name>/SKILL.md`。検索には`agent-skills`トピック、版の固定にはGitHub Release |
| APM（Microsoft Agent Package Manager） | `apm install -g ngram/skills/<name>` | `<name>/SKILL.md` |
| skills CLI（`npx skills`） | `npx skills add ngram/skills --skill <name>` | `<name>/SKILL.md` |
| フォルダのコピー（degit） | `npx degit ngram/skills/<name> ~/.claude/skills/<name>` | `<name>/SKILL.md` |

`/plugin`のコマンドを使えるのは、Claude CodeのCLI（ターミナルの`claude`）である。Claude DesktopとVS Code拡張では、ターミナルで`claude plugin marketplace add ngram/skills`と`claude plugin install <name>@ngram-skills`を実行する。

「apx」は、APM（`apm`）か`npx skills`のことと解釈した。どちらにも対応している。

APMはサブディレクトリのパス（`ngram/skills/<name>`）を指定すると、直下に`SKILL.md`がある1つのSkillとして入れる。
このため、最初の設計で置く予定だったリポジトリ直下の`apm.yml`は不要になった。

claude.aiの個人のSkillを入れる方法は、セッションに送られた`.skill`のファイルのカードの「Save skill」と、画面からのアップロードの2つである。APIでアップロードしたSkill（`/v1/skills`）はclaude.aiでは使えず、クラウドセッションはリポジトリの`.claude/settings.json`で指定したプラグインも読まない。
そこで、skill-creatorの`package_skill.py`が作るのと同じ`.skill`（中身はSkillのディレクトリをルートに置いたZIP）をリリースに添付する。届け方は「claude.aiへの反映」の節にある。

ZIPは添付しない。理由は次のとおり。

- 「Save skill」のボタンで入れる流れは`.skill`を使う。skill-creatorの説明に「The presented `.skill` (or bare `SKILL.md`) file card shows a **Save skill** button」とある
- 画面からのアップロードは、公式のヘルプ（[Use skills in Claude](https://support.claude.com/en/articles/12512180-use-skills-in-claude)）ではZIPと書かれていて、`.skill`には触れていない。ただし`.skill`の中身はZIPそのものなので、画面で`.skill`を選べなくても、拡張子を`.zip`に変えれば同じものになる
- v0.1.0とv0.1.1のリリースに添付したZIPは、そのまま残す

## リポジトリの構成

```text
.
├── .claude-plugin/
│   └── marketplace.json        生成する。Claude Code・Claude Desktop向けのカタログ
├── git-commit/
│   ├── SKILL.md
│   ├── README.md               インストール手順のブロックを生成する
│   ├── scripts/check_message.mjs   案の書式の検査
│   ├── scripts/check_draft.mjs     案の、textlint、綴り、書式の検査の一括の実行
│   ├── scripts/check_staged.mjs    ステージした内容の、パスと秘密情報の検査
│   ├── scripts/pr_draft.mjs        PRの案の作成と、タイトルと本文の取り出し
│   ├── scripts/skill_paths.mjs     ほかのSkillのスクリプトを探す共通の処理
│   └── assets/gitmessage
├── spell-check/
│   ├── SKILL.md
│   ├── scripts/check_spelling.mjs  ステージした内容と指定したファイルの、typosでの綴りの確認
│   └── README.md
├── japanese-tech-writing/
│   ├── SKILL.md                取り込み元のgistの行は変えず、末尾に節を足す
│   ├── scripts/fix_spacing.mjs 日本語と英数字の間の空白の検査と修正
│   └── README.md               生成するブロックの後に、手書きの出典を置く
├── plan-review/
│   ├── SKILL.md
│   ├── scripts/plan_review.sh  準備、レビューの実行、判定、完了の表示
│   └── README.md
├── plan-dispatch/
│   ├── SKILL.md                リーダーの手順と、呼び出しの重なりの決まり
│   ├── scripts/team_update.mjs     team.jsonとtodo.jsonへの記録、タスクの作成、セッションの同期
│   ├── scripts/team_check.mjs      報告の取りこぼしと、記録の食い違いの検出
│   ├── scripts/team_report.mjs     利用者に示すチームの状況の一覧
│   ├── scripts/team_review.mjs     完了の確認の材料の一覧
│   ├── scripts/team_file.mjs       チームのファイルの読み書きと判定の共通の処理
│   ├── scripts/worker_report.mjs   ワーカーが報告を送る前の検査
│   ├── scripts/wait_message.mjs    Copilotとの受信箱と送信箱の待機
│   ├── scripts/copilot_status.mjs  送信箱の待機と、Copilotのセッションの状態の確認
│   ├── scripts/copilot_setup.mjs   Copilotのセットアップの点検
│   ├── scripts/stop_hook.mjs       利用者が任意で設定する、Copilotのフックのスクリプト
│   ├── assets/                 雛形（team.json、todo.json、task.md）とワーカーの手順（worker.md、copilot-worker.md）
│   └── README.md               生成するブロックの後に、手書きの使い方を置く
├── plan-create/
│   ├── SKILL.md                Planの節の構成と書き方
│   └── README.md
├── readme-writing/
│   ├── SKILL.md
│   ├── scripts/readme_stats.mjs    READMEの分量の計測、リンクの検査、内容を移したあとの漏れの検査
│   ├── references/             分量の予算、移す先、調査の要約、雛形と、言語ごとの決まり（lang/）
│   └── README.md
├── repo-privacy-audit/
│   ├── SKILL.md
│   ├── scripts/scan.mjs        ファイル、履歴、作成者の情報の検査と、値を伏せた報告
│   ├── references/             検査のパターン（patterns.md）と、見つかったときの対処（remediation.md）
│   └── README.md
├── mods/
│   └── plan-dispatch-view/     plan-dispatchの進捗を表示するmod。READMEは手書き
├── scripts/sync-skills.mjs     生成と検査のスクリプト
├── scripts/package-skills.mjs  claude.ai向けのSkillごとの.skillを作るスクリプト
├── scripts/check-skill-updates.mjs  claude.aiに入っているSkillと最新のリリースの.skillを比べるスクリプト
├── tests/check_message.test.mjs
├── tests/check_draft.test.mjs
├── tests/check_staged.test.mjs
├── tests/pr_draft.test.mjs
├── tests/check_spelling.test.mjs
├── tests/fix_spacing.test.mjs
├── tests/package-skills.test.mjs
├── tests/check-skill-updates.test.mjs
├── tests/copies.test.mjs       check_message.mjsのコピーが元と同じかを確かめる
├── tests/plan-dispatch.test.mjs  plan-dispatchのSKILL.mdと雛形が、手順で使う節とキーを持つかを確かめる
├── tests/plan-dispatch-team-update.test.mjs
├── tests/plan-dispatch-team-check.test.mjs
├── tests/plan-dispatch-team-report.test.mjs
├── tests/plan-dispatch-team-review.test.mjs
├── tests/plan-dispatch-team-file.test.mjs
├── tests/plan-dispatch-worker-report.test.mjs
├── tests/plan-dispatch-wait.test.mjs
├── tests/plan-dispatch-copilot-status.test.mjs
├── tests/plan-dispatch-copilot-setup.test.mjs
├── tests/plan-dispatch-stop-hook.test.mjs
├── tests/sync-skills.test.mjs  sync-skills.mjsの検査と生成（modの掲載を含む）を確かめる
├── docs/design.md              この設計書
├── docs/development.md         開発とリリースの手順。READMEの「開発」の節からリンクする
├── .github/workflows/skills.yml
├── .github/workflows/release.yml  版を指定してタグ、リリース、.skillを作る
├── .github/workflows/release-assets.yml  公開したリリースにSkillごとの.skillを添付する
├── .gitattributes              * text=auto eol=lf
├── .gitignore
├── CLAUDE.md                   保守の決まり
└── README.md                   経路ごとの導入手順と、生成するSkill一覧
```

- Skillのディレクトリの中身は、どの経路でもすべて利用者の環境にコピーされる。テストはSkillのディレクトリではなく`tests/`に置く
- Skillは別々に入れるので、あるSkillのスクリプトから、ほかのSkillのスクリプトを`import`できない。`git-commit/scripts/check_message.mjs`の一部（全角の文字の判定、体言止めの判定など）は、使う側のスクリプト（`readme-writing/scripts/readme_stats.mjs`、`japanese-tech-writing/scripts/fix_spacing.mjs`、`scripts/sync-skills.mjs`）にコピーしている。コピー先の一覧は`tests/copies.test.mjs`の`COPIES`にあり、テストが元と一致するかと、一覧に無いコピーが無いかを確かめる
- `.gitattributes`で改行をLFにそろえる。Windowsで編集しても、リポジトリにはLFで入る

## 生成するファイル

`node scripts/sync-skills.mjs`が、各Skillのfrontmatter（`name`、`description`、`compatibility`、`license`）から次のファイルを生成する。

- `<name>/README.md`のインストール手順：マーカーで囲んだブロックだけを書き換え、ブロックの外の手書きの部分は残す
- `.claude-plugin/marketplace.json`：Skillごとに1つのプラグインの項目
- `README.md`のSkill一覧：マーカーで囲んだ表。ライセンスの列では、`license`に書いたファイル名（`LICENSE.txt`など）をSkillのディレクトリのファイルへのリンクにし、ファイルを書いていない`MIT`はルートの`LICENSE`へのリンクにする
- `README.md`のmod一覧：Skill一覧とは別のマーカーで囲んだ表（mod、説明、ライセンス）。説明とライセンスは、modの`plugin.json`の`description`と`license`から取る。必要なもの（VS Code拡張のバージョンなど）は表に入れず、modのREADMEに手で書く。modのREADMEは生成しない（modは1つで、生成するほどの量が無いため）

`--check`を付けると書き込まずに比べ、ずれがあれば終了コード1で終わる。あわせて次の点も検査する。

- `name`とディレクトリ名の一致と、Agent Skills仕様の命名規則
- `description`の長さ（1024文字以内）と`compatibility`の長さ（500文字以内）
- `description`に山括弧（`<`か`>`）が無いか。skill-creatorの`quick_validate.py`と同じ規則で、claude.aiは山括弧を含むSkillを、エラーを出さずに保存しない（v0.2.2の`plan-create`で起きた）
- `description`の最初の文と`compatibility`が体言止めか。どちらもSkill一覧の表のセルになる（`japanese-tech-writing`の「表のセルの書き方」）。判定は`git-commit`の`check_message.mjs`と同じで、表とマーケットプレイスには、最初の文を末尾の句点を除いて入れる
- `license`に書いたファイル（`LICENSE.txt`など）が、Skillのディレクトリにあるか
- `SKILL.md`に、ドル記号に数字が続く形（シェルの位置引数と同じ形）が無いか。Claude Codeは、Skillの本文の`$ARGUMENTS`とこの形を、渡した引数で置き換える。`plan-review`の引数を読むループの位置引数が、引数の値に置き換わったことから足した。波括弧で囲んだ形は置き換わらない
- リポジトリのすべてのテキストファイルで、改行がLFか、見えない文字（BOM、ゼロ幅文字、双方向制御文字）が無いか
- Claude Codeがプラグインの部品として読むディレクトリ（`bin/`、`hooks/`、`agents/`、`commands/`）が無いか
- `gh skill install`が書き込む`metadata.github-*`が残っていないか
- modの`plugin.json`の`name`とディレクトリ名の一致、`description`（最初の文が体言止めか）と`license`があること

## Claude Code向けの定義

生成される`marketplace.json`の項目は次の形になる。

```json
{ "name": "git-commit", "source": "./git-commit", "description": "Git のステージング、日本語のコミットメッセージ案とプルリクエストのタイトル・本文の作成、コミットの手順と書式。" }
```

- `source`でSkillのディレクトリを直接指す。直下に`SKILL.md`があり`skills/`の無いプラグインは、1つのSkillとして読み込まれる。`plugin.json`は置かない
- `description`は、Skillの説明文の最初の文にする
- modの項目は、`source`を`./mods/<name>`にする。modのディレクトリには`plugin.json`があり、フックモジュールのプラグインとして読み込まれる
- `version`は書かない。gitで配布するマーケットプレイスでは、コミットごとに新しい版として扱われる
- プラグインのSkillは`/<プラグイン名>:<Skill名>`で呼び出すので、`/plan-review:plan-review`になる。`/plan-review`で呼びたい利用者は、gh skill、APM、skills CLIのどれかで`~/.claude/skills/`に入れる

## 各Skillに加えた変更

### git-commit

- frontmatterへの`compatibility: gitとNode.js 18以降が必要`の追加
- `${CLAUDE_SKILL_DIR}`の初出への一文の追加：「このSKILL.mdのあるディレクトリを指す。Claude Code以外で展開されないときは、そのディレクトリのパスに置き換える」
- `japanese-tech-writing`での点検を「入っていれば」に変更。入っていなくても、元の手順で「特に」として挙げていた2点は見る
- `check_message.mjs`の正規表現に生の文字で入っていたBOM（U+FEFF）の、エスケープ（`/^\uFEFF/`）への書き換え。動作は同じで、APMの「hidden characters」の警告が消えた
- プルリクエストのタイトルと本文の手順と書式（手順5の「プルリクエストのタイトルと本文を作る」と「書式」の「プルリクエスト」の節）の追加。コミットメッセージと同じ箇条書きで書く
- `check_message.mjs`への、1行目と箇条書きの体言止めの検査と、本文の段落と表の検査の追加。語の終わりの形（「〜する」「〜が無い」など）で判断する目安で、このリポジトリの過去のコミットメッセージでは、指摘はすべて体言止めでない行に当たった
- 箇条書きの終え方の、変更や作業は体言止め、事実や状態は常体の用言止めへの変更。すべての項目に体言止めを求めると、「〜で使えない状態」のように、述語の後ろに「状態」を足した項目が増えたため。`check_message.mjs`は、体言止めを1行目だけに求め、箇条書きでは、述語の後ろに足した「状態」と、です・ます調を指摘する。`readme-writing`のREADMEの箇条書きも同じ規則にし、`readme_stats.mjs`も同じ形を指摘する（表のセルは体言止めのまま）
- 「問題」の節の、問題（何が起きていて、何が困るか）と、一段下げた原因（「〜が原因」）への分け方の追加。起きていることだけを並べると、何が困るのかと、どれが原因なのかが読み取れなかったため。`check_message.mjs`は、「問題」の節の一段下げた項目が「〜が原因」で終わっているかを見る
- 問題が2つ以上あるときの、問題のラベル（`A: `、`B: `…）と、「対応」の節のラベルごとの小見出し（`### A: <見出し>`、共通の対応は`### A・B: <見出し>`、どの問題にも当たらない変更は`### その他の変更`）の追加。「対応」の項目が、どの問題への対応なのかを読み取れなかったため。「テスト」と「影響」の節はラベルで分けない。`check_message.mjs`は、ラベルが上から順に付いているか、小見出しが定義したラベルを指しているか、どの問題にも小見出しがあるかを見る。ラベルの`: `の後ろの空白は、全角文字との間の空白の検査から外す
- `spell-check`のSkillでの、ステージしたファイルとメッセージ案、プルリクエストの本文の綴りの確認の追加（入っていれば）。英単語の綴りの誤りが、残ったまま入っていたため。一部だけステージしたファイルの誤字を直さないことと、変更していない行の誤字も直すことは、コミットに固有の決まりなので、このSkillに残した
- 箇条書きの項目の間の空行を入れない決まりと、`check_message.mjs`でのその検査の追加。GitHubのMarkdownは、項目の間に空行が1つでもあると、その箇条書きのすべての項目を段落の間隔で表示するため。見出しの前後と、字下げしていないコードブロックの前後の空行は、箇条書きを区切るので見ない
- 1行目を「<対象>の<変えたもの>の<変更の種類の語>」で終える決まりと、変更の種類ごとの語（追加、修正、更新、削除、利用、変更、名前の変更、移動、改善、防止、対応）の表の追加。何でも「追加」「削除」で済ませると、何をしたのかが分からないため。表は、英語のコミットの1行目を意図ごとに分けた例文集（mono0926さんのgist）の動詞の使い分けをもとにした。あわせて、対象と内容を「の、」で区切らず、2つの変更を「と、」で結ばない決まりと、`check_message.mjs`でのその検査を足した
- 案の検査（`check_draft.mjs`）、PRの案の作成（`pr_draft.mjs`）、ステージした内容の検査（`check_staged.mjs`）のスクリプトの追加。手順の文章を読んで1つずつ実行する形では、実行し忘れと、セッションごとの検索の語の差が起きるため。案の直し方、誤検知の判断、複数のコミットのまとめ直しは、モデルに残す
  - ほかのSkillは入っているとは限らないので、`skill_paths.mjs`で置き場所を探し、見つからなければ検査を省いて、省いたことを必ず表示する
  - 秘密情報の規則は`git-commit`にコピーせず、`repo-privacy-audit`の`scan.mjs --staged`を使う。規則は20を超え、コピーすると、直すたびに2つのSkillを変えることになるため
  - textlintの設定が無いリポジトリでは、`check_message.mjs`の`--spacing`で、日本語と英数字の間の空白も指摘する。`fix_spacing.mjs`は、型やラベルの後ろの必要な空白を指摘するので、案の検査には使わない

### spell-check

- typosによるスペルの確認（`scripts/check_spelling.mjs`）のSkillとしての新設。初めは`git-commit`に同梱していたが、`readme-writing`、`plan-create`、`japanese-tech-writing`でも書いたファイルを確かめるため、指摘の扱いと辞書への登録の手順と一緒に切り出した。4つのSkillは、`japanese-tech-writing`の`fix_spacing.mjs`と同じく「入っていれば読み込んで使う」形で呼ぶ
  - `files`は、作業ツリーのファイルを、作業ツリーの設定ファイルと一緒に一時ディレクトリに写して確かめる。今いるリポジトリの中のファイルには最寄りの設定が、外のファイル（スクラッチパッドの下書き）には直下の設定が効く。外のファイルは1つずつ別のディレクトリに写し、名前がぶつからないようにする。初めの`message`（インデックスの直下の設定で下書きを1つ確かめる）は、これに置き換えた
  - `staged`は、ステージした内容を`git cat-file --batch`で一時ディレクトリに書き出してから確かめる。作業ツリーのパスを渡すと、作業ツリーで削除したファイルでtyposが失敗し、一部だけステージしたファイルでは作業ツリーの内容を確かめてしまう。`git checkout-index`はsmudgeフィルターと改行の変換をかけるので使わない
  - typosの設定ファイルもインデックスから写す。一時ディレクトリの直下に設定が無ければ、空の`_typos.toml`を置いて、一時ディレクトリの外（ホームなど）の設定までさかのぼらないようにする
  - typosには、ディレクトリではなくファイルのパスを渡す。typosは渡したパスごとに設定を探すので、ディレクトリを渡すとサブディレクトリの設定が読まれない
  - 直すのは、ソースコードのコメントと文書の文章の誤字に限る。識別子、文字列、コードブロックの誤字は、直すと参照が崩れることがあるので、確認してほしい点としてユーザーに示す
  - 確認してほしい点の語は、リポジトリのtyposの設定ファイルに登録できる（ユーザー辞書）。既存の名前は`extend-identifiers`ではなく`extend-ignore-re`に登録する。typosは`-`と`.`で語を区切ってから照らし合わせるので、`-`や`.`を含む名前が`extend-identifiers`では通らないため
  - typosが無い環境では、入れるかをユーザーに尋ね、断られたら確認を飛ばす。尋ねずに入れないのは、ユーザーの環境にソフトウェアを足すことになるため。CIでは`REQUIRE_TYPOS=1`にして、テストが黙って飛ばされないようにする

### plan-review

- frontmatterへの`compatibility`の追加（Claude Code向けで、引数の置換と`disable-model-invocation`を使い、bashと、codex CLI、claude CLI、copilot CLIのどれかが要る）
- 説明文の「ユーザーが/plan-reviewと明示的に指示したときだけ使う」は残した。`disable-model-invocation`を解さないホストでも、自動で呼ばれにくくなる
- 準備、レビューの実行、判定、完了の表示を、`scripts/plan_review.sh`に分けた。`SKILL.md`のコードブロックをClaudeが毎回書き直すと、前の回の応答の検索などの手順が抜けることがあったため。Claudeには、指摘の仕分け、Planの修正、収束していない兆候の判断、ユーザーへの確認を残した
  - Node.jsではなくbashで書いた。もとのコードをそのまま移せて、必要なものにNode.jsを足さずに済む。Windowsのnpmで入れた`codex`と`copilot`も、シェルの引用符の扱いを作らずに起動できる
  - 回の番号は、最も大きい番号に1を足して決める。ファイルの数から決めると、途中の回を消したときに、既にある回を上書きするため
  - レビューする側は、回ごとに同じ規則で選び直す。`auto`でCodexが失敗すれば、記録に従って、その日のうちは次の回からClaudeになる
  - 呼び出しをまたぐ値は引数だけで渡し、状態のファイルは作らない。古いファイルの値を読むことを防ぐため
- レビューする側を、Codex（`codex exec -s read-only`）とClaude（`claude -p --tools "Read,Grep,Glob" --restricted --strict-mcp-config --no-session-persistence`）、Copilot（`copilot -p`）から選べるようにした。選ぶ順は、引数`--reviewer`、環境変数`PLAN_REVIEW_REVIEWER`、既定の`auto`（`codex`にログイン済みならCodex、そうでなければClaude）。Codexの無いクラウドセッションでも使うためで、Claudeも、Planを書いたセッションとは文脈を共有しない別のプロセスでレビューする
  - Copilotは、明示したときだけ使い、`auto`では選ばない。今の契約ではモデルが自動で選ばれ、レビューの質と費用を予測しにくいため。読むツール（`view`、`grep`、`glob`）だけを渡し、シェルと書き込みを`--deny-tool`で禁止する。`-p`と標準入力を一緒に使うと標準入力をプロンプトとして読まないので、プロンプトをレビューのディレクトリのファイルに書いて読ませ、実行のあとに消す
  - CodexかCopilotが使えなかったとき（0以外で終わった、応答が空、Codexがコマンドを起動できなかった）は、同じ回のままClaudeでレビューし直す。明示して選んだときも切り替える。レビューを止めるより、別の側で続けるほうが利用者の目的に合うため。Codexのときは、その日は使えないと記録し、その日のうちは`auto`でClaudeを選ぶ
  - Claudeには、読むツール（Read、Grep、Glob）だけを渡す。Codexの`-s read-only`と同じく、Planの記述をリポジトリと照らし合わせられる。ツールを1つも渡さない（`--tools ""`）と、モデルがツールを呼ぼうとしたときに終了コード1で失敗することがあった
  - `--tools`が絞るのは組み込みのツールだけなので、`--restricted`（利用者とプロジェクトの設定ファイルを読まず、ファイルのツールを作業ディレクトリの中に限る）と`--strict-mcp-config`（MCPサーバーを読み込まない）も付ける。Claude Code 2.1.302で、リポジトリの中のファイルは読めて、外のファイルは拒否されることを確かめた
  - 応答は一時ファイルに書き、0で終わり空でないときだけ`rNN_review.md`にする。0以外で終わったときは、応答をレビュー結果として扱わず、実行ログに移す。`claude -p`はエラーの文も標準出力に書き、途中で止まると途中までの応答が残るため
  - 履歴のファイル名を`rNN_review.md`と`rNN_review.log`にした。前の回の応答は、応答の無い回を飛ばしてさかのぼって探し、前の版の`rNN_codex.md`も読む
  - Claudeを`--restricted`で呼ぶので、`apiKeyHelper`など、利用者の設定ファイルで認証している環境では失敗するおそれがある（確かめていない）。SKILL.mdに、そのときの代わりの方法を書いた。クラウドセッションでは動く
  - やり直しは、新しい回で行う。`run`は、実行するたびに新しい回を作る。同じ回で実行し直すと、失敗した回の実行ログが上書きされるため
  - `--reviewer codex`で明示したときは、`codex login status`が失敗しても中断せず、注意を出す。環境変数のAPIキーだけでCodexを使っているときに、ログインの確かめだけが失敗することがあるため
  - モデルと推論の強さの環境変数を、`PLAN_REVIEW_CODEX_*`と`PLAN_REVIEW_CLAUDE_*`に分けた。前の版の`PLAN_REVIEW_MODEL`と`PLAN_REVIEW_EFFORT`は読まない。Claudeの既定は`opus`と`high`
  - Codexの既定を、CLIの既定から`gpt-6.1-sol`と`high`に変えた。CLIの既定に任せると、CLIが古いと古いモデルになり、推論の強さも`gpt-6.1-sol`の既定の`low`になるため。`gpt-6.1-sol`は、Codex CLI 0.164.0に同梱のモデルの一覧で、優先度が最も高い（既定の）モデルである
  - Windowsでは、Codexのサンドボックスを既定で`unelevated`にした（`PLAN_REVIEW_CODEX_WINDOWS_SANDBOX`、`config`で`config.toml`に従う）。`elevated`では、Codexのデスクトップアプリが動いていると、コマンドを起動する前の準備（setup refresh）が「別のプロセスが使用中」で失敗し、Codexがリポジトリを読めないまま終了コード0で応答を返した（Windows 11、Codex CLI 0.162.1で、利用者が確かめた）。`unelevated`でも`-s read-only`の書き込みの禁止が保たれることも、利用者が確かめた。まず`config.toml`に従い、失敗したら`unelevated`でやり直す方式は、失敗する環境では毎回レビューの時間が倍になるので採らなかった。`unelevated`の隔離の弱さ（ネットワークの遮断が環境の側の対策だけで、利用者本人の権限で読む）は、READMEに書いた
  - Codexがコマンドを起動できなかった跡（`ERROR … error=exec_command failed`か`Failed to create unified exec process`で始まる行）が実行ログにあれば、Codexの応答を採らず、同じ回のままClaudeでレビューし直す。`claude`が無ければ、判定を`UNVERIFIED`にして、ユーザーに確かめる。Codexは`helper_unknown_error`のほかにも`helper_*`の失敗の種類を持つので、種類ではなく、この2つの行の書き出しで見る。Codexは実行ログにプロンプトも書くので、プロンプトと同じ行は除いて探す。Codexでは自動でやり直さない。同じ設定でやり直しても、同じく失敗するため
  - プロンプトの出力形式に`VERDICT: UNVERIFIED`を足し、ツールのエラーでリポジトリを読めなかったときは、レビューする側がそう書くようにした。Claudeの読むツール（Read、Grep、Glob）はCodexのサンドボックスを通らないので、Claudeでは実行ログを探さず、この行だけで見る（Windowsでは確かめていない）
  - Codexでレビューするときに、今のフォルダがgitのリポジトリでなければ、レビューする側を選ぶときに`git init -b main`を実行するようにした。Codexは、gitのリポジトリの外では「Not inside a trusted directory」と示して止まり、作ったばかりでまだ`git init`していないフォルダのPlanをレビューできなかったため。Codexの`--skip-git-repo-check`で確かめを外す方法は採らず、`git-commit`と同じく`git init -b main`で作る。Claudeでレビューするときは、リポジトリが無くても動くので作らない
- 前の版ではclaude.aiのサポート外（`metadata`の`claude-ai: unsupported`）だったが、その印を外した。claude.aiに入れると、クラウドセッションに同期され、`/plan-review:plan-review`（2026-12-16より前の同期では`/anthropic-skills:plan-review`）で呼べる。claude.aiのチャットでは、Bashと`codex`・`claude`のコマンドが無いので動かない（`compatibility`に書いた）

### Markdownの形の確認（plan-create、plan-review、readme-writing）

3つのSkillは、書いたMarkdown（Plan、`rNN_triage.md`、READMEと移した先の文書）に`scripts/check_markdown.mjs --fix`を実行する。markdownlintをCIやエディターで使う利用者のリポジトリで、Skillが書いたファイルに毎回指摘が出て、利用者が手で直すことになっていたためである。指摘の多くは、plan-createのPlanの雛形の見出しの直後に空行が無いことと、plan-reviewの仕分けの雛形の表の区切りの行が`|---|`であることから来ていたので、雛形もあわせて直した。

- スクリプトが直すのは、markdownlintの規則のうち、文の意味によらず決まるもの（MD012、MD022、MD031、MD032、MD047、MD058と、MD060のうち表の区切りの行）に限る。コードブロックの言語（MD040）と裸のURL（MD034）は、中身や文の中での役割を読んで決める必要があるので、スクリプトは示すだけにし、モデルが直す
- 行の長さ（MD013）は扱わない。段落の途中で改行すると、GitHubの`.md`の表示で、改行の位置に空白が入る（GitHubの変換結果とEdge 159で確かめた）。日本語の文は単語の間に空白が無いので、折り返すと文の途中に空白が入る
- 番号付きの箇条書きの番号（MD029）と、インラインコードの中の空白（MD038）は扱わない。`markdownlint-cli2 --fix`で試したところ、MD029は途中に別の箇条書きを挟んだ番号を1から振り直し、本文の番号の参照がずれた。MD038は`` `feat: ` ``の、書式に必要な空白を消した
- 1行目が最上位の見出しであること（MD041）は扱わない。PRの本文や報告のように、見出しの途中から始まる断片を書くことがある
- レビューする側の応答（`rNN_review.md`）には実行しない。次の回のプロンプトにそのまま添付する記録で、形を直すと添付の内容が変わる
- 利用者のリポジトリの直下にmarkdownlint-cli2の設定があり、直下の`node_modules`に本体が入っていれば、同梱の規則の代わりにそれで検査する。`git-commit`の`check_draft.mjs`がtextlintを扱うのと同じく、自分では入れない。`package.json`の`markdownlint-cli2`のキーは、markdownlint-cli2が自分では読まないので、`--config package.json --configPointer /markdownlint-cli2`で渡す
- markdownlint-cli（`.markdownlintrc`）の設定は読まない。markdownlint-cli2は`.markdownlintrc`を読まず、対応する本体を2つにすると、設定の探し方も2通りになる
- markdownlintの自動修正は、上のMD029とMD038で文の意味を変えることがある。リポジトリのmarkdownlint-cli2で直したときは、スクリプトが変わった行を示し、モデルがその2つを元に戻す
- 依存パッケージ無しで動かすため、CommonMarkの完全な解析器は書かず、行ごとに読む見分け方にした。見分け方が本物のmarkdownlintと食い違わないかは、CIで、修正後の見本（`tests/fixtures/markdown/fixed/`）をmarkdownlint-cli2 0.25.0にかけて確かめる。設定は、リポジトリの直下の`.markdownlint.json`（MD013、MD029、MD038、MD041を無効にしたもの）を使う
- Skillは1つずつ別にインストールされるので、スクリプトはplan-createのものを元にして、plan-reviewとreadme-writingにファイルごとコピーした。一致は`tests/copies.test.mjs`の`FILE_COPIES`で確かめる

### japanese-tech-writing

- 取り込み元の行は、frontmatterの`license`を除いて変えていない（「ライセンス」の節）。出典は`japanese-tech-writing/README.md`の手書きの部分に書いた
- 末尾への「日本語と英数字の間の空白」の節の追加。`git-commit`はtextlintの自動修正（`ja-space-between-half-and-full-width`、`ja-space-around-code`）と`check_message.mjs`で日本語と英数字の間の空白を除いていたが、このSkillには無かった。textlintの設定が無いプロジェクトでも働くように、空白を除くスクリプト`scripts/fix_spacing.mjs`を添えた
  - `--fix`で除くのは、全角文字と英数字の間と、全角文字とインラインコードの間の空白。記号で始まる（または終わる）語の前後は、`check_message.mjs`と同じく場所を示すだけにした（取ると読みにくいときは括弧で示すため）
  - frontmatter、コードブロック、インラインコードの中、URLの前後、行頭の書式の記号の後ろ、表の区切りと強調の記号とHTMLのコメントの区切りの隣は変えない。空白を除くとMarkdownの解釈やURLの範囲が変わるため
  - 全角文字の判定表は`check_message.mjs`の写しを持つ。Skillは1つずつ入れられるので、隣のSkillのファイルは参照できない
  - 全角の絵文字と記号（U+2300〜U+2BFF、U+1F000〜U+1FAFF）は日本語として扱わない。「🤖 Generated」のような空白を除かないため
- 末尾への「見出しと用語の逐語訳」と「手順の書き方」の節の追加（HTMLのコメントの下、「日本語と英数字の間の空白」の節の前）。`readme-writing`でこのリポジトリのREADMEを見直したときに、英語の用語を語ごとに訳した見出し（「版の固定」）と、決まり・必須の手順・任意の手順が混ざった「開発」の節が直らなかったことから足した。日本語の技術文書に一般に当てはまるので、`japanese-tech-writing`を参照するSkill（`git-commit`、`plan-create`、`readme-writing`）のすべてで使えるよう、ここに置いた
- 末尾への「表のセルの書き方」の節の追加（「手順の書き方」の節の後ろ）。READMEのSkill一覧の表で、説明の列に体言止めのセルと動詞で終わるセルが混ざり、末尾の句点の有無も「必要なもの」の列と食い違っていたことから足した。表のセルの書き方は日本語の技術文書に一般に当てはまるので、`readme-writing`ではなく、ここに置いた
- frontmatterへの`compatibility`の追加（スクリプトにNode.js 18以降が要る）
- 末尾の節の、原稿をファイルに書いたあとの手順への、`spell-check`での綴りの確認の追加（入っていれば）

## plan-dispatchとmod

### エージェントチームとの違い

Claude Codeのエージェントチームは、VS Code拡張では使えない。`plan-dispatch`は、VS Code拡張でそのまま動くことを優先し、次のように作った。

- セッション（タブ）を作る操作は利用者に任せる。VS Code拡張には、会話を始めた状態でタブを作る方法が無い。`vscode://anthropic.claude-code/open?prompt=...`は、手元（VS Code拡張2.1.325、ネイティブのWindows）ではタブを開かなかったので、タブを開く手助けも持たない
- 利用者が開いた新しいタブを、リーダーが`ListAgents`で見つけ、利用者の確認のあとにワーカーとして招待する。何も入力していないタブも`ListAgents`に出て、ファイルを指したメッセージだけで、そのファイルの手順に従って動くことを確かめた
- 割り当ては、リーダーだけが行う。ワーカーが空いたタスクを自分で取る仕組み（エージェントチームの自己要求）は持たない
- ワーカーごとの役割の定義は持たない

### メッセージとファイルの役割

- セッション間のやり取りは、`SendMessage`の短いメッセージ（1行目が`plan-dispatch <チームID> <種類> <対象>`）で行い、中身は`plan/.dispatch/<チームID>/`のファイルに置く。メッセージが届かなかったときも、ファイルを読めば続きから進められる
- チームの状態（`team.json`）を書くのは、リーダーだけにする。進捗のペイン（mod）は、どのタブでも同じ`team.json`を読むので、同じ状態を示す
- チームのファイルは、gitのメインの作業ツリーのルートの`plan/.dispatch/`に置き、メッセージには絶対パスを書く。セッションごとの作業ディレクトリを基準にすると、worktreeに移ったセッションとmodが、チームのファイルを見失ったため。modは、`$.session.repo()`が返すルート（返らなければ、セッションのプロジェクトのルート）から、`.git`をたどってメインの作業ツリーのルートを求める。`$.session.repo()`の結果だけに頼らないのは、Claude Code 2.1.332のVS Code拡張で、リポジトリのフォルダーの外に作ったworktreeのセッションでは、worktreeのフォルダーが返ったため
- `team.json`には、リーダーとワーカーの、`ListAgents`の参照（名前の後ろの`[]`の中の値）も書く。`/rename`でセッションの名前を変えると、メッセージの宛先も変わり、古い名前では届かなくなる。参照は名前を変えても変わらないので、送り先が見つからないときは、参照で新しい名前を探す（Claude Code 2.1.327、VS Code拡張で確かめた）。参照は、VS Codeのウィンドウを読み込み直すと変わる。そのときは、Claude Codeのセッションの記録（`~/.claude/sessions/`）のセッションのIDで照らし合わせる。記録は公開された形式ではないので、読めないときは書き換えず、利用者に確かめる
- `team.json`には、リーダーとワーカーのセッションのID（`CLAUDE_CODE_SESSION_ID`）を書く。modは、そのタブのセッションのID（`$.session.id()`と同じ値）が書かれたチームを表示する。modからは`ListAgents`のセッション名を取れないので、セッション名ではチームを見分けられないため
- `notify_when_idle`の通知は、依頼に1つずつ対応付けない。相手が止まる前に付けた複数の購読は、1回止まったときに1つの通知にまとまることを確かめたため。通知を受けたら、`ListAgents`の出力を`team_update.mjs`の`sync`の操作に渡し、依頼に応えずに止まっているワーカー（出力の`stalled`）だけを利用者に知らせる
- タブを閉じたセッションには、終了の通知が届かなかった。リーダーは、メッセージか通知を受けて動くたびに、`ListAgents`の出力を`sync`の操作に渡して、いないワーカーを確かめる。いないワーカーの状態を`gone`にするのは、スクリプトではなくリーダーが決める。`gone`にすると、担当中のタスクが未割り当てに戻るため
- ワーカーの手順は、`assets/worker.md`をチームのディレクトリにコピーして渡す。Skillは`disable-model-invocation`なので、招待を受けたセッションはSkillを呼べないため
- タスクの作成、完了の確認の材料集め、セッションの照合、報告の検査は、スクリプトで行う。入力と出力が決まっている作業をモデルが手で行うと、書き写しの誤りと読み違いが起きるため。タスクの切り分け、結果の評価、範囲の外かどうかの判断は、モデルに残す
- 報告の検査のスクリプト（`worker_report.mjs`）は、チームを作るときにチームのディレクトリへコピーする。ワーカーはSkillを読み込まず、Skillのディレクトリの場所も更新で変わるため
- ワーカーが報告に添える一言は、タスクの対応方針の長さによらず20文字以内とし、ペインでは対応方針の次の行に表示する。表示が1行増えることより、一言を最後まで読めることを優先する

### タスクの引き継ぎの記録

あるタスクの結果を別のタスクが引き継いだことは、`team.json`の今あるキー（`chain`と`dependsOn`）で記録し、新しいキーは足さない。結果のすべての引き継ぎ（Planへの追記、Planの実装など）は`chain`で、結果の一部（範囲の外の作業）の引き継ぎは`dependsOn`で記録でき、ペインの状況の語も`chain`の値だけで決められるためである。

- 結果のすべてを続くタスクに引き継いでも、引き継ぎ元は閉じない。閉じるとDoneの節に移り、利用者が結果を確かめる前に、Taskの節から消えるため。閉じるのは、一連のタスクがマージされたときと、結果のすべてをToDoに移したときだけにする
- 一連のタスクの`dependsOn`には、作業を終えた最も後の前のタスクだけを書く。1つのPlanの実装を複数のタスクで並行して進めるとき、作業中の前のタスクを書くと、割り当てが前のタスクの完了まで待たされるためである
- 結果の一部を別のタスクにしても、引き継ぎ元の状況の語は変えない。残りの結果を利用者が確かめる必要があり、語を変えると「（結果の確認待ち）」が消えるため
- 状況の語の一覧は、modのREADMEに置き、正とする。リーダーが書くのは記録の値で、表示の語ではないので、SKILL.mdには写さない

### Copilotのワーカーとファイルでのやり取り

`--copilot`で加えるVS CodeのChat欄のGitHub Copilotとは、`plan/.dispatch/copilot/`の受信箱と送信箱のファイルでやり取りする。Copilotには、Claude Codeのセッション間のメッセージ（`SendMessage`と`ListAgents`）が無いためである。また、Copilotはファイルの変化では動き出さない。自動化（automations）の起動は、手動とスケジュールだけである。そのため、Copilotが受信箱を読み始めるのは、利用者が1行の指示か「続けて」を送ったときと、利用者が任意で設定したフックがターンを続けさせたときである。Copilotの手順（`assets/copilot-worker.md`）は、1回の依頼で1つのタスクを処理し、報告を書いたらターンを終える形にした。

Copilotの待ち方は、2026-11-29に手元のVS Code 1.148.0のChat欄（Copilotハーネス）で試した結果で決めた。

- Copilotは、数分かかるコマンドの終わりを待たない。上限を600秒にした待機のスクリプトを、開始の54秒後にはバックグラウンドに回し、次のコマンドに進んだ（スクリプトは裏で600秒まで動いた）。そのため、Copilot側は受信箱を上限30秒の待機で待ち、届かなければ繰り返す
- Copilotは、目的の分からない同じコマンドを何十回も繰り返す依頼を、安全の判断で止めた（52回目のあと）。そのため、待機の繰り返しは10回までにし、`copilot-worker.md`の冒頭に手順の目的と、待機のコマンドが受信箱を読むだけであることを書いた
- Copilotは、`.gitignore`で除外した`plan/.dispatch/`の下のファイルを、パスを指定すれば読み書きできた。受信箱と送信箱をチームのファイルと同じ`plan/.dispatch/`の下に置き、`.gitignore`の案内を増やさない

Copilotへの手順の渡し方には、リーダーが示す1行の指示（`worker.md`の絶対パスを含む）を使い、Copilotの指示のファイル（`.github/copilot-instructions.md`、`AGENTS.md`）とリポジトリのフック（`.github/hooks/`）は使わない。

- 指示のファイルは、Copilotへのほかの依頼にも読み込まれ、利用者がコミットするファイルに残る。Copilotハーネスでは、指示のファイルがどの依頼に読み込まれるかをドキュメントで確かめられず、読み込みを止める設定も無い
- リポジトリのフックは、利用者がコミットするファイルに残り、Copilotへのほかの依頼にも働く
- 1行の指示は、Claude Codeのワーカーへの招待（`worker.md`のパスを書いたメッセージ）と同じ形になる

「続けて」を送る手間を減らすために、`agentStop`のフックのスクリプト（`scripts/stop_hook.mjs`）を用意し、利用者が任意で、ユーザーの設定（`~/.copilot/hooks/`）に置けるようにした。フックは、Copilotがターンを終えたあとに受信箱を待ち、メッセージが届けば`decision: "block"`を返してターンを続けさせる。

- プレビューの機能で、利用者の設定を変えることにもなるので、既定の手順には含めない。リーダーは設定の有無によらず「続けて」の案内を出し、Copilotが既に動き出していれば送らなくてよいことを添える
- ユーザーのフックは、すべてのリポジトリのCopilotのセッションで動く。スクリプトは、受信箱が無い、Copilotのワーカーのいる進行中のチームが無い、1行の指示で始めたセッションでない、のどれかに当たるか、判定できないときは、何もせずに終える

受信箱と送信箱は、チームごとではなくルートに1つ置く。Copilotへの1行の指示に書くパスを、チームが変わっても同じにするためである。そのため、Copilotのワーカーはルートごとに同時に1つまでとし、チームID`copilot`は使わない（`copilot-2`にする）。

### modをSkillと分けた理由

- 利用者はSkillをclaude.aiの同期で入れている。Skillとmodを1つのプラグインにすると、プラグインで入れたときに同じSkillが2つになる
- `.skill`、`gh skill`、APM、`npx skills`で入れたSkillでは、modは動かず、modのファイルがコピーされるだけになる
- このリポジトリの決まり（Skillのディレクトリに`hooks/`を作らない）に従い、modは`mods/<name>/`に置き、`.skill`にも含めない
- 版のずれは、`team.json`の`version`をmodが確かめ、知らない版なら表示せずに更新を促すことで扱う

modは、Skillを呼んだプロンプト（`prompt.submit`の`e.command.name`が3つの呼び出し名のどれか）で自動でペインを開く（`userConfig`の`autoOpen`で無効にできる）。`join`で参加したワーカーのタブでは、自動では開かない。利用者が、ワーカーのタブでは開かないことを選んだためである。このときは表示するチームだけを覚え、`/plan-dispatch-view`で開いたときに、そのチームを表示する。`team.json`の変更を知らせる仕組みがmodに無いので、ペインを開いている間、3秒ごとに読み直す。

## frontmatterの扱い

- Claude Code独自のフィールド（`argument-hint`、`disable-model-invocation`）は残す。`gh skill publish`もAPMも、これを理由に拒否しない
- Agent Skills仕様の参照実装（`skills-ref validate`）は仕様外のフィールドをエラーにするので、検証には使わない
- 説明文が日本語なので、APMは「non-ASCII」と警告することがある。警告だけで、導入はできる
- `gh skill install`は導入先のfrontmatterを書き直す（キーの並べ替えと`metadata.github-*`の追加）。導入したコピーをこのリポジトリに戻すと`gh skill publish`がエラーにするので、編集は原本で行う

## 版とリリース

- 版はリポジトリ全体で1つのsemverのタグにする（`v0.1.0`から）
- リリースは、`.github/workflows/release.yml`をworkflow_dispatchで版を指定して実行して作る。版の形（`v0.1.0`）、実行したブランチが`main`であること、同じタグが無いことを確かめ、CIと同じ検査（`claude plugin validate .`と`gh skill publish --dry-run`を含む）を通してから、`gh release create`でタグ、GitHub Release、Skillごとの`.skill`を作る
  - タグをpushできない環境（クラウドセッションなど）からもリリースを作れるように、タグの作成をGitHub Actionsの中で行う
  - `gh release create`はファイルを下書きのリリースに添付してから公開するので、不変リリース（immutable releases）を有効にしても動く
  - GITHUB_TOKENで作ったリリースは他のワークフローを起動しないので、`release-assets.yml`は動かない。`.skill`は`release.yml`が添付する
  - `gh skill publish`と違い、`agent-skills`トピックは付けず、不変リリースの有効化も提案しない。どちらもリポジトリの設定から一度だけ行う
- 手元の`gh skill publish --tag v0.1.0`でも作れる。このコマンドが検証、`agent-skills`トピックの追加、GitHub Releaseの作成を行い、不変リリースの有効化も提案する
- 利用者は、gh skillでは`<name>@v0.1.0`、APMでは`ngram/skills/<name>#v0.1.0`、Claude Codeでは`/plugin marketplace add ngram/skills@v0.1.0`で版を固定できる。claude.aiでは、そのタグのリリースに添付した`<name>.skill`をアップロードする
- `.skill`は`scripts/package-skills.mjs`が`git archive`（ZIPの形式）で作るので、gitが管理しているファイルだけが入り、ルートにSkillのディレクトリが1つ置かれる（claude.aiはこの形を求める）。ファイル名を`<name>.skill`に固定したので、`https://github.com/ngram/skills/releases/latest/download/<name>.skill`が常に最新版を指す
- frontmatterの`metadata`に`claude-ai: unsupported`があるSkillは、claude.aiのサポート外として`.skill`を作らない。`sync-skills.mjs`も同じ印を見て、そのSkillのREADMEのclaude.aiの節をサポート外の案内にする。印をSkillのfrontmatterに置くのは、二つのスクリプトが同じところから判断でき、Skillを移しても印が一緒に移るためである。`metadata`はAgent Skillsの仕様が独自の情報のために用意した項目なので、ほかのツールの検証にもかからない
- `package-skills.mjs`は、claude.aiのサポート外ではないSkillのfrontmatterに、skill-creatorの検証（`quick_validate.py`）が許していないキーがあると警告する。許すのは`quick_validate.py`の6つ（`name`、`description`、`license`、`allowed-tools`、`metadata`、`compatibility`）と、claude.aiに保存できると確かめた2つ（`argument-hint`、`disable-model-invocation`）で、ほかのキーがあるとclaude.aiへのアップロードで拒否されることがある。GitHub Actionsの中では、警告を実行結果の注釈として出す
  - Claude Code向けの`argument-hint`と`disable-model-invocation`は、警告の対象から外した。`quick_validate.py`は許さないが、この2つを持つ`plan-review`の`.skill`をclaude.aiに保存でき、クラウドセッションに同期された写しにも残ることを確かめた
- `gh skill publish`などでリリースを公開すると、`.github/workflows/release-assets.yml`がタグの内容から`.skill`を作って添付する。作るためのスクリプトは既定のブランチの最新のものを使うので、古いタグのリリースにも、workflow_dispatchでタグを指定して実行すれば今の形式のファイルを後から添付できる。不変リリースを有効にしていると公開後には添付できないので、その場合はタグをpushして下書きのリリースを作り、`release-assets`をworkflow_dispatchでタグを指定して実行してから公開する

## claude.aiへの反映

GitHubのリリースをclaude.aiに知らせる仕組みも、自動で入れ直す仕組みも無い。そこで、Claude Codeのクラウドセッションで最新のリリースと見比べ、入れ直しが要る`.skill`だけをセッションに送る。利用者の操作は、届いたファイルのカードの「Save skill」を押すことだけになる。

自動では行わず、次のときにセッションの中で行う。手順は`CLAUDE.md`に書いたので、このリポジトリで作業するセッションのClaudeが行う。

- 利用者に頼まれたとき（「claude.aiのSkillを更新して」「最新の.skillを出して」など）
- Claudeがセッションの中でリリースを作ったとき（`release`ワークフローの実行が成功したあと）

手順は次のとおり。

1. `node scripts/check-skill-updates.mjs`を実行する
   - 最新の版（`v`で始まるタグのうち最新のもの）のリリースから`<name>.skill`をダウンロードする（`.skill`の無い古い版では`<name>.zip`を使う）
   - claude.aiの写し（`~/.claude/plugins/synced/<id>/<name>/skills/<name>/`。2026-12-16より前の置き場所`~/.claude/skills/synced/<id>/<name>/`も探す）と中身を比べ、Skillごとに「同じ」「更新あり」「未導入」「省略」（claude.aiのサポート外）「確かめられない」のどれかを出す
   - 同期先には、同じSkillの世代ごとのディレクトリ（`plan-dispatch`と`plan-dispatch~g2`）が並ぶことがある。同期先の`manifest.json`の`generation`の世代のものと比べ、`manifest.json`で決められなければ最も新しい世代のものと比べる。古い世代のディレクトリは、使用中のセッションのために残されていると見られる（`.in_use`の印がある）ので、比べる対象にしない
   - 写しの場所は、`--json`の出力の`synced`に出る
   - claude.aiは取り込むときに`name`を引用符で囲むことがあるので、frontmatterの値の引用符の有無は比べない。`README.md`は利用者向けの説明でClaudeの動作には使わないので比べない
   - 「更新あり」と「未導入」のSkillの`.skill`だけを`dist/skill-updates/`に置く
2. Claudeが置かれた`.skill`をセッションに送り（`SendUserFile`）、リリースのURLもあわせて示す。ファイルのカードに「Save skill」のボタンが出る。送るものが無ければ、その旨を伝える
3. ボタンを押すとclaude.aiのSkillが入れ替わり、Claude Codeのセッションにはセッションの開始時と、その後およそ10分ごとに同期される（公式のヘルプによる）

リリースのたびに自動で行いたくなったときは、Routineを使える。RoutineはGitHubの「Release」のイベントをきっかけに動けるが、イベントごとに新しいクラウドセッションが作られ、既存のセッションには書き込めない。

## CI

pushとプルリクエストで`.github/workflows/skills.yml`が次を実行する。

- `node scripts/sync-skills.mjs --check`
- `node --test tests/*.test.mjs`（`check_message.mjs`、`check_draft.mjs`、`check_staged.mjs`、`pr_draft.mjs`、`check_spelling.mjs`、`fix_spacing.mjs`、`scan.mjs`、`package-skills.mjs`、`check-skill-updates.mjs`、`check_markdown.mjs`の動作確認と、コピーの一致の確認）。`check_spelling.mjs`のテストのために、typos 1.51.1を`pip`で入れ、`REQUIRE_TYPOS=1`を設定する
- `npx --yes markdownlint-cli2@0.25.0 "tests/fixtures/markdown/fixed/*.md"`（「Markdownの形の確認」）
- `claude plugin validate .`
- `claude plugin validate mods/<name>`と`claude plugin test mods/<name>`（modごと）
- `gh skill publish --dry-run`

Claude Codeは、`@anthropic-ai/claude-code@2.1.325`に固定する。modの型とテストの道具（`claude plugin test`）を、このバージョンで確かめたため。リリースの`release.yml`も、同じ検査を同じバージョンでかける。

## 確かめたこと

ローカルの作業ツリーから、経路ごとに別の作業ディレクトリへ1つずつ入れて確かめた。

- Claude Code 2.1.293：`claude plugin validate . --strict`が通過した。隔離した設定ディレクトリで3つのプラグインを入れ、`claude plugin details`でSkillが1つずつ読み込まれていた
- Claude Code 2.1.325（VS Code拡張に同梱の`claude.exe`、Windows）：`mods/`を`source`に持つ項目を加えたあとも、`claude plugin validate . --strict`が通過した。`claude plugin validate mods/plan-dispatch-view`が通り、`claude plugin test mods/plan-dispatch-view`の7件が通った
- gh 2.102.0：`gh skill publish --dry-run`はエラーなし。警告は`git-commit`と`plan-review`の`license`の欠落と、タグの保護ルールが無いことだけだった。`gh skill install --from-local`で3つを1つずつ入れ、`SKILL.md`のfrontmatter以外は原本と一致した
- skills CLI 1.7.1：`--list`で3つを認識し、`--skill git-commit --copy`で入れたファイルは原本と一致した
- APM 0.33.0：`apm install <パス>/plan-review`、`<パス>/git-commit`、`apm install -g <パス>/git-commit`のどれでも、原本と一致するファイルが`.claude/skills/`に入った
- `scripts/sync-skills.mjs --check`：nameの不一致、CRLF、`hooks/`の追加、生成物のずれを壊したコピーで検出した

ライセンスを付けた後は、`gh skill publish --dry-run`の`license`の警告が消え、残る警告はタグの保護ルールが無いことだけになった。

## 決めてほしいこと

1. 「apx」が上の解釈（APMか`npx skills`）で合っているか
