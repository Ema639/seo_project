# SEO Product Description Generator

NestJS service that generates SEO content for e-commerce products via a Flowise LLM chatflow, returning results as a Server-Sent Events stream.

## Architecture

```
Client → POST /api/generate-seo → SeoController → SeoService → Flowise Prediction API (SSE)
                                                                       ↓
                                               StructuredOutputParser (JSON schema)
                                                                       ↓
                                               LLMChain → ChatOpenAI (gpt-4o-mini)
```

### Output schema

```ts
{
  title: string;           // 50-60 chars, primary keyword upfront
  meta_description: string; // 150-160 chars, includes CTA
  h1: string;              // different wording from title
  description: string;     // 2-3 paragraphs, benefits-first
  bullets: string[];       // exactly 5 items, action-verb/adjective lead
}
```

## Setup

### 1. Import the Flowise chatflow

1. Start Flowise (`npx flowise start`)
2. Go to **Chatflows → Import** and upload `flowise/seo-chatflow.json`
3. Add your OpenAI credential in the ChatOpenAI node
4. Save & deploy the chatflow
5. Copy the chatflow ID from the URL bar

### 2. Configure environment

```bash
cp .env.example .env
# fill in FLOWISE_CHATFLOW_ID and optionally FLOWISE_API_KEY
```

### 3. Install & run

```bash
npm install
npm run start:dev   # development with watch
npm run build && npm start   # production
```

## API

### `POST /api/generate-seo`

**Request body**

```json
{
  "product_name": "Sony WH-1000XM5",
  "category": "Headphones",
  "keywords": "wireless headphones, noise cancelling, 30hr battery"
}
```

`keywords` also accepts an array: `["wireless", "noise cancelling"]`.

**Response** – `Content-Type: text/event-stream`

The endpoint streams three event types:

| Event     | `data` field             | When                                  |
|-----------|--------------------------|---------------------------------------|
| `token`   | raw LLM token (string)   | During generation (streamed)          |
| `result`  | JSON string of SeoResult | After successful generation           |
| `error`   | error message string     | On timeout / empty response / bad JSON|

**Example SSE output**

```
event: token
data: {

event: token
data:   "title": "Sony WH-1000XM5…

...

event: result
data: {"title":"Sony WH-1000XM5 Wireless Headphones – 30hr Battery","meta_description":"…","h1":"…","description":"…","bullets":["…","…","…","…","…"]}
```

**curl example**

```bash
curl -N -X POST http://localhost:3000/api/generate-seo \
  -H "Content-Type: application/json" \
  -d '{"product_name":"Sony WH-1000XM5","category":"Headphones","keywords":"wireless, noise cancelling, 30hr battery"}'
```

## Error handling

| Scenario           | Behaviour                                                |
|--------------------|----------------------------------------------------------|
| Flowise unreachable| `event: error` with connection message, stream closes    |
| HTTP error from Flowise | `event: error` with status + body, stream closes  |
| Timeout (default 30s) | `AbortController` fires, `event: error`, stream closes |
| Empty LLM response | `event: error` with empty-response message               |
| Invalid JSON output | Two-pass extraction (direct parse → regex `{…}` block), then `event: error` if both fail |

## Design decisions

**Why `gpt-4o-mini` at temperature 0.3?**
Low temperature (0.1–0.4) maximises output consistency for structured JSON generation while leaving enough variance for natural-sounding copy. `gpt-4o-mini` provides a good cost/quality trade-off for e-commerce SEO tasks.

**Why `StructuredOutputParser` over raw JSON mode?**
Flowise's `StructuredOutputParser` injects `format_instructions` into the prompt automatically and supports `autofixParser: true`, which retries with an error description if the first parse fails — eliminating a class of edge cases in a single config flag.

**Why SSE over WebSockets?**
SSE is unidirectional, works over plain HTTP/1.1, and is natively supported by browsers and `curl`. No upgrade handshake is needed, making it simpler to proxy and monitor.

**Why `undici` for HTTP?**
Node's built-in `fetch` (backed by `undici`) supports streaming response bodies via async iteration (`for await … of res.body`), enabling true zero-copy chunk forwarding without buffering the entire LLM response in memory. `axios` would require `responseType: 'stream'` and manual piping.

**Chunk reset timeout strategy**
The `AbortController` timer is cleared and not re-armed on each received chunk. This means the timeout is a *first-byte* / *connection* timeout, not an idle timeout — intentional, because LLM streaming naturally has irregular inter-chunk gaps.
