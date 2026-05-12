export interface SeoResult {
  title: string;
  meta_description: string;
  h1: string;
  description: string;
  bullets: string[];
}

/** SSE event types emitted by POST /api/generate-seo */
export type SseEventType = 'token' | 'result' | 'error';

export interface SseEvent {
  event: SseEventType;
  data: string;
}
