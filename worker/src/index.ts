import { env } from "cloudflare:workers";

function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	const chunkSize = 0x8000;
	let binary = "";
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const chunk = bytes.subarray(i, i + chunkSize);
		binary += String.fromCharCode(...chunk);
	}
	return btoa(binary);
}

const MAX_REQUEST_BYTES = 2_600_000;
const MAX_AUDIO_BYTES = 2_000_000;
const MIN_AUDIO_BYTES = 500;
const MAX_TARGET_TEXT_LEN = 500;

interface EvaluationResult {
	overallScore: number;
	fluencyScore: number;
	linkingScore: number;
	pronunciationScore: number;
	heardSummary: string;
	goodPoints: string[];
	linkingNote: string;
	advice: string;
}

const LANG_COACHING_FOCUS: Record<string, { label: string; focus: string }> = {
	en: {
		label: "英語",
		focus:
			"単語同士のリンキング（音の連結）、弱形・強勢のメリハリ、不自然な途切れのなさ、文全体のリズムとイントネーション",
	},
	fr: {
		label: "フランス語",
		focus:
			"リエゾン（liaison）、アンシェヌマン（enchaînement）、エリジオン、鼻母音、語末子音の扱い、単語をぶつ切りにしない滑らかなフレーズ感と抑揚",
	},
	es: {
		label: "スペイン語",
		focus:
			"母音の明瞭さ、アクセント位置の正確さ、単語間のシナルファ（母音の連結）、R/RRの発音、文全体の自然なテンポと滑らかさ",
	},
};

const GEMINI_RESPONSE_SCHEMA = {
	type: "OBJECT",
	properties: {
		overallScore: { type: "INTEGER" },
		fluencyScore: { type: "INTEGER" },
		linkingScore: { type: "INTEGER" },
		pronunciationScore: { type: "INTEGER" },
		heardSummary: { type: "STRING" },
		goodPoints: {
			type: "ARRAY",
			items: { type: "STRING" },
		},
		linkingNote: { type: "STRING" },
		advice: { type: "STRING" },
	},
	required: [
		"overallScore",
		"fluencyScore",
		"linkingScore",
		"pronunciationScore",
		"heardSummary",
		"goodPoints",
		"linkingNote",
		"advice",
	],
};

function isAllowedOrigin(origin: string | null): boolean {
	if (!origin) return false;
	const configured = (env.ALLOWED_ORIGINS || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (configured.includes(origin)) return true;
	// ローカル開発・動作確認用のみ localhost / 127.0.0.1 を許可
	return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

function buildCorsHeaders(origin: string | null): Record<string, string> {
	const headers: Record<string, string> = {
		"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type, X-Family-Passcode",
		"Access-Control-Max-Age": "86400",
		Vary: "Origin",
	};
	if (origin && isAllowedOrigin(origin)) {
		headers["Access-Control-Allow-Origin"] = origin;
	}
	return headers;
}

/**
 * Web Crypto SHA-256 を用いた定数時間比較（タイミング攻撃耐性あり）
 */
async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
	const encoder = new TextEncoder();
	const [hashA, hashB] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(a)),
		crypto.subtle.digest("SHA-256", encoder.encode(b)),
	]);
	const bytesA = new Uint8Array(hashA);
	const bytesB = new Uint8Array(hashB);
	let diff = 0;
	for (let i = 0; i < bytesA.length; i++) {
		diff |= bytesA[i] ^ bytesB[i];
	}
	return diff === 0;
}

function getConfiguredPasscode(): string {
	const raw = (env as unknown as Record<string, string | undefined>).FAMILY_PASSCODE;
	return typeof raw === "string" ? raw.trim() : "";
}

class GeminiApiError extends Error {
	status: number;
	constructor(message: string, status: number) {
		super(message);
		this.name = "GeminiApiError";
		this.status = status;
	}
}

function jsonResponse(
	body: unknown,
	status: number,
	origin: string | null,
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			...buildCorsHeaders(origin),
		},
	});
}

function normalizeAudioMimeType(rawType: string): string | null {
	const base = rawType.split(";")[0].trim().toLowerCase();
	const allowed = new Set([
		"audio/mp4",
		"audio/m4a",
		"audio/x-m4a",
		"audio/webm",
		"audio/ogg",
		"audio/wav",
		"audio/mpeg",
		"audio/aac",
	]);
	if (!allowed.has(base)) return null;
	if (base === "audio/m4a" || base === "audio/x-m4a") return "audio/mp4";
	return base;
}

function clampScore(value: unknown): number {
	const n = Number(value);
	if (!Number.isFinite(n)) return 0;
	return Math.max(0, Math.min(100, Math.round(n)));
}

function buildCoachPrompt(
	targetText: string,
	lang: string,
	cefr: string,
): string {
	const meta = LANG_COACHING_FOCUS[lang] || LANG_COACHING_FOCUS.en;
	return [
		"あなたは親しみやすく的確な語学発音コーチです。",
		"添付された学習者の音読音声を実際に聴き、お手本テキストと照らし合わせて「文全体の滑らかさ・音のつながり・発音」を評価してください。",
		"",
		`【対象言語】${meta.label} (${lang})${cefr ? ` / 目安レベル: CEFR ${cefr}` : ""}`,
		`【お手本テキスト】${targetText}`,
		`【特に注目して聴くポイント】${meta.focus}`,
		"",
		"【採点・コメントのルール】",
		"1. 音声が無音・雑音のみ・明らかに別の言葉の場合は、スコアを低く（0〜20点）し、advice に「うまく聞き取れませんでした。静かな場所でマイクに近づいてもう一度読んでみてください」と優しく案内してください。",
		"2. overallScore（総合）、fluencyScore（文全体の滑らかさ・リズム）、linkingScore（音のつながり・リエゾン／リンキング）、pronunciationScore（各音の明瞭さ）をそれぞれ 0〜100 の整数で採点してください。",
		"3. heardSummary には、お手本テキストで勝手に補完・修正せず、学習者が実際に発音して聞こえた通りの対象言語の単語を正確に文字起こししてください（聞き取れない場合は空文字）。",
		"4. goodPoints には、良かった点を日本語で 1〜2 個、具体的かつ温かく挙げてください。",
		"5. linkingNote には、お手本テキストの中で特に意識すべき音のつながり（フランス語ならリエゾン・アンシェヌマン箇所、英語ならリンキング箇所、スペイン語なら母音の連結やアクセント箇所）を具体例付きで日本語1〜2文で解説してください。",
		"6. advice には、次にもう1回読むだけでぐっと滑らかになる具体的な改善ポイントを日本語1〜2文で伝えてください。",
	].join("\n");
}

async function evaluateWithGemini(params: {
	apiKey: string;
	model: string;
	audioBase64: string;
	mimeType: string;
	targetText: string;
	lang: string;
	cefr: string;
}): Promise<EvaluationResult> {
	const fallbackModels = Array.from(
		new Set([params.model, "gemini-3.5-flash-lite", "gemini-3.8-flash"].filter(Boolean)),
	);

	let lastErr: Error | null = null;

	for (const modelName of fallbackModels) {
		const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
			modelName,
		)}:generateContent`;

		const generationConfig: Record<string, unknown> = {
			temperature: 0.25,
			maxOutputTokens: 1024,
			responseMimeType: "application/json",
			responseSchema: GEMINI_RESPONSE_SCHEMA,
		};
		if (modelName.includes("3.8")) {
			generationConfig.thinkingConfig = { thinkingLevel: "low" };
		}

		const payload = {
			contents: [
				{
					role: "user",
					parts: [
						{
							text: buildCoachPrompt(params.targetText, params.lang, params.cefr),
						},
						{
							inlineData: {
								mimeType: params.mimeType,
								data: params.audioBase64,
							},
						},
					],
				},
			],
			generationConfig,
		};

		try {
			const res = await fetch(endpoint, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"x-goog-api-key": params.apiKey,
				},
				body: JSON.stringify(payload),
				signal: AbortSignal.timeout(15000),
			});

			if (res.ok) {
				const data = (await res.json()) as {
					candidates?: Array<{
						content?: { parts?: Array<{ text?: string }> };
					}>;
				};
				const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
				if (!rawText) {
					throw new Error(`Gemini API (${modelName}) did not contain JSON text`);
				}

				const parsed = JSON.parse(rawText) as Partial<EvaluationResult>;
				const goodPoints = Array.isArray(parsed.goodPoints)
					? parsed.goodPoints
							.map((s) => String(s || "").trim())
							.filter(Boolean)
							.slice(0, 3)
					: [];

				return {
					overallScore: clampScore(parsed.overallScore),
					fluencyScore: clampScore(parsed.fluencyScore),
					linkingScore: clampScore(parsed.linkingScore),
					pronunciationScore: clampScore(parsed.pronunciationScore),
					heardSummary: String(parsed.heardSummary || "").trim(),
					goodPoints,
					linkingNote: String(parsed.linkingNote || "").trim(),
					advice: String(parsed.advice || "").trim(),
				};
			}

			const errText = (await res.text()).slice(0, 300);
			lastErr = new GeminiApiError(
				`Gemini API (${modelName}) HTTP ${res.status}: ${errText}`,
				res.status,
			);
			console.log(
				JSON.stringify({
					event: "gemini_model_fallback",
					model: modelName,
					status: res.status,
				}),
			);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			lastErr = new GeminiApiError(`Gemini API (${modelName}) failed: ${msg}`, 502);
			console.log(
				JSON.stringify({
					event: "gemini_model_fallback",
					model: modelName,
					message: msg,
				}),
			);
		}
	}

	throw lastErr || new GeminiApiError("Gemini API evaluation failed", 502);
}

export default {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const origin = request.headers.get("Origin");

		// プリフライト（CORS）
		if (request.method === "OPTIONS") {
			if (!isAllowedOrigin(origin)) {
				return new Response("Forbidden", { status: 403 });
			}
			return new Response(null, {
				status: 204,
				headers: buildCorsHeaders(origin),
			});
		}

		// ヘルスチェック
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
			return jsonResponse(
				{
					ok: true,
					service: "kotoba-walk-speech-coach",
					configured: Boolean(env.GEMINI_API_KEY),
					passcodeRequired: Boolean(getConfiguredPasscode()),
				},
				200,
				origin,
			);
		}

		// 音声採点エンドポイント
		if (request.method === "POST" && url.pathname === "/api/evaluate-speech") {
			if (!isAllowedOrigin(origin)) {
				console.log(
					JSON.stringify({ event: "cors_rejected", origin: origin || "none" }),
				);
				return jsonResponse(
					{ error: "許可されていないアクセス元です。" },
					403,
					origin,
				);
			}

			// 家族用合言葉が設定されている場合は定数時間比較で照合
			const expectedPasscode = getConfiguredPasscode();
			if (expectedPasscode) {
				const providedPasscode = (
					request.headers.get("X-Family-Passcode") || ""
				).trim();
				const matched =
					providedPasscode.length > 0 &&
					(await timingSafeEqualString(providedPasscode, expectedPasscode));
				if (!matched) {
					console.log(JSON.stringify({ event: "passcode_rejected" }));
					return jsonResponse(
						{
							error: "家族用の合言葉が必要です。合言葉を入力してからもう一度お試しください。",
							code: "PASSCODE_REQUIRED",
						},
						401,
						origin,
					);
				}
			}

			const apiKey = (env.GEMINI_API_KEY || "").trim();
			if (!apiKey) {
				console.error(JSON.stringify({ event: "missing_gemini_api_key" }));
				return jsonResponse(
					{
						error:
							"AI発音コーチのAPIキーが未設定です。Cloudflare側で GEMINI_API_KEY を登録してください。",
					},
					503,
					origin,
				);
			}

			const contentLength = Number(request.headers.get("Content-Length") || "0");
			if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
				return jsonResponse(
					{ error: "音声データが大きすぎます（20秒以内で録音してください）。" },
					413,
					origin,
				);
			}

			try {
				const formData = await request.formData();
				const audioEntry = formData.get("audio");
				const targetText = String(formData.get("targetText") || "").trim();
				const lang = String(formData.get("lang") || "en").trim().toLowerCase();
				const cefr = String(formData.get("cefr") || "").trim().slice(0, 20);

				if (!(audioEntry instanceof File)) {
					return jsonResponse(
						{ error: "音声ファイルが見つかりません。" },
						400,
						origin,
					);
				}

				if (!targetText || targetText.length > MAX_TARGET_TEXT_LEN) {
					return jsonResponse(
						{ error: "お手本テキストが不正です。" },
						400,
						origin,
					);
				}

				if (!LANG_COACHING_FOCUS[lang]) {
					return jsonResponse(
						{ error: "未対応の言語コードです。" },
						400,
						origin,
					);
				}

				if (audioEntry.size < MIN_AUDIO_BYTES) {
					return jsonResponse(
						{ error: "録音が短すぎます。もう少しはっきり声を出して録音してみてください。" },
						400,
						origin,
					);
				}

				if (audioEntry.size > MAX_AUDIO_BYTES) {
					return jsonResponse(
						{ error: "音声サイズの上限（2MB）を超えました。1文ずつ短めに録音してください。" },
						413,
						origin,
					);
				}

				const mimeType =
					normalizeAudioMimeType(audioEntry.type || "") || "audio/mp4";
				const arrayBuffer = await audioEntry.arrayBuffer();
				const audioBase64 = arrayBufferToBase64(arrayBuffer);

				const model = (env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
				const startedAt = Date.now();
				const evaluation = await evaluateWithGemini({
					apiKey,
					model,
					audioBase64,
					mimeType,
					targetText,
					lang,
					cefr,
				});

				console.log(
					JSON.stringify({
						event: "speech_evaluated",
						lang,
						mimeType,
						audioBytes: audioEntry.size,
						overallScore: evaluation.overallScore,
						durationMs: Date.now() - startedAt,
					}),
				);

				return jsonResponse({ ok: true, result: evaluation }, 200, origin);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				const upstreamStatus = err instanceof GeminiApiError ? err.status : 502;
				console.error(
					JSON.stringify({
						event: "speech_evaluation_error",
						status: upstreamStatus,
						message: msg,
					}),
				);
				if (upstreamStatus === 429) {
					return jsonResponse(
						{
							error:
								"現在AI採点が混み合っています（利用上限）。1分ほど待ってから再度お試しください。",
							code: "RATE_LIMITED",
						},
						429,
						origin,
					);
				}
				return jsonResponse(
					{
						error:
							"AI採点の通信中にエラーが発生しました。少し待ってから再度お試しください。",
					},
					502,
					origin,
				);
			}
		}

		return jsonResponse({ error: "Not Found" }, 404, origin);
	},
} satisfies ExportedHandler;
