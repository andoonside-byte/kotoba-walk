import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "kotoba-walk-speech-coach",
		compatibilityDate: "2026-11-29",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		env: {
			GEMINI_API_KEY: bindings.secret(),
			GEMINI_MODEL: bindings.text("gemini-3.5-flash-lite"),
			ALLOWED_ORIGINS: bindings.text("https://andoonside-byte.github.io"),
		},
		observability: {
			enabled: true,
			logs: {
				enabled: true,
				headSamplingRate: 1,
			},
			traces: {
				enabled: true,
				headSamplingRate: 1,
			},
		},
	},
});
