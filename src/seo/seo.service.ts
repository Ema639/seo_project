import { Injectable, Logger } from '@nestjs/common';
import { Response } from 'express';
import { fetch, type Response as UndiciResponse } from 'undici';
import { GenerateSeoDto } from './dto/generate-seo.dto';
import { SeoResult, SseEvent } from './interfaces/seo-result.interface';

/**
 * Flowise SSE line shapes:
 *   data: {"event":"token","data":"..."}
 *   data: {"event":"end","data":"<full text>"}
 *   data: [DONE]
 */
interface FlowiseSseLine {
  event: 'token' | 'end' | 'metadata' | 'start' | string;
  data: string;
}

@Injectable()
export class SeoService {
  private readonly logger = new Logger(SeoService.name);

  private readonly flowiseBaseUrl: string;
  private readonly chatflowId: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;

  constructor() {
    this.flowiseBaseUrl = process.env.FLOWISE_BASE_URL ?? 'http://localhost:3001';
    this.chatflowId = process.env.FLOWISE_CHATFLOW_ID ?? '';
    this.apiKey = process.env.FLOWISE_API_KEY;
    this.timeoutMs = Number(process.env.FLOWISE_TIMEOUT_MS ?? 30_000);

    if (!this.chatflowId) {
      this.logger.warn('FLOWISE_CHATFLOW_ID is not set – requests will fail');
    }
  }

  /**
   * Stream SEO generation from Flowise and forward SSE events to the client.
   *
   * Protocol (each line sent to client):
   *   event: token\ndata: <raw LLM token>\n\n   – forwarded while LLM streams
   *   event: result\ndata: <JSON SeoResult>\n\n   – parsed & validated result
   *   event: error\ndata: <message>\n\n           – on any failure
   */
  async streamSeoGeneration(dto: GenerateSeoDto, res: Response): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);

    let flowiseRes: UndiciResponse;

    try {
      flowiseRes = await this.callFlowisePrediction(dto, controller.signal);
    } catch (err) {
      clearTimeout(timer);
      const message =
        err instanceof Error && err.name === 'AbortError'
          ? `Flowise request timed out after ${this.timeoutMs}ms`
          : `Flowise unreachable: ${String(err)}`;
      this.logger.error(message);
      this.sendSseEvent(res, { event: 'error', data: message });
      res.end();
      return;
    }

    if (!flowiseRes.ok) {
      clearTimeout(timer);
      const body = await flowiseRes.text().catch(() => '');
      const message = `Flowise returned HTTP ${flowiseRes.status}: ${body}`;
      this.logger.error(message);
      this.sendSseEvent(res, { event: 'error', data: message });
      res.end();
      return;
    }

    let accumulated = '';

    try {
      for await (const chunk of flowiseRes.body!) {
        // Reset the timeout on each received chunk so we don't cut off slow models
        clearTimeout(timer);

        const text = Buffer.from(chunk as Buffer).toString('utf-8');

        // Each SSE payload may contain multiple lines separated by \n\n
        for (const rawLine of text.split('\n')) {
          const line = rawLine.trim();
          if (!line || line === 'data: [DONE]') continue;
          if (!line.startsWith('data:')) continue;

          const jsonPart = line.slice('data:'.length).trim();

          let parsed: FlowiseSseLine | null = null;
          try {
            parsed = JSON.parse(jsonPart) as FlowiseSseLine;
          } catch {
            // Flowise occasionally sends non-JSON lines (e.g. keep-alives) – ignore them
            continue;
          }

          if (parsed.event === 'token' && parsed.data) {
            accumulated += parsed.data;
            this.sendSseEvent(res, { event: 'token', data: parsed.data });
          } else if (parsed.event === 'end') {
            // 'end' carries the complete response in parsed.data
            if (parsed.data) accumulated = parsed.data;
          }
        }
      }
    } catch (err) {
      clearTimeout(timer);
      const message =
        err instanceof Error && err.name === 'AbortError'
          ? `Stream timed out after ${this.timeoutMs}ms`
          : `Stream error: ${String(err)}`;
      this.logger.error(message);
      this.sendSseEvent(res, { event: 'error', data: message });
      res.end();
      return;
    }

    clearTimeout(timer);

    if (!accumulated.trim()) {
      const message = 'LLM returned an empty response';
      this.logger.warn(message);
      this.sendSseEvent(res, { event: 'error', data: message });
      res.end();
      return;
    }

    const result = this.parseSeoResult(accumulated);
    if (!result) {
      const message = 'LLM output could not be parsed as valid SEO JSON';
      this.logger.error(`${message}. Raw output: ${accumulated}`);
      this.sendSseEvent(res, { event: 'error', data: message });
      res.end();
      return;
    }

    this.sendSseEvent(res, { event: 'result', data: JSON.stringify(result) });
    res.end();
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private async callFlowisePrediction(
    dto: GenerateSeoDto,
    signal: AbortSignal,
  ): Promise<UndiciResponse> {
    const url = `${this.flowiseBaseUrl}/api/v1/prediction/${this.chatflowId}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    return fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        question: dto.product_name,
        streaming: true,
        overrideConfig: {
          promptValues: {
            product_name: dto.product_name,
            category: dto.category,
            keywords: dto.keywords,
          },
        },
      }),
      signal,
    });
  }

  /**
   * Try to extract a valid SeoResult object from the LLM output.
   *
   * Strategy:
   *   1. Attempt direct JSON.parse on the trimmed string.
   *   2. If that fails, look for the first {...} block (LLMs sometimes wrap JSON in prose).
   *   3. Validate that all required fields are present.
   */
  private parseSeoResult(raw: string): SeoResult | null {
    const candidates: string[] = [raw.trim()];

    // Extract first {...} block if the raw string is not pure JSON
    const match = raw.match(/\{[\s\S]*\}/);
    if (match && match[0] !== raw.trim()) {
      candidates.push(match[0]);
    }

    for (const candidate of candidates) {
      try {
        const obj = JSON.parse(candidate) as Record<string, unknown>;
        if (this.isSeoResult(obj)) return obj;
      } catch {
        // try next candidate
      }
    }

    return null;
  }

  private isSeoResult(obj: Record<string, unknown>): obj is SeoResult {
    return (
      typeof obj.title === 'string' &&
      typeof obj.meta_description === 'string' &&
      typeof obj.h1 === 'string' &&
      typeof obj.description === 'string' &&
      Array.isArray(obj.bullets) &&
      (obj.bullets as unknown[]).every((b) => typeof b === 'string')
    );
  }

  private sendSseEvent(res: Response, event: SseEvent): void {
    res.write(`event: ${event.event}\ndata: ${event.data}\n\n`);
  }
}
