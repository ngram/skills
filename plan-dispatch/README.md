<!-- skills:readme:begin（scripts/sync-skills.mjs が生成する。このブロックは手で編集しない） -->
# plan-dispatch

> Planやタスクの説明の、複数のClaude Codeのセッションへの振り分け。リーダーのセッションがタスクに切り分け、利用者がVS Code拡張などで開いた新しいタブのセッションを見つけてワーカーとして招待し、セッション間のメッセージ（ListAgentsとSendMessage）でタスクを1つずつ割り当てて、完了の報告を受ける。チームとタスクの状態と、後回しにする作業（ToDo）はplan/.dispatch/のファイルに残す。ユーザーが/plan-dispatchと明示的に指示したときだけ使う。

必要なもの：Claude Code（同じマシンのセッション間のメッセージを使う。ネイティブのWindowsではv2.1.234以降）が前提。--copilotで使うときは、Node.js 18以降も必要。claude.aiのチャットは対象外

## インストール

### Claude Code（プラグイン）

```text
/plugin marketplace add ngram/skills
/plugin install plan-dispatch@ngram-skills
```

`/plugin`のコマンドを使えるのは、Claude CodeのCLI（ターミナルの`claude`）である。Claude DesktopとVS Code拡張では、ターミナルで次を実行する。Claude Desktopで`/plugin`を入力すると、設定の「Plugins」の画面が開く。ターミナルで入れたプラグインは、VS Code拡張でも読み込まれる。

```bash
claude plugin marketplace add ngram/skills
claude plugin install plan-dispatch@ngram-skills
```

導入後は`/plan-dispatch:plan-dispatch`で呼び出せる。

すべてのSkillを1つにまとめたプラグイン`ngram`（`ngram@ngram-skills`）で入れると、`/ngram:plan-dispatch`で呼び出せる。Skillごとのプラグインと`ngram`は、どちらか一方だけを入れる（ルートのREADMEの「すべてのSkillをまとめて入れる」）。

### claude.ai（Cowork・クラウドセッション）

[最新のリリース](https://github.com/ngram/skills/releases/latest)に添付した`plan-dispatch.skill`を、claude.aiに入れる。最新版は次のURLで取得できる。

```text
https://github.com/ngram/skills/releases/latest/download/plan-dispatch.skill
```

入れ方は次の2つ。

- Claudeのセッションで、Claudeにこの`.skill`をファイルとして渡してもらい、ファイルのカードの「Save skill」を押す
- claude.aiのCustomize > Skillsで「+」→「Create skill」→「Upload a skill」の順に進んでアップロードする。`.skill`を選べないときは、拡張子を`.zip`に変える（中身はZIP）

claude.aiに入れたSkillは、Coworkとクラウドセッション、claude.aiにログインした手元のClaude Codeにも同期される。更新するときは、新しい版の`.skill`を同じ方法で入れ直す。

### GitHub CLI（gh skill、gh 2.90以降）

```bash
gh skill install ngram/skills plan-dispatch --agent claude-code --scope user
```

`--agent`を変えると、GitHub Copilot（`github-copilot`）、Codex（`codex`）、Cursor（`cursor`）などに入る。

### APM

```bash
apm install -g ngram/skills/plan-dispatch
```

プロジェクトに入れるときは`-g`を外す。`apm.yml`に書くときは次のとおり。

```yaml
dependencies:
  apm:
    - ngram/skills/plan-dispatch
```

### skills CLI（npx skills）

```bash
npx skills add ngram/skills --skill plan-dispatch
```

### フォルダを直接コピーする

```bash
npx degit ngram/skills/plan-dispatch ~/.claude/skills/plan-dispatch
```

Skillの内容は[SKILL.md](./SKILL.md)にある。
<!-- skills:readme:end -->

## 使い方（VS Code拡張）

1. Planを用意する。`plan-create`で書き、`plan-review`でレビューしたPlanを使える。Planの代わりに、タスクの説明を文で渡してもよい
2. リーダーにするタブで、`/plan-dispatch plan/20261115_my-feature.md`を送る。claude.aiから同期して入れたときと、プラグインで入れたときは、`/plan-dispatch:plan-dispatch`と入力する（claude.aiからの同期は、2026-12-16より前は`/anthropic-skills:plan-dispatch`だった）
3. リーダーが示した数だけ、同じVS Codeのウィンドウで、「Claude Code: Open in New Tab」で新しいタブを開く。リーダーは、タブごとに入力するコマンドを2行で示す（ワーカーIDは`WA01`…。2つ目のチームなら`WB01`…）
4. 各タブで、示された2行を1行ずつ、2回に分けて入力する。1行目の`/rename WA01`でタブとセッションの名前がワーカーIDになり、2行目の`/plan-dispatch join <チームID> WA01 <リーダー名>`でリーダーに参加する。2行を1回で送ると、2行目も`/rename`の引数になり、名前が長い1行になってしまう
5. ワーカーのタブで権限の確認が出たら、そのタブで応える。リーダーが代わりに承認することはできない。ワーカーは、報告を送る前に検査のスクリプト（`plan/.dispatch/<チームID>/worker_report.mjs`）を実行するので、その確認も出ることがある。断っても、報告は送られる
6. すべてのタスクが終わると、リーダーが全体のテストを実行し、結果をまとめる。まとめのタスクには、`T03（WA02）`のように担当のワーカーが付くので、どのタブを見ればよいかが分かる。コミットは、頼んだときだけ行う
7. チームは閉じずに残るので、リーダーのタブで続けて作業を頼めば、同じワーカーに割り当てられる。終えるときは、リーダーのタブで「チームを閉じて」と頼む。リーダーは、終わっていないタスクやコミットが残っているタスクがあれば示し、確かめてから閉じる。中止するときは、`/plan-dispatch stop`を送る

チームを閉じるまで、そのチームのワーカーはほかのチームに招待できず、Copilotのワーカーがいればほかのチームで`--copilot`を使えない。

前のチームのワーカーのタブが残っていて空いているときや、今のチームに空いているワーカーがいるときは、リーダーはそのタブを流用し、新しいタブを頼まない。

任意：手順4で`/rename`だけを入力し、リーダーのタブで「開いた」と伝えてもよい。リーダーが、名前がワーカーIDになったタブを見つけて招待する。名前を変えていないタブも招待できるが、そのときは、リーダーが示すセッション名とワーカーIDの対応を確かめて、招待してよいと答える。名前を変えるとメッセージの宛先も変わるが、リーダーとワーカーは、`ListAgents`の名前の後ろの`[]`の中の参照（名前を変えても変わらない）で探し直す。VS Codeのウィンドウを読み込み直すと参照も変わるので、そのときは、リーダーがセッションのIDで照らし合わせて書き直す。

## ToDo（後回しにする作業）

環境が整っていない、優先度が低いなどの理由で今はタスクにしない作業は、ToDoとして`plan/.dispatch/todo.json`に残せる。ToDoはチームに属さず、リポジトリで1つのファイルにまとめる。ToDoごとに、タスク名、概要、対応するPlanのファイル（あれば）、関連・依存するタスクを記録する。

- 足す：`/plan-dispatch todo <説明>`と入力する（例：`/plan-dispatch todo CIにLinuxを足す。ランナーの費用を確かめてから。plan/20261127_ci-linux.md`）。リーダーのタブで「これはToDoに入れて」と頼んでもよい
- 一覧を見る：`/plan-dispatch todo`と入力する。進捗のペイン（mod）が入っていれば、ペインの最後にも表示される
- 実行する：リーダーのタブで「TD01をやって」のように頼む。リーダーが今のチームのタスクに足し、ToDoから外す

リーダーに尋ねられたことに「あとで決める」と答えたり、タスクを「保留にして」と頼んだりすると、その事項やタスクもToDoに入る。保留したToDoは、リーダーが返答のたびに尋ね直すことはなく、チームのまとめとチームを閉じる前に示される。

リーダーは、タスクに切り分けるときに今は割り当てない作業を見つけたら、捨てずにToDoに足す。ワーカーの結果に範囲の外の残作業が書かれていたときは、ToDoに足すかを尋ねる。チームの作業が終わったときには、残っているToDoを示す。

## Copilotをワーカーに加える

VS CodeのChat欄のGitHub Copilotを、ワーカーに1つ加えられる。Copilotとリーダーは、`plan/.dispatch/copilot/`の受信箱と送信箱のファイルでやり取りする。

- Chat欄で、ハーネスがCopilotのエージェントのセッションを使う
- リーダー（Claude Code）とCopilotの両方のシェルから、`node`（Node.js 18以降）を実行できる必要がある
- Copilotのワーカーは、リポジトリごとに同時に1つまで

1. リーダーにするタブで、`/plan-dispatch --copilot plan/20261115_my-feature.md`を送る。Copilotはワーカーの数に含まれ、リーダーは残りの数だけ新しいタブを頼む。`--max-agents 1 --copilot`なら、タブを頼まずにCopilotだけで進める
2. Chat欄で、Copilotのエージェントのセッションを開き、リーダーが示した1行の指示（`plan/.dispatch/copilot/worker.md`の絶対パスを含む）を送る。Copilotが参加を報告し、1つ目の割り当てを処理する
3. Copilotは、1つのタスクを報告するとターンを終える。リーダーが2つ目以降の割り当てや`blocked`への答えを書くと、Copilotのタブで「続けて」と送るよう案内するので、そのとおりに送る
4. Copilotのタブで権限の確認が出たら、そのタブで応える

Copilotは、受信箱を待つために、待機のスクリプト（`wait_message.mjs`）を何回か実行する。承認の確認を減らすには、VS Codeのユーザーの設定の`chat.tools.terminal.autoApprove`に、このコマンドを足す。Copilotのセッションでは、ワークスペースの設定（`.vscode/settings.json`）に書いても使われない。

```json
"chat.tools.terminal.autoApprove": {
  "/^node\\s[^;&|]*plan[\\\\/]\\.dispatch[\\\\/]copilot[\\\\/]wait_message\\.mjs\"?\\s/": true
}
```

- コマンドの照合は、VS Codeのドキュメントでも、確実なものではないとされている。足すのは、待機のスクリプトの行だけにする
- リーダーは、`--copilot`で始めるときと「状況を確かめて」のときに、Skillと進捗のペイン（mod）に更新があるかを、GitHubの公開の情報で確かめる（24時間に1回まで。利用者の情報は送らない）。止めるときは、環境変数`PLAN_DISPATCH_REMOTE_CHECK`を`0`にする
- 進捗のペイン（mod）では、Copilotのワーカーは`Copilot`の名前で、リーダーのタブだけに表示される。Copilotのタブへのジャンプはできない

### Copilotのセッションが切れたとき

VS Codeを再起動したり、Chat欄のセッションを閉じたり消したりすると、Copilotのセッションは切れる。再起動では、リーダーの送信箱の待機も止まる。リーダーは自分からは気付けないので、次のように進める。

1. リーダーのタブで「状況を確かめて」と送る。リーダーは、止まった待機を始め直し、Copilotのセッションの記録（`~/.copilot/session-state/`）から、セッションが切れているかを確かめる
2. リーダーが、開き直すセッションの名前（「`…/plan/.dispatch/copilot/worker.md を読み`」で始まり、チームIDとワーカーIDの入った名前）を示したら、Chat欄のセッションの一覧でそのセッションを開き、「続けて」と送る。同じセッションで、前のやり取りを覚えたまま受信箱の処理を続ける
3. 一覧に無いか開けなければ、リーダーのタブでそう答える。リーダーが同じワーカーIDで招待し直すので、示された1行の指示を、新しいセッションに送る

- 切れている間、進捗のペインでは、Copilotのワーカーが赤の絵文字で「要再接続」と表示される（担当中のタスクがあれば`要再接続（T44）`）
- 開き直したセッションは、モードが変わっていることがある（2026-12-02の確認では、セッションの記録で`interactive`から`autopilot`に変わっていた）。確認を受けながら進めたいときは、Chat欄で選び直す
- セッションの記録は、Copilotの公開されていない内部の形式である。形式が変わって読めないときは、リーダーは、Copilotのタブを見て、開けたかを答えるよう頼む

### 任意：「続けて」を送らずに次のタスクへ進める

Copilotの`agentStop`のフック（プレビューの機能）を設定すると、Copilotがタスクを報告してターンを終えたあと、フックが受信箱を待つ。リーダーが次の割り当てを書くと、Copilotは「続けて」を送らなくてもターンを続ける。設定しなければ、上の手順3のとおり「続けて」を送る。

- フックは、ユーザーの設定のディレクトリ（`%USERPROFILE%\.copilot\hooks\`、macOSとLinuxでは`~/.copilot/hooks/`）に置く。リポジトリには何も置かない
- ユーザーのフックは、すべてのリポジトリのCopilotのセッションで動く。スクリプトは、次のどれかに当たれば何もせずに終える：受信箱（`plan/.dispatch/copilot/inbox/`）が無い、Copilotのワーカーのいる進行中のチームが無い、そのセッションが1行の指示でワーカーとして始めたセッションでない
- Copilotが続けられるのは、連続8回までである。1回の「続けて」で、最大9つの割り当てを処理する。9つ目のあとは、手順3のとおり「続けて」を送る
- フックが待っている間（最大で`timeoutSec`の秒数）、Copilotのセッションは動作中の表示になる。入力欄には入力できる

設定は、次の順に行う。

1. `--copilot`でチームを作ったあと、リーダーが置いた`plan/.dispatch/copilot/stop_hook.mjs`を、`%USERPROFILE%\.copilot\hooks\plan-dispatch-stop-hook.mjs`にコピーする。フックはリポジトリをまたいで動き、Skillの置き場所は入れ方で変わるので、ユーザーの設定のディレクトリに置いたコピーを使う。Skillを更新したら、コピーし直す。コピーが古くなっていれば、リーダーが「状況を確かめて」のときなどに気付き、コピーし直すコマンドを示す
2. 同じディレクトリに`plan-dispatch.json`を置き、次の内容を書く。パスは、1でコピーしたファイルの絶対パスにする

   ```json
   {
     "version": 1,
     "hooks": {
       "agentStop": [
         { "type": "command", "command": "node C:/Users/<ユーザー名>/.copilot/hooks/plan-dispatch-stop-hook.mjs 900", "timeoutSec": 900 }
       ]
     }
   }
   ```

3. Copilotの新しいセッションを開き、手順2の1行の指示を送る。フックは、セッションを作るときに読み込まれる

- `timeoutSec`と、コマンドの最後の秒数は、同じ値にする。リーダーがCopilotの報告を受けてから、結果を確かめて次の割り当てを書くまでの時間が収まる長さにする。900秒（15分）で、フックが打ち切られずに待てることを確かめた。スクリプトは、その秒数の5秒前に、何もせずに終える
- 止めるときは、`plan-dispatch.json`を消し、Copilotの新しいセッションを開く。フックは、セッションを作るときに読み込まれるため

## 注意

- すべてのタブを、権限の確認を省かないモード（`bypassPermissions`以外）で動かす。省くモードのタブとの間では、メッセージが届かない
- チームの状態は`plan/.dispatch/`に置かれる。コミットしないよう、`.gitignore`に`plan/.dispatch/`を入れる
- 同時に動かすセッションの数の上限は、既定で10。`--max-agents 3`の引数か、環境変数`PLAN_DISPATCH_MAX_AGENTS`で変えられる。常に同じ値を使うときは、Claude Codeの`settings.json`の`env`に書く
- 動かすセッションの数に応じて、トークンの使用量が増える
- 進みが止まって見えたら、リーダーのタブで「状況を確かめて」と頼む。リーダーは、メッセージを受けたときにしか動かないので、ワーカーのタブが閉じたことなどに自分では気付けない。終わったはずのタスクが作業中のまま残っているときや、GitHubで自分でマージしたPRがDoneの節に移らないときも、同じく頼む。リーダーが、`team.json`とタスクのファイルの結果の節、PRの状態を突き合わせて直す
- メッセージが届かなかったときは、リーダーかワーカーのタブで「チームのファイルを読んで続けて」と頼む
- ワーカーのタブを閉じても、そのセッションはしばらく残ってから終わる。担当のタスクは、リーダーが次に動いたときに未完了に戻す
- チームが進行中の間に、リーダーのタブで`/ngram:plan-review <Plan>`のようにスキルを呼ぶと、リーダーはスキルを自分で実行せず、ワーカーに割り当てる。スキルが確かめを求めたら、割り当てられたワーカーのタブで答える。リーダーのタブで実行させたいときは、「リーダーで実行して」と頼む。gitの操作（`git-commit`など）と`plan-dispatch`自身は、リーダーが実行する

## 進捗の表示

mod[plan-dispatch-view](../mods/plan-dispatch-view/)を入れると、チームの進捗（ワーカーとタスクの状態、全体の進み具合）を、チャットパネルの横のペインに表示できる。タスクごとに、問題、対応方針、実装状況（Plan済み、実装済み、コミット・PR済み、マージ済み）が表示され、マージ済みのタスクはペインの一番下のDoneの節に移る。コミットするものが無いタスク（Planだけ、調査だけ）は、リーダーのタブで「T01をDoneに」のように頼むとDoneの節に移る。modを入れると、リーダーのタブで呼んだスキルの委任（「注意」）も、modが行う。modが無くても、Skillは同じように動く。
