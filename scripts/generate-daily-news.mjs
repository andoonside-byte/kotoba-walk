#!/usr/bin/env node
/**
 * Kotoba Walk 毎日ニュース＆暮らしトピック自動生成スクリプト（schemaVersion: 2）
 *
 * 処理の流れ:
 * 1. 対象言語（英語・フランス語）ごとに2テーマを用意:
 *    - news（一般ニュース）: 公共放送系RSSから最新トピックを取得（過去URL重複回避）
 *    - daily（暮らし・日常）: 季節・料理・街歩き・健康習慣など身近な日常トピックを日替わり選定
 * 2. Gemini API（構造化JSON出力 + モデル自動フォールバック）で、
 *    同じ話題から3難易度（やさしい / ふつう / むずかしい）の4文＋和訳を一括生成
 * 3. 出力形式を厳密に検証し、data/news/YYYY-MM-DD.json と data/news/index.json を更新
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
const REQUEST_TIMEOUT_MS = 25000;

const LEVEL_KEYS = ["easy", "normal", "hard"];
const LEVEL_LABELS = {
  easy: "やさしい",
  normal: "ふつう",
  hard: "むずかしい"
};

/**
 * 暮らし・日常テーマ（B案）の日替わりジャンルヒント（季節や日常の身近な話題）
 */
const DAILY_TOPIC_SEEDS = [
  "朝のコーヒーやお茶のひとときと気持ちの切り替え方",
  "旬の食材を使ったシンプルな家庭料理や季節の食卓",
  "近所の公園や街並みをゆっくり歩く散歩の楽しみ",
  "心地よい睡眠のための夜の過ごし方・リラックス習慣",
  "お気に入りの本屋や図書館・読書の時間",
  "週末のマルシェや地元のパン屋・小さな商店街めぐり",
  "部屋に観葉植物や季節の花を取り入れる暮らしの工夫",
  "雨の日や寒い日を心地よく過ごすおうち時間のアイデア",
  "手書きの手帳やメモで日々の小さな気づきを残す習慣",
  "身の回りをすっきり保つ小さな片付けと文房具選び",
  "旅先で地元の人の暮らしを感じる小さな発見",
  "音楽やラジオを聴きながら家事を楽しむコツ",
  "季節の変わり目の体調管理と温かい飲み物・スープ",
  "友人や家族と囲む気取らないホームパーティーや食卓",
  "自転車や徒歩での移動で見つける街の新しい風景",
  "スマホを少し置いて五感を楽しむデジタルデトックスの時間"
];

/**
 * 各言語の設定（3段階難易度・UIメタデータ・公共放送中心のRSSソース候補）
 */
const LANGUAGE_CONFIGS = [
  {
    key: "en",
    langPrefix: "en",
    langCode: "en-US",
    langLabel: "英語",
    placeholder: "聞こえた英文をここに入力してください...",
    dailyCultureHint: "英語圏（イギリス・アメリカ・カナダ・オーストラリアなど）の日常風景や暮らしの感覚を自然に織り交ぜてください。",
    levels: {
      easy: {
        cefr: "A1-A2",
        guidance:
          "CEFR A1-A2（やさしい：英検3級〜準2級程度）。身近な基本語彙と短い単文・シンプルな接続詞（and, but, because）を中心に、1文あたり8〜13語程度で聞き取りやすい英語にしてください。"
      },
      normal: {
        cefr: "A2-B1",
        guidance:
          "CEFR A2-B1（ふつう：英検準2級〜2級程度）。日常的で分かりやすい標準語彙と自然な複文を使い、1文あたり12〜18語程度の聴き心地よい英語にしてください。"
      },
      hard: {
        cefr: "B2",
        guidance:
          "CEFR B2（むずかしい：英検準1級程度）。自然で洗練された語彙・イディオム・関係詞や分詞構文も適度に取り入れ、1文あたり16〜24語程度の聴き応えある英語にしてください。"
      }
    },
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
    placeholder: "聞こえたフランス語をここに入力してください...",
    dailyCultureHint: "フランス語圏（パリや地方都市のカフェ、マルシェ、パン屋、季節の暮らしなど）の日常風景を自然に織り交ぜてください。",
    levels: {
      easy: {
        cefr: "A2-B1",
        guidance:
          "CEFR A2-B1（やさしい：仏検3級〜準2級程度）。現在形や複合過去を中心に、身近な語彙で1文あたり10〜15語程度の明快で聞き取りやすいフランス語にしてください。"
      },
      normal: {
        cefr: "B1-B2",
        guidance:
          "CEFR B1-B2（ふつう：仏検2級〜準1級程度）。自然で表現力のある語彙や接続表現を適度に取り入れ、1文あたり14〜21語程度の心地よいフランス語にしてください。"
      },
      hard: {
        cefr: "C1",
        guidance:
          "CEFR C1（むずかしい：仏検1級〜上級程度）。ニュアンス豊かな洗練された語彙、自然な言い回し、複雑な構文（接続法や分詞構文など）も活かした1文あたり18〜26語程度の上級フランス語にしてください。"
      }
    },
    feeds: [
      { name: "France 24", url: "https://www.france24.com/fr/rss" },
      { name: "RFI", url: "https://www.rfi.fr/fr/rss" },
      { name: "DW Français", url: "https://rss.dw.com/rdf/rss-fr-all" }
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
  return formatter.format(now);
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

function getSeasonHint(dateStr) {
  const month = Number(dateStr.split("-")[1]) || 1;
  if (month >= 3 && month <= 5) return `${month}月（春）`;
  if (month >= 6 && month <= 8) return `${month}月（夏）`;
  if (month >= 9 && month <= 11) return `${month}月（秋〜晩秋）`;
  return `${month}月（冬）`;
}

function pickDailySeed(dateStr, langIndex) {
  const compact = Number(dateStr.replace(/-/g, "")) || 0;
  const idx = (compact + langIndex * 7) % DAILY_TOPIC_SEEDS.length;
  return DAILY_TOPIC_SEEDS[idx];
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
 * 直近の生成済みJSONから、使用済みのRSSソースURLと暮らしトピック見出しを収集して重複を防止
 */
function loadRecentHistory(maxDays = 7) {
  const usedUrls = new Set();
  const recentDailyTitles = { en: [], fr: [] };
  if (!fs.existsSync(INDEX_FILE)) return { usedUrls, recentDailyTitles };

  try {
    const indexData = JSON.parse(fs.readFileSync(INDEX_FILE, "utf8"));
    const dates = Array.isArray(indexData.dates) ? indexData.dates.slice(0, maxDays) : [];
    for (const dateStr of dates) {
      const filePath = path.join(NEWS_DIR, `${dateStr}.json`);
      if (!fs.existsSync(filePath)) continue;
      const dayData = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const articles = dayData?.articles || {};

      for (const langKey of ["en", "fr"]) {
        const langObj = articles[langKey];
        if (!langObj) continue;

        // 旧スキーマ (v1)
        if (langObj.sourceUrl) {
          usedUrls.add(langObj.sourceUrl);
        }
        // 新スキーマ (v2)
        if (langObj.news?.normal?.sourceUrl) {
          usedUrls.add(langObj.news.normal.sourceUrl);
        }
        if (langObj.daily?.normal?.titleJa) {
          recentDailyTitles[langKey].push(langObj.daily.normal.titleJa);
        }
      }
    }
  } catch (err) {
    console.warn("過去履歴の読み込みをスキップしました:", err.message);
  }

  return { usedUrls, recentDailyTitles };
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
   3. Gemini API 呼び出し（3難易度一括構造化JSON出力 + モデルフォールバック）
   ============================================================================ */

const SINGLE_LEVEL_SCHEMA = {
  type: "OBJECT",
  properties: {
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
  required: ["title", "titleJa", "sentences"]
};

const MULTI_LEVEL_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    slug: { type: "STRING" },
    easy: SINGLE_LEVEL_SCHEMA,
    normal: SINGLE_LEVEL_SCHEMA,
    hard: SINGLE_LEVEL_SCHEMA
  },
  required: ["slug", "easy", "normal", "hard"]
};

function buildMultiLevelPrompt(langConfig, themeKey, topicInfo, targetDate, recentDailyTitles) {
  const levelRules = [
    `- easy（${LEVEL_LABELS.easy} / ${langConfig.levels.easy.cefr}）: ${langConfig.levels.easy.guidance}`,
    `- normal（${LEVEL_LABELS.normal} / ${langConfig.levels.normal.cefr}）: ${langConfig.levels.normal.guidance}`,
    `- hard（${LEVEL_LABELS.hard} / ${langConfig.levels.hard.cefr}）: ${langConfig.levels.hard.guidance}`
  ].join("\n");

  const commonRules = [
    `【3段階の難易度指定（同じ1つの話題を3つのレベルで書き分けること）】`,
    levelRules,
    ``,
    `【厳守ルール】`,
    `1. easy / normal / hard の3つは「同じ1つの話題」について書き、レベルが上がるにつれて語彙・表現・構文の自然さと深さが明確に段階アップするようにすること。`,
    `2. 各レベルの sentences は必ず「ちょうど4文」の配列にすること（読み上げ30〜45秒程度）。`,
    `3. 各文は音声読み上げで自然な平文とし、箇条書き記号・Markdown記号・発音記号・余計なカッコ注釈を含めないこと。`,
    `4. 各文の ja には、直訳すぎない自然で温かみのある日本語訳を付けること。`,
    `5. 各レベルの title は${langConfig.langLabel}の簡潔な見出し、titleJa はその自然な日本語見出しにすること。`,
    `6. slug は話題を表す短い英小文字ハイフン区切り（2〜4語、例: "morning-coffee-ritual"）にすること。`
  ].join("\n");

  if (themeKey === "news") {
    return [
      `あなたは語学学習アプリ「Kotoba Walk」のニュース教材ライターです。`,
      `以下の最新一般ニュースの事実をもとに、学習者向けの3段階レベル記事（easy / normal / hard）を作成してください。`,
      `著作権に配慮し、元記事の文章をそのままコピーせず、事実関係を保ったまま学習者向けに自然な表現で書き直してください。`,
      ``,
      `【対象言語】${langConfig.langLabel} (${langConfig.langCode})`,
      `【配信日】${targetDate}`,
      `【元ニュース情報（${topicInfo.sourceName}）】`,
      `見出し: ${topicInfo.rawTitle}`,
      `概要: ${topicInfo.rawDescription || "（見出しの事実をもとに簡潔に構成してください）"}`,
      ``,
      commonRules
    ].join("\n");
  }

  // themeKey === "daily"（暮らし・日常テーマ B案）
  const recentList = recentDailyTitles.length
    ? recentDailyTitles.map((t) => `・${t}`).join("\n")
    : "（なし）";

  return [
    `あなたは語学学習アプリ「Kotoba Walk」の暮らしエッセイ・日常教材ライターです。`,
    `政治や経済、深刻な事件から離れ、大人が朝に気持ちよく読める「人々の暮らしに近い身近な日常トピック」の4文エッセイ／ミニ読み物を、3段階レベル（easy / normal / hard）で作成してください。`,
    ``,
    `【対象言語】${langConfig.langLabel} (${langConfig.langCode})`,
    `【配信日・季節】${targetDate}（${getSeasonHint(targetDate)}）`,
    `【今日のテーマのヒント】${topicInfo.dailySeed}`,
    `【文化・雰囲気】${langConfig.dailyCultureHint}`,
    `【直近で使った暮らしトピック（これらとは違う新鮮な切り口にすること）】`,
    recentList,
    ``,
    commonRules
  ].join("\n");
}

function sanitizeSlug(rawSlug, fallbackKey) {
  const cleaned = String(rawSlug || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || `${fallbackKey}-topic`;
}

function validateSingleLevel(rawLevel, levelKey) {
  if (!rawLevel || typeof rawLevel !== "object") {
    throw new Error(`${levelKey} がオブジェクトではありません`);
  }
  const title = String(rawLevel.title || "").trim();
  const titleJa = String(rawLevel.titleJa || "").trim();
  if (!title || !titleJa) {
    throw new Error(`${levelKey} の title または titleJa が空です`);
  }
  if (!Array.isArray(rawLevel.sentences) || rawLevel.sentences.length !== 4) {
    throw new Error(`${levelKey} の sentences 文数が4ではありません (${rawLevel.sentences?.length})`);
  }

  const sentences = rawLevel.sentences.map((s, idx) => {
    const text = String(s?.text || "").replace(/\s+/g, " ").trim();
    const ja = String(s?.ja || "").replace(/\s+/g, " ").trim();
    if (!text || !ja) {
      throw new Error(`${levelKey} の第${idx + 1}文の text または ja が空です`);
    }
    return { id: idx + 1, text, ja };
  });

  return { title, titleJa, sentences };
}

function validateMultiLevelGenerated(raw, fallbackKey) {
  if (!raw || typeof raw !== "object") {
    throw new Error("生成結果がJSONオブジェクトではありません");
  }
  return {
    slug: sanitizeSlug(raw.slug, fallbackKey),
    easy: validateSingleLevel(raw.easy, "easy"),
    normal: validateSingleLevel(raw.normal, "normal"),
    hard: validateSingleLevel(raw.hard, "hard")
  };
}

async function generateThemeWithGemini(apiKey, langConfig, themeKey, topicInfo, targetDate, recentDailyTitles) {
  const modelsToTry = Array.from(
    new Set([DEFAULT_GEMINI_MODEL, ...FALLBACK_GEMINI_MODELS].filter(Boolean))
  );

  const prompt = buildMultiLevelPrompt(langConfig, themeKey, topicInfo, targetDate, recentDailyTitles);
  let lastError = null;

  for (const modelName of modelsToTry) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      modelName
    )}:generateContent`;

    const generationConfig = {
      temperature: themeKey === "daily" ? 0.65 : 0.35,
      responseMimeType: "application/json",
      responseSchema: MULTI_LEVEL_RESPONSE_SCHEMA
    };
    if (modelName.includes("3.8")) {
      generationConfig.thinkingConfig = { thinkingLevel: "low" };
    }

    const body = {
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }]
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
        return validateMultiLevelGenerated(parsed, `${langConfig.key}-${themeKey}`);
      } catch (err) {
        lastError = err;
        if (attempt < 2) {
          const waitMs = 2000;
          console.warn(
            `[${langConfig.key}/${themeKey}] (${modelName}) リトライ: ${err.message} (${waitMs}ms待機)`
          );
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
    }

    console.warn(`[${langConfig.key}/${themeKey}] ${modelName} が失敗したため次モデルへフォールバックします`);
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
    schemaVersion: 2,
    date: targetDate,
    generatedAt,
    articles: articlesMap
  };

  fs.writeFileSync(dailyFilePath, JSON.stringify(dailyPayload, null, 2) + "\n", "utf8");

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

  console.log(`=== Kotoba Walk 毎日記事生成 v2 (${targetDate}) ===`);

  const existingFile = path.join(NEWS_DIR, `${targetDate}.json`);
  if (!opts.testRss && !opts.dryRun && !opts.force && fs.existsSync(existingFile)) {
    console.log(`すでに ${targetDate}.json が存在するためスキップします（上書き時は --force を指定）`);
    return;
  }

  const { usedUrls, recentDailyTitles } = loadRecentHistory(7);
  const newsTopics = {};

  // ステップ1: 各言語の一般ニュースRSSからトピックを取得
  for (const cfg of LANGUAGE_CONFIGS) {
    console.log(`[${cfg.key}/news] RSSニュースを取得中...`);
    const topic = await fetchTopicForLanguage(cfg, usedUrls);
    newsTopics[cfg.key] = topic;
    if (topic.sourceUrl) usedUrls.add(topic.sourceUrl);
    console.log(`[${cfg.key}/news] 取得完了: (${topic.sourceName}) ${topic.rawTitle}`);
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

  // ステップ3: 各言語 × 2テーマ（news / daily）× 3難易度（easy / normal / hard）を生成
  const generatedAt = getJstIsoTimestamp();
  const compactDate = targetDate.replace(/-/g, "");
  const articlesMap = {};

  for (let langIdx = 0; langIdx < LANGUAGE_CONFIGS.length; langIdx++) {
    const cfg = LANGUAGE_CONFIGS[langIdx];
    articlesMap[cfg.key] = { news: {}, daily: {} };

    const themes = [
      {
        key: "news",
        label: "一般ニュース",
        info: newsTopics[cfg.key],
        sourceName: newsTopics[cfg.key].sourceName,
        sourceUrl: newsTopics[cfg.key].sourceUrl
      },
      {
        key: "daily",
        label: "暮らし・日常",
        info: { dailySeed: pickDailySeed(targetDate, langIdx) },
        sourceName: "暮らしのノート（オリジナル）",
        sourceUrl: ""
      }
    ];

    for (const theme of themes) {
      console.log(`[${cfg.key}/${theme.key}] Gemini API で3難易度を一括生成中...`);
      const multi = await generateThemeWithGemini(
        apiKey,
        cfg,
        theme.key,
        theme.info,
        targetDate,
        recentDailyTitles[cfg.key] || []
      );

      for (const levelKey of LEVEL_KEYS) {
        const levelData = multi[levelKey];
        const levelMeta = cfg.levels[levelKey];
        articlesMap[cfg.key][theme.key][levelKey] = {
          id: `${cfg.key}-${theme.key}-${levelKey}-${compactDate}-${multi.slug}`,
          date: targetDate,
          theme: theme.key,
          themeLabel: theme.label,
          level: levelKey,
          levelLabel: LEVEL_LABELS[levelKey],
          langPrefix: cfg.langPrefix,
          langCode: cfg.langCode,
          langLabel: cfg.langLabel,
          cefr: levelMeta.cefr,
          title: levelData.title,
          titleJa: levelData.titleJa,
          placeholder: cfg.placeholder,
          sourceName: theme.sourceName,
          sourceUrl: theme.sourceUrl,
          sentences: levelData.sentences
        };
      }

      console.log(
        `[${cfg.key}/${theme.key}] 生成成功: ${multi.normal.title} / ${multi.normal.titleJa}`
      );
    }
  }

  if (opts.dryRun) {
    console.log("=== DRY RUN 出力結果 ===");
    console.log(JSON.stringify({ schemaVersion: 2, date: targetDate, generatedAt, articles: articlesMap }, null, 2));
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
