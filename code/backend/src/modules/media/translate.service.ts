import { createHash } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { AppConfig } from "../../config/app-config.js";
import { CacheService } from "../../infrastructure/cache/cache.service.js";

const DEEPL_CACHE_TTL_SECONDS = 60 * 60 * 24 * 365;
/** When DeepL is configured, fallback translations expire sooner so DeepL can replace them after quota resets. */
const FALLBACK_CACHE_TTL_SECONDS = 60 * 60 * 24 * 7;
/** Pause DeepL requests after HTTP 456 (quota exceeded) instead of hammering the API and logs. */
const DEEPL_QUOTA_COOLDOWN_MS = 60 * 60 * 1000;
const TEXT_TIMEOUT_MS = 25_000;
/** A search query waits on this at most; past it, the search goes on in Russian only. */
const QUERY_TIMEOUT_MS = 2_500;

class DeepLQuotaError extends Error {
  constructor() {
    super("DeepL responded with 456 (quota exceeded)");
  }
}

/** Hybrid translator: DeepL first (cached for a year), falling back to LibreTranslate when DeepL is unavailable or out of quota. */
@Injectable()
export class TranslateService {
  private readonly logger = new Logger(TranslateService.name);
  private deeplCooldownUntil = 0;
  private readonly inFlight = new Map<string, Promise<string | null>>();

  constructor(
    private readonly config: AppConfig,
    private readonly cache: CacheService,
  ) {}

  /** Without any provider, or when all providers fail, the original text is returned with `translated: false`. */
  async translateToRussian(text: string, options?: { cacheOnly?: boolean }): Promise<{ text: string; translated: boolean }> {
    const { deeplApiKey, libreTranslateUrl } = this.config.sources;
    if (!text.trim() || (!deeplApiKey && !libreTranslateUrl)) return { text, translated: false };

    const hash = createHash("sha256").update(text).digest("hex");
    const translated = await this.translateWithFallback({
      deeplKey: `deepl:ru:${hash}`,
      libreKey: `libretranslate:ru:${hash}`,
      text,
      sourceLang: "en",
      targetLang: "RU",
      timeoutMs: TEXT_TIMEOUT_MS,
      errorLabel: "Translation failed, showing the original text",
      cacheOnly: options?.cacheOnly ?? false,
    });
    return translated ? { text: translated, translated: true } : { text, translated: false };
  }

  /**
   * Like `translateToRussian`, but never blocks the HTTP response on slow self-hosted LibreTranslate.
   * Returns cached translations immediately; when a fallback translation is needed on a cache miss,
   * starts it in the background and returns the original text with `pending: true`.
   */
  async translateToRussianNonBlocking(
    text: string,
    options?: { cacheOnly?: boolean },
  ): Promise<{ text: string; translated: boolean; pending?: boolean }> {
    const { deeplApiKey, libreTranslateUrl } = this.config.sources;
    if (!text.trim() || (!deeplApiKey && !libreTranslateUrl)) return { text, translated: false };

    const hash = createHash("sha256").update(text).digest("hex");
    const deeplKey = `deepl:ru:${hash}`;
    const libreKey = `libretranslate:ru:${hash}`;
    const cacheOnly = options?.cacheOnly ?? false;

    if (deeplApiKey) {
      const cached = await this.cache.peek<string>([deeplKey]);
      const existing = cached.get(deeplKey);
      if (existing) return { text: existing, translated: true };

      if (!cacheOnly && Date.now() >= this.deeplCooldownUntil) {
        try {
          const result = await this.cache.remember(deeplKey, DEEPL_CACHE_TTL_SECONDS, () =>
            this.askDeepL({ text: [text], target_lang: "RU" }, TEXT_TIMEOUT_MS),
          );
          return { text: result, translated: true };
        } catch (error) {
          if (error instanceof DeepLQuotaError) {
            this.deeplCooldownUntil = Date.now() + DEEPL_QUOTA_COOLDOWN_MS;
            this.logger.warn(
              libreTranslateUrl
                ? "DeepL quota exceeded (456), pausing DeepL for 1h and falling back to LibreTranslate"
                : "DeepL quota exceeded (456), pausing DeepL for 1h",
            );
          } else {
            this.logger.error(`Translation failed, showing the original text: ${String(error)}`);
          }
        }
      }
    }

    if (!libreTranslateUrl) return { text, translated: false };

    const cachedLibre = await this.cache.peek<string>([libreKey]);
    const existingLibre = cachedLibre.get(libreKey);
    if (existingLibre) return { text: existingLibre, translated: true };

    if (cacheOnly) return { text, translated: false };

    const ttl = deeplApiKey ? FALLBACK_CACHE_TTL_SECONDS : DEEPL_CACHE_TTL_SECONDS;
    if (!this.inFlight.has(libreKey)) {
      const job = this.cache
        .remember(libreKey, ttl, () => this.askLibreTranslate(text, "en", "ru", TEXT_TIMEOUT_MS))
        .catch((error) => {
          this.logger.error(`LibreTranslate failed — Translation failed, showing the original text: ${String(error)}`);
          return null;
        })
        .finally(() => {
          this.inFlight.delete(libreKey);
        });
      this.inFlight.set(libreKey, job);
    }

    return { text, translated: false, pending: true };
  }

  /**
   * Translate a short Russian search query to English for catalogs that only know English names
   * ("киберпанк" → "cyberpunk"). Cached per query; null without a provider or when translation fails.
   */
  async translateQueryToEnglish(query: string, options?: { cacheOnly?: boolean }): Promise<string | null> {
    const text = query.trim().toLowerCase();
    const { deeplApiKey, libreTranslateUrl } = this.config.sources;
    if (!text || (!deeplApiKey && !libreTranslateUrl)) return null;

    const translated = await this.translateWithFallback({
      deeplKey: `deepl:query:en:${text}`,
      libreKey: `libretranslate:query:en:${text}`,
      text,
      sourceLang: "ru",
      targetLang: "EN-US",
      timeoutMs: QUERY_TIMEOUT_MS,
      errorLabel: "Query translation failed, searching games in Russian only",
      cacheOnly: options?.cacheOnly ?? false,
    });
    return translated ? translated.trim() : null;
  }

  private async translateWithFallback(params: {
    deeplKey: string;
    libreKey: string;
    text: string;
    sourceLang: "en" | "ru";
    targetLang: "RU" | "EN-US";
    timeoutMs: number;
    errorLabel: string;
    cacheOnly: boolean;
  }): Promise<string | null> {
    const { deeplApiKey, libreTranslateUrl } = this.config.sources;

    if (deeplApiKey) {
      const cached = await this.cache.peek<string>([params.deeplKey]);
      const existing = cached.get(params.deeplKey);
      if (existing) return existing;

      if (!params.cacheOnly && Date.now() >= this.deeplCooldownUntil) {
        try {
          const result = await this.cache.remember(params.deeplKey, DEEPL_CACHE_TTL_SECONDS, () =>
            this.askDeepL(
              {
                text: [params.text],
                ...(params.sourceLang === "ru" ? { source_lang: "RU" } : {}),
                target_lang: params.targetLang,
              },
              params.timeoutMs,
            ),
          );
          return result;
        } catch (error) {
          if (error instanceof DeepLQuotaError) {
            this.deeplCooldownUntil = Date.now() + DEEPL_QUOTA_COOLDOWN_MS;
            this.logger.warn(
              libreTranslateUrl
                ? "DeepL quota exceeded (456), pausing DeepL for 1h and falling back to LibreTranslate"
                : "DeepL quota exceeded (456), pausing DeepL for 1h",
            );
          } else {
            this.logger.error(`${params.errorLabel}: ${String(error)}`);
          }
        }
      }
    }

    if (!libreTranslateUrl) return null;

    if (params.cacheOnly) {
      const cached = await this.cache.peek<string>([params.libreKey]);
      return cached.get(params.libreKey) ?? null;
    }

    const ttl = deeplApiKey ? FALLBACK_CACHE_TTL_SECONDS : DEEPL_CACHE_TTL_SECONDS;
    const target = params.targetLang === "RU" ? "ru" : "en";
    try {
      return await this.cache.remember(params.libreKey, ttl, () =>
        this.askLibreTranslate(params.text, params.sourceLang, target, params.timeoutMs),
      );
    } catch (error) {
      this.logger.error(`LibreTranslate failed — ${params.errorLabel}: ${String(error)}`);
      return null;
    }
  }

  private async askDeepL(body: { text: string[]; source_lang?: string; target_lang: string }, timeoutMs: number): Promise<string> {
    const { deeplApiKey } = this.config.sources;
    // Free-plan keys end with ":fx" and must use the separate free host.
    const base = deeplApiKey.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";
    const response = await fetch(`${base}/v2/translate`, {
      ...this.config.viaProxy,
      method: "POST",
      headers: { Authorization: `DeepL-Auth-Key ${deeplApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 456) throw new DeepLQuotaError();
    if (!response.ok) throw new Error(`DeepL responded with ${response.status}`);
    const data = (await response.json()) as { translations: { text: string }[] };
    const result = data.translations[0]?.text;
    if (!result?.trim()) throw new Error("DeepL returned no translation");
    return result;
  }

  /** Self-hosted LibreTranslate runs locally or on the same host, so it never uses APP_OUTBOUND_PROXY. */
  private async askLibreTranslate(text: string, source: "en" | "ru", target: "en" | "ru", timeoutMs: number): Promise<string> {
    const { libreTranslateUrl, libreTranslateApiKey } = this.config.sources;
    const response = await fetch(`${libreTranslateUrl}/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        q: text,
        source,
        target,
        format: "text",
        ...(libreTranslateApiKey ? { api_key: libreTranslateApiKey } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`LibreTranslate responded with ${response.status}`);
    const data = (await response.json()) as { translatedText?: string };
    const result = data.translatedText;
    if (!result?.trim()) throw new Error("LibreTranslate returned no translation");
    return result;
  }
}
