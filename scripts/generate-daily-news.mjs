#!/usr/bin/env node
/**
 * Kotoba Walk 毎日ニュース自動生成スクリプト
 *
 * 処理の流れ:
 * 1. 英・仏・西それぞれの主要一般ニュースRSSから最新トピックを取得（予備ソースあり）
 * 2. 直近数日間に使用済みの記事URLを避け、読み上げに適した1件を選定
 * 3. Gemini API（構造化JSON出力）で各言語のCEFRレベルに合わせた4文＋和訳を生成
 * 4. 出力形式を厳密に検証し、data/news/YYYY-MM-DD.json と data/news/index.json を更新
 *
 * 使い方:
 *   GEMINI_API_KEY="xxx" node scripts/generate-daily-news.mjs
 *   GEMINI_API_KEY="xxx" node scripts/generate-daily-news.mjs --date 2026-11-30 --force
 *   GEMINI_API_KEY="xxx" node scripts/generate-daily-news.mjs --dry-run
 *   node scripts/generate-daily-news.mjs --test-rss   # APIキー不要でRSS取得のみ検証
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const NEWS_DIR = path.join(ROOT_DIR, "data", "news");
const INDEX_FILE = path.join(NEWS_DIR, "index.json");

const DEFAULT_GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const FALLBACK_GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
const REQUEST_TIMEOUT_MS = 20000;

/**
 * 各言語の設定（レベル・UIメタデータ・公共放送中心のRSSソース候補）
 */
const LANGUAGE_CONFIGS = [
  {
    key: "en",
    langPrefix: "en",
    langCode: "en-US",
    langLabel: "英語",
    cefr: "A2-B1",
    placeholder: "聞こえた英文をここに入力してください...",
    levelGuidance:
      "CEFR A2-B1（英検準2級〜2級程度）。日常的でわかりやすい基本語彙とシンプルな複文を使い、1文あたり12〜18語程度で聞き取りやすい英語にしてください。",
    feeds: [
      { name: "BBC News", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
      { name: "NPR News", url: "https://feeds.npr.org/1001/rss.xml" },
      { name: "DW News", url: "https://rss.dw.com/rdf/rss-en-world" }
    ]
  },
  {
    key: "fr",
    langPrefix: "fr",
    langCode: "fr-FR",
    langLabel: "フランス語",
    cefr: "B1-B2",
    placeholder: "聞こえたフランス語をここに入力してください...",
    levelGuidance:
      "CEFR B1-B2（仏検2級〜準1級程度）。自然でニュースらしい表現や接続表現を適度に取り入れ、1文あたり14〜22語程度の明快なフランス語にしてください。",
    feeds: [
      { name: "France 24", url: "https://www.france24.com/fr/rss" },
      { name: "RFI", url: "https://www.rfi.fr/fr/rss" },
      { name: "DW Français", url: "https://rss.dw.com/rdf/rss-fr-all" }
    ]
  },
  {
    key: "es",
    langPrefix: "es",
    langCode: "es-ES",
    langLabel: "スペイン語",
    cefr: "A1-A2",
    placeholder: "聞こえたスペイン語をここに入力してください...",
    levelGuidance:
      "CEFR A1-A2（スペイン語初級〜初中級）。現在形や基本的な過去形を中心に、短く親しみやすい語彙で1文あたり10〜15語程度のやさしいスペイン語にしてください。",
    feeds: [
      { name: "BBC News Mundo", url: "https://feeds.bbci.co.uk/mundo/rss.xml" },
      { name: "France 24 Español", url: "https://www.france24.com/es/rss" },
      { name: "DW Español", url: "https://rss.dw.com/rdf/rss-sp-all" }
    ]
  }
];

/* ============================================================================
   1. コマンドライン引数 & 日付ユーティリティ（日本時間 JST 基準）
   ============================================================================ */

function parseArgs(argv) {
  const opts = {
    date: "",
    force: false,
    dryRun: false,
    testRss: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--date" && argv[i + 1]) {
      opts.date = String(argv[++i]).trim();
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--test-rss") {
      opts.testRss = true;
    }
  }
  return opts;
}

function getJstDateString(now = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  return formatter.format(now); // YYYY-MM-DD
}

function getJstIsoTimestamp(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(now);

  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}:${map.second}+09:00`;
}

function isValidDateString(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(str);
}

/* ============================================================================
   2. テキスト整形 & 軽量RSSパーサー（外部ライブラリ不要）
   ============================================================================ */

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripHtml(str) {
  return decodeHtmlEntities(str)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTagValue(block, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = block.match(re);
  return match ? match[1].trim() : "";
}

function extractAtomLink(block) {
  const attrMatch = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (attrMatch) return decodeHtmlEntities(attrMatch[1]).trim();
  return stripHtml(extractTagValue(block, "link"));
}

function parseRssXml(xmlText) {
  const items = [];
  const itemMatches = xmlText.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const entryMatches = itemMatches.length > 0 ? [] : (xmlText.match(/<entry\b[\s\S]*?<\/entry>/gi) || []);
  const blocks = itemMatches.length > 0 ? itemMatches : entryMatches;

  for (const block of blocks) {
    const title = stripHtml(extractTagValue(block, "title"));
    const description = stripHtml(
      extractTagValue(block, "description") ||
      extractTagValue(block, "summary") ||
      extractTagValue(block, "content:encoded")
    );
    const link = extractAtomLink(block);

    if (!title || title.length < 15) continue;
    // 動画・ポッドキャスト・ライブ速報一覧など学習記事に向かないものを除外
    if (/^(video|watch|listen|podcast|live|en direct|en vivo)\b/i.test(title)) continue;
    if (/\/(videos?|podcasts?|live|audio)\//i.test(link)) continue;

    items.push({
      title,
      description: description.slice(0, 600),
      link: /^https?:\/\//i.test(link) ? link : ""
    });
  }

  return items;
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 直近5日分の生成済みJSONから、すでに使用したソースURLを収集して重複を防止
 */
function loadRecentSourceUrls(maxDays = 5) {
  const usedUrls = new Set();
  if (!fs.existsSync(INDEX_FILE)) return usedUrls;

  try {
    const indexData = JSON.parse(fs.readFileSync(INDEX_FILE, "utf8"));
    const dates = Array.isArray(indexData.dates) ? indexData.dates.slice(0, maxDays) : [];
    for (const dateStr of dates) {
      const filePath = path.join(NEWS_DIR, `${dateStr}.json`);
      if (!fs.existsSync(filePath)) continue;
      const dayData = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const articles = dayData?.articles || {};
      for (const langKey of Object.keys(articles)) {
        if (articles[langKey]?.sourceUrl) {
          usedUrls.add(articles[langKey].sourceUrl);
        }
      }
    }
  } catch (err) {
    console.warn("過去ソースURLの読み込みをスキップしました:", err.message);
  }
  return usedUrls;
}

async function fetchTopicForLanguage(langConfig, usedUrls) {
  const errors = [];

  for (const feed of langConfig.feeds) {
    try {
      const res = await fetchWithTimeout(feed.url, {
        headers: {
          "User-Agent": "KotobaWalkBot/1.0 (+https://github.com/andoonside-byte/kotoba-walk)",
          Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8"
        }
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const xml = await res.text();
      const items = parseRssXml(xml);
      if (items.length === 0) {
        throw new Error("有効なニュース項目を取得できませんでした");
      }

      // 未使用のURLかつ説明文がしっかりある項目を優先選択
      const freshWithDesc = items.find(
        (it) => it.description.length >= 40 && (!it.link || !usedUrls.has(it.link))
      );
      const freshAny = items.find((it) => !it.link || !usedUrls.has(it.link));
      const picked = freshWithDesc || freshAny || items[0];

      return {
        sourceName: feed.name,
        sourceUrl: picked.link || feed.url,
        rawTitle: picked.title,
        rawDescription: picked.description
      };
    } catch (err) {
      errors.push(`${feed.name}: ${err.message}`);
    }
  }

  throw new Error(
    `${langConfig.langLabel} の全RSSソース取得に失敗しました (${errors.join(" / ")})`
  );
}

/* ============================================================================
   3. Gemini API 呼び出し（構造化JSON出力 + リトライ）
   ============================================================================ */

function buildPrompt(langConfig, topic, targetDate) {
  return [
    `あなたは語学学習アプリ「Kotoba Walk」のニュース教材ライターです。`,
    `以下の最新一般ニュースの事実をもとに、学習者向けの短いニュース記事を1つ作成してください。`,
    ``,
    `【対象言語】${langConfig.langLabel} (${langConfig.langCode})`,
    `【対象レベル】${langConfig.levelGuidance}`,
    `【配信日】${targetDate}`,
    ``,
    `【元ニュース情報（${topic.sourceName}）】`,
    `見出し: ${topic.rawTitle}`,
    `概要: ${topic.rawDescription || "（見出しの事実をもとに簡潔に構成してください）"}`,
    ``,
    `【厳守ルール】`,
    `1. 著作権に配慮し、元記事の文章をそのままコピーせず、事実関係を保ったまま学習者向けに自然な表現で書き直すこと。`,
    `2. sentences は必ず「ちょうど4文」の配列にすること（全体で読み上げ30〜40秒程度）。`,
    `3. 各文は音声合成（Web Speech API）で自然に読み上げられる平文とし、箇条書き記号・Markdown記号・発音記号・余計なカッコ注釈を含めないこと。`,
    `4. 各文の ja には、直訳すぎない自然で分かりやすい日本語訳を付けること。`,
    `5. title は${langConfig.langLabel}の簡潔な見出し、titleJa はその自然な日本語見出しにすること。`,
    `6. slug は記事内容を表す短い英小文字ハイフン区切り（例: "city-solar-bus"、2〜4語）にすること。`
  ].join("\n");
}

const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    slug: { type: "STRING" },
    title: { type: "STRING" },
    titleJa: { type: "STRING" },
    sentences: {
      type: "ARRAY",
      minItems: 4,
      maxItems: 4,
      items: {
        type: "OBJECT",
        properties: {
          text: { type: "STRING" },
          ja: { type: "STRING" }
        },
        required: ["text", "ja"]
      }
    }
  },
  required: ["slug", "title", "titleJa", "sentences"]
};

function sanitizeSlug(rawSlug, fallbackKey) {
  const cleaned = String(rawSlug || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || `${fallbackKey}-news`;
}

function validateGeneratedArticle(raw, langConfig) {
  if (!raw || typeof raw !== "object") {
    throw new Error("生成結果がJSONオブジェクトではありません");
  }
  const title = String(raw.title || "").trim();
  const titleJa = String(raw.titleJa || "").trim();
  if (!title || !titleJa) {
    throw new Error("title または titleJa が空です");
  }
  if (!Array.isArray(raw.sentences) || raw.sentences.length !== 4) {
    throw new Error(`sentences の文数が4ではありません (${raw.sentences?.length})`);
  }

  const sentences = raw.sentences.map((s, idx) => {
    const text = String(s?.text || "").replace(/\s+/g, " ").trim();
    const ja = String(s?.ja || "").replace(/\s+/g, " ").trim();
    if (!text || !ja) {
      throw new Error(`第${idx + 1}文の text または ja が空です`);
    }
    return { id: idx + 1, text, ja };
  });

  return {
    slug: sanitizeSlug(raw.slug, langConfig.key),
    title,
    titleJa,
    sentences
  };
}

async function generateArticleWithGemini(apiKey, langConfig, topic, targetDate) {
  const modelsToTry = Array.from(
    new Set([DEFAULT_GEMINI_MODEL, ...FALLBACK_GEMINI_MODELS].filter(Boolean))
  );

  let lastError = null;
  for (const modelName of modelsToTry) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      modelName
    )}:generateContent`;

    const generationConfig = {
      temperature: 0.4,
      responseMimeType: "application/json",
      responseSchema: GEMINI_RESPONSE_SCHEMA
    };
    if (modelName.includes("3.8")) {
      generationConfig.thinkingConfig = { thinkingLevel: "low" };
    }

    const body = {
      contents: [
        {
          role: "user",
          parts: [{ text: buildPrompt(langConfig, topic, targetDate) }]
        }
      ],
      generationConfig
    };

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetchWithTimeout(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey
          },
          body: JSON.stringify(body)
        });

        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`Gemini API (${modelName}) HTTP ${res.status}: ${errText.slice(0, 300)}`);
        }

        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) {
          throw new Error(`Gemini API (${modelName}) レスポンスに生成テキストが含まれていません`);
        }

        const parsed = JSON.parse(text);
        return validateGeneratedArticle(parsed, langConfig);
      } catch (err) {
        lastError = err;
        if (attempt < 2) {
          const waitMs = 2000;
          console.warn(
            `[${langConfig.key}] (${modelName}) リトライ: ${err.message} (${waitMs}ms待機)`
          );
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
    }

    console.warn(`[${langConfig.key}] ${modelName} が失敗したため次モデルへフォールバックします`);
  }

  throw lastError;
}

/* ============================================================================
   4. JSON保存 & index.json 更新
   ============================================================================ */

function saveNewsFiles(targetDate, generatedAt, articlesMap) {
  fs.mkdirSync(NEWS_DIR, { recursive: true });

  const dailyFilePath = path.join(NEWS_DIR, `${targetDate}.json`);
  const dailyPayload = {
    date: targetDate,
    generatedAt,
    articles: articlesMap
  };

  fs.writeFileSync(dailyFilePath, JSON.stringify(dailyPayload, null, 2) + "\n", "utf8");

  // 既存の data/news/YYYY-MM-DD.json をスキャンして正確な index.json を再構築
  const files = fs.readdirSync(NEWS_DIR);
  const dates = files
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .map((f) => f.replace(/\.json$/, ""))
    .sort((a, b) => b.localeCompare(a));

  const indexPayload = {
    latestDate: dates[0] || targetDate,
    updatedAt: generatedAt,
    dates
  };

  fs.writeFileSync(INDEX_FILE, JSON.stringify(indexPayload, null, 2) + "\n", "utf8");

  return { dailyFilePath, indexFilePath: INDEX_FILE, totalDates: dates.length };
}

/* ============================================================================
   5. メイン処理
   ============================================================================ */

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targetDate = opts.date || getJstDateString();

  if (!isValidDateString(targetDate)) {
    throw new Error(`日付形式が不正です（YYYY-MM-DD 形式で指定してください）: ${targetDate}`);
  }

  console.log(`=== Kotoba Walk 毎日ニュース生成 (${targetDate}) ===`);

  const existingFile = path.join(NEWS_DIR, `${targetDate}.json`);
  if (!opts.testRss && !opts.dryRun && !opts.force && fs.existsSync(existingFile)) {
    console.log(`すでに ${targetDate}.json が存在するためスキップします（上書き時は --force を指定）`);
    return;
  }

  const usedUrls = loadRecentSourceUrls(5);
  const topics = {};

  // ステップ1: 各言語の最新一般ニュースRSSからトピックを取得
  for (const cfg of LANGUAGE_CONFIGS) {
    console.log(`[${cfg.key}] RSSニュースを取得中...`);
    const topic = await fetchTopicForLanguage(cfg, usedUrls);
    topics[cfg.key] = topic;
    if (topic.sourceUrl) usedUrls.add(topic.sourceUrl);
    console.log(`[${cfg.key}] 取得完了: (${topic.sourceName}) ${topic.rawTitle}`);
  }

  if (opts.testRss) {
    console.log("RSS取得テスト完了（--test-rss のためAI生成・保存はスキップしました）");
    return;
  }

  // ステップ2: Gemini API キー確認
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error(
      "環境変数 GEMINI_API_KEY が設定されていません。GitHub Secrets または実行時の環境変数に設定してください。"
    );
  }

  // ステップ3: 各言語の記事（4文＋和訳）を順次生成
  const generatedAt = getJstIsoTimestamp();
  const compactDate = targetDate.replace(/-/g, "");
  const articlesMap = {};

  for (const cfg of LANGUAGE_CONFIGS) {
    const topic = topics[cfg.key];
    console.log(`[${cfg.key}] Gemini API (${DEFAULT_GEMINI_MODEL}) で4文ニュースを生成中...`);
    const gen = await generateArticleWithGemini(apiKey, cfg, topic, targetDate);

    articlesMap[cfg.key] = {
      id: `${cfg.key}-${compactDate}-${gen.slug}`,
      date: targetDate,
      langPrefix: cfg.langPrefix,
      langCode: cfg.langCode,
      langLabel: cfg.langLabel,
      cefr: cfg.cefr,
      title: gen.title,
      titleJa: gen.titleJa,
      placeholder: cfg.placeholder,
      sourceName: topic.sourceName,
      sourceUrl: topic.sourceUrl,
      sentences: gen.sentences
    };
    console.log(`[${cfg.key}] 生成成功: ${gen.title} / ${gen.titleJa}`);
  }

  if (opts.dryRun) {
    console.log("=== DRY RUN 出力結果 ===");
    console.log(JSON.stringify({ date: targetDate, generatedAt, articles: articlesMap }, null, 2));
    return;
  }

  // ステップ4: JSONファイル保存 & index.json 更新
  const saved = saveNewsFiles(targetDate, generatedAt, articlesMap);
  console.log(`保存完了: ${path.relative(ROOT_DIR, saved.dailyFilePath)}`);
  console.log(`一覧更新: ${path.relative(ROOT_DIR, saved.indexFilePath)} (計 ${saved.totalDates} 日分)`);
}

main().catch((err) => {
  console.error("エラー:", err.message);
  process.exit(1);
});
