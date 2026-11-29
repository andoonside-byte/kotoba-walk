import { SELF } from "cloudflare:test";
import { expect, it } from "vite-plus/test";

it("ヘルスチェックエンドポイントが正常応答する", async () => {
	const response = await SELF.fetch("https://example.com/health");
	expect(response.status).toBe(200);
	const body = (await response.json()) as { ok: boolean; service: string };
	expect(body.ok).toBe(true);
	expect(body.service).toBe("kotoba-walk-speech-coach");
});

it("許可されていないオリジンからのPOSTを403で拒否する", async () => {
	const response = await SELF.fetch("https://example.com/api/evaluate-speech", {
		method: "POST",
		headers: {
			Origin: "https://evil.example.com",
		},
	});
	expect(response.status).toBe(403);
});

it("許可オリジンのプリフライトリクエストに204とCORSヘッダを返す", async () => {
	const response = await SELF.fetch("https://example.com/api/evaluate-speech", {
		method: "OPTIONS",
		headers: {
			Origin: "https://andoonside-byte.github.io",
		},
	});
	expect(response.status).toBe(204);
	expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
		"https://andoonside-byte.github.io",
	);
	expect(response.headers.get("Access-Control-Allow-Headers")).toContain(
		"X-Family-Passcode",
	);
});
