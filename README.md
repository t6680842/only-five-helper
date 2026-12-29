# 残数ウォッチ Workers HTTP版（試験版）
PC、常時起動するスマホ、ブックマークレット不要。サイトの利用規約・自動操作の可否を確認してください。以前共有したパスワードは変更しGmailアプリパスワードも失効してください。
## スマホでの初回公開
管理画面 https://t6680842.github.io/only-five-helper/ を利用できます。起動には以下のCloudflareの設定が必要です。
1. Cloudflareの無料アカウントで Workers & Pages → Create application → GitHubからインポート。上記リポジトリだけ連携し Worker として作成。名前 only-five-helper、ルートはリポジトリ直下、ビルドコマンドは空欄、デプロイコマンド npx wrangler deploy。依存関係は自動インストール。無料枠のまま利用し、課金を求められたら中断してください。
2. Worker → Settings → Variables and Secrets で CONTROL_KEY を Secret として追加。パスワードマネージャーで新規生成したランダムな英数字40文字以上を使用。Save and deploy。ここでWorkerの https://only-five-helper.自分のサブドメイン.workers.dev/ でも管理画面を開けます。
3. GitHub Pagesで開く場合は GitHub → Settings → Pages → Deploy from a branch → main → /docs → Save。Workerにも PAGES_ORIGIN を https://t6680842.github.io の形式で追加し再デプロイ（末尾のスラッシュやパスなし）。
4. https://t6680842.github.io/only-five-helper/ を開き、表示されたWorkerのURLを確認し、操作キーを入力。接続してIDを指定し開始。操作キーは保存されません。再接続すると状態を確認できます。第三者が管理する画面やURLに操作キーを入力しないでください。
## 任意機能
- 自動確保には接続後の「ONLY-FIVE ログイン設定」でメールアドレスとパスワードを保存します。操作キーからHKDFで鍵を導出し、AES-GCMで暗号化してDurable Objectに保存します。操作キー変更後は再登録してください。変更・削除は監視停止中のみ可能です。旧設定のOF_LOGINとOF_PASSWORDは移行後にCloudflareから削除してください。管理画面の削除は旧設定の使用も無効化しますがCloudflareのSecret自体は消しません。
- メール通知は任意です。RESEND_KEY・MAIL_FROM・MAIL_TO をすべてWorkerのSecretに追加。Resendのテスト送信元 onboarding@resend.dev では自分の登録メール宛のみ。決済URLの全文をResend経由で送るため、転送やリンク追跡を無効にし、宛先は本人専用にしてください。BCCなし。未設定なら管理画面で確認します。

## 運用
- IDは投稿IDではなくクリエイターIDです。公開HTMLの確認完了から3秒後に次の確認を予約。通信時間と実行待ちにより間隔は延びます。HTTP 429で停止。最初の在庫で停止し、自動確保を選んでいた場合だけ、価格を問わずその1件についてログインと確保、決済URLの取得を試みます。自動決済・自動再開はありません。
- 購入確認ページを取得する直前から45分間は全クリエイターの再開を防止します。通信失敗時にも適用されます。これはサーバー側での確保成功や期限を保証するタイマーではありません。必ず公式画面で商品・価格・期限を確認して手動で支払ってください。
- 監視結果のURLは操作キーで保護したDurable Objectに格納し、確保操作開始から45分後に削除するよう設定しています。メールやブラウザ履歴のコピーは対象外。操作キーは決済URLへのアクセスと監視操作を許可するため他人と共有しないでください。
- 実装はPythonで確認されたフォームとStripeの内部初期化通信に依存します。公式APIとして保証されておらず、Cloudflareからの通信制限、追加認証、残数と投稿リンクの構造、サイト変更、無料枠上限で停止し得ます。監視は残数が投稿リンク内にある前提です。注文履歴を確認せず再実行しないでください。
- 開発用の mock.txt と runmock.sh は任意。Linuxで npm ci 後 bash runmock.sh を実行すると、外部通信を模擬応答に差し替えたローカル環境でテストします。生成したmockファイルは配布対象外です。
