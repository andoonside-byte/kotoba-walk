# ANTIGRAVITY.md（Kotoba Walk プロジェクト憲法）

本ドキュメントは、語学学習Webアプリ **Kotoba Walk（コトバウォーク）** の開発方針・要件・技術スタック・現在の進捗を定義する最上位のプロジェクト仕様書です。
詳細仕様は [SPEC.md](./SPEC.md)、データ設計は [DATA_SCHEMA.md](./DATA_SCHEMA.md)、中長期計画は [ROADMAP.md](./ROADMAP.md) を参照してください。

---

## 1. プロジェクトの目的とターゲット

- **目的**：毎日30〜40秒程度の最新ニュース音声を使って「リスニング・ディクテーション・発音チェック」を手軽に続けられる語学学習Webアプリを提供する。
- **ターゲット**：開発者本人および家族（iPhone / iPad の Safari、およびPCブラウザでの利用）。
- **利用シーン**：朝のスキマ時間などにURL（またはホーム画面のPWAアイコン）を開くだけで、その日の新しいニュースに自動切り替えされ、ログイン不要・維持費ほぼゼロで毎日学習できる。

---

## 2. コンテンツ仕様（ヒアリング確定事項）

- **対象言語と3段階の難易度（やさしい / ふつう / むずかしい・各4文構成＋和訳）**：
  - 英語（`en`）：やさしい `CEFR A1-A2` ／ ふつう `CEFR A2-B1` ／ むずかしい `CEFR B2`
  - フランス語（`fr`）：やさしい `CEFR A2-B1` ／ ふつう `CEFR B1-B2` ／ むずかしい `CEFR C1`
- **テーマ選択（2種類）**：
  - `一般ニュース`（`news`）：各言語圏の公共放送系メディアRSSから最新トピックを取得し、著作権に配慮して3段階で書き起こす。
  - `暮らし・日常`（`daily`）：政治・経済から離れ、料理・カフェ・季節の暮らし・街歩き・生活の知恵など身近な日常トピックを直近履歴と重複なく3段階で作成。
- **日付切り替え & 更新時間**：
  - 起動時は自動で **最新（今日）の記事** を表示する（当日分がまだない時間帯は最新日へ安全フォールバック）。
  - 画面上から **過去の日付の記事・テーマ・難易度** を自由に切り替え可能（選択は端末ごとに `localStorage` 保存）。
  - 自動生成スケジュール：毎日 **日本時間 朝6:00ごろ**（UTC 21:00）＋ 手動実行対応（音声MP3は直近14日分を自動保持）。

---

## 3. 技術スタック

- **フロントエンド**：HTML / CSS / Vanilla JavaScript（iOS Safari / PWA 最適化、HTML5 `<audio>` MP3再生 ＋ Web Speech API フォールバック、SpeechRecognition による発音チェック）
  - iPhone の物理マナーモードONのままでも確実に音が出るよう、事前生成された高音質MP3音声を優先再生し、MP3未存在時のみ厳格なブラウザ音声選択（日本語・ノベルティ除外）へ自動フォールバック。
- **データ形式**：静的JSON（`data/news/index.json` および `data/news/YYYY-MM-DD.json`）＋ 軽量MP3音声（`data/audio/YYYY-MM-DD/{lang}-{1..4}.mp3`、直近30日分を自動保持）
- **自動記事・音声生成パイプライン**：Node.js（RSS取得＋Gemini API 4文生成）＋ Python `edge-tts`（ニューラルMP3生成）＋ GitHub Actions（APIキーは GitHub Secrets で安全管理）
- **AI発音・滑らかさコーチングAPI**：Cloudflare Workers（`worker/`・`kotoba-walk-speech-coach`）＋ Gemini 音声マルチモーダル採点（CORS厳格制限・サイズ上限・Secret管理）
  - 録音音声から文全体の滑らかさ・リズム・フランス語のリエゾン／英語のリンキング・発音の明瞭さを3観点スコアと日本語アドバイスで評価（音声のサーバー保存なし）。
- **ホスティング**：GitHub Pages（HTTPS無料配信、リポジトリ：`andoonside-byte/kotoba-walk`）
  - ※ 静的ファイル構成のため、将来的に Cloudflare Pages 等への移行も容易。

---

## 4. MVP の範囲（先行フェーズ：毎日自動更新 & 家族共有）

[ROADMAP.md](./ROADMAP.md) のキャラクター育成・冒険アルバム開発に進む前に、まず以下3ステップをMVPとして完成させ、iPhone / iPad で家族間テストを行う。

1. **Step 1：ニュースデータの外部JSON化 & 日付切り替えUI**
   - `data/news/index.json` と `data/news/YYYY-MM-DD.json` へのデータ分離。
   - `index.html`（Kotoba Walk版・日付切替・エラーフォールバック）および `manifest.json` の整備。
2. **Step 2：毎日朝6時のAI自動記事生成パイプライン構築**
   - `scripts/generate-daily-news.mjs`（各言語RSS取得 → Gemini API で4文＋和訳生成 → JSON保存・検証）。
   - `.github/workflows/daily-news.yml`（毎日 JST 6:00 定期実行 ＋ 手動テスト実行）。
3. **Step 3：公開前監査（守りの三柱） & GitHub Pages 公開・家族共有テスト**
   - セキュリティ・HTTPS・利用案内（免責/規約表記）の確認。
   - GitHub リポジトリへのプッシュ、Secrets 設定、iPhone / iPad 実機確認。

---

## 5. 将来の言語追加時の変更対象（4ファイル一覧）

将来4言語目（例：ドイツ語・イタリア語など）を追加する場合は、以下の4箇所を更新する：
1. [index.html](./index.html)：言語切替ボタンおよび `LANG_META` / 音声優先リスト
2. [scripts/generate-daily-news.mjs](./scripts/generate-daily-news.mjs)：`LANGUAGE_CONFIGS`（CEFR指針・公共メディアRSS）
3. [scripts/generate-audio.py](./scripts/generate-audio.py)：`VOICE_MAP`（`edge-tts` 話者設定）
4. [worker/src/index.ts](./worker/src/index.ts)：`LANG_COACHING_FOCUS`（発音・音のつながり指導ポイント）

---

## 6. 現在のステップ

- **現在地**：**Step 3（公開前監査「守りの三柱」・GitHub Pages 公開 & iPhone/iPad での家族共有テスト）**
- **完了済み**：
  - Step 1：プロジェクト憲法作成・ニュースの外部JSON化・日付切り替えUI・ローカル動作確認
  - Step 2：毎日朝6時（JST）のAI自動記事生成パイプライン（RSS取得 + Gemini API + GitHub Actions）構築
  - UI全面刷新：「暮らしに溶け込む、ちょっと素敵な語学学習ノート」コンセプトへのリデザイン＆利用案内・プライバシー表記追加
- **次の予定**：GitHub (`andoonside-byte/kotoba-walk`) への公開、GitHub Secrets・GitHub Pages 有効化、ご家族のiPhone/iPadでの使い勝手確認。その後 [ROADMAP.md](./ROADMAP.md) のキャラクター育成・冒険アルバム開発へ進む。
