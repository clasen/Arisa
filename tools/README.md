# Tools

This is the official Arisa tool catalog. Each subdirectory is a self-contained tool that Arisa can install into `~/.arisa/tools/<tool-name>` and invoke. Tools communicate through a standard `tool.manifest.json` contract and expose a single `index.js` entry point.

## Catalog

Each entry describes one tool on its own terms. Category and tags come directly from the tool's `tool.manifest.json` metadata.

### [`arca-invoice`](./arca-invoice/)

Issue explicitly approved Argentine Factura C invoices for professional services in ARS, with durable submission tracking, uncertain-outcome reconciliation, and original-only PDF/QR exports in classic or modern layouts. Supports unidentified consumers only below the reviewed identification threshold.

- **Category:** `finance`
- **Tags:** `arca` · `afip` · `wsfe` · `invoice` · `monotributo` · `certificate` · `ledger` · `billing`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `application/pdf`, `text/csv`
- **Setup:** OpenSSL, taxpayer-owned certificate/private key, WSFE authorization, web-services point of sale, issuer data and current regulatory review; homologation recommended before production
- **Install footprint:** **Medium**, XML/PDF/QR dependencies and fiscal credential setup; no daemon
- **Safety:** Explicit draft approval required; no automatic issuance retries or scheduled invoices. Credentials and fiscal records stay in private chat state.

### [`audio-extractor`](./audio-extractor/)

Extract and normalize audio from video or audio media with ffmpeg.

- **Category:** `media`
- **Tags:** `audio` · `essential` · `extract` · `ffmpeg` · `normalize` · `preprocessing` · `video`
- **Accepts:** common audio and video formats
- **Produces:** `audio/wav`, `audio/mpeg`
- **Setup:** ffmpeg and ffprobe
- **Install footprint:** **Medium**, external binaries and no npm dependencies

### [`browser-session-bridge`](./browser-session-bridge/)

Receive explicitly shared, domain-scoped Chrome or Brave sessions through a temporary encrypted setup link and a revocable dedicated browser profile.

- **Category:** `web`
- **Tags:** `browser` · `chrome` · `brave` · `cookies` · `extension` · `session` · `playwright` · `authentication`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `application/zip`
- **Setup:** public bridge endpoint and the Chrome/Brave extension
- **Runtime:** global on-demand daemon
- **Install footprint:** **High**, Playwright browser dependency, public endpoint, extension installation, and a daemon

### [`campaign-draft-runner`](./campaign-draft-runner/)

Run profile-driven outreach batches that expand bounded creative discovery after repeated unchanged cycles, avoid recently used queries and exhausted sources, verify domains, research coverage, and create Gmail drafts. It never sends mail.

- **Category:** `communication`
- **Tags:** `campaign` · `contacts` · `creative-discovery` · `discovery` · `drafts` · `gmail` · `lightpanda` · `polling` · `outreach` · `pr` · `research` · `personalization` · `configurable`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** Lightpanda is used for public-web discovery and personalization; Gmail authorization is configured in `gmail-workspace`
- **Tool dependencies:** `pr-campaign@^0.1.0`, `gmail-workspace@^0.1.0`, `lightpanda-browser@^0.10.0`
- **Install footprint:** **Medium**, two tool dependencies and Gmail setup

### [`change-plan-runner`](./change-plan-runner/)

Orchestrate one owner-approved workspace plan as sequential, resumable agent batches with evidence gates and optional Git verification.

- **Category:** `developer`
- **Tags:** `architecture` · `automation` · `batch` · `change-plan` · `migration` · `no-git` · `orchestration` · `tool-creation` · `workspace`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** none; Git is optional
- **Install footprint:** **Low**, no npm dependencies and no required external binaries

### [`context-vault`](./context-vault/)

Store, search, update, and forget chat-scoped user context and preferences with hybrid multilingual semantic and lexical recall plus prior Pi session fallback.

- **Category:** `memory`
- **Tags:** `chat-scoped` · `contacts` · `context` · `essential` · `memory` · `multilingual` · `preferences` · `recall` · `remember` · `semantic-search` · `session-search`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `text/plain`, `application/json`
- **Setup:** none
- **Install footprint:** **High**, local embedding model, native SQLite dependency, and chat-scoped daemon

### [`creator-scout`](./creator-scout/)

Search CreatorScout for YouTube and Twitch creators covering exact comparable games, with bounded public business-email discovery after title matching.

- **Category:** `marketing`
- **Tags:** `contacts` · `creators` · `email` · `exact-match` · `games` · `provenance` · `twitch` · `youtube`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** CreatorScout account email; optional `gmail-workspace` for magic-link authentication
- **Install footprint:** **High**, Playwright browser dependency, external account, and interactive authentication

### [`file-document`](./file-document/)

Return an existing local file as a document artifact.

- **Category:** `artifact`
- **Tags:** `artifact` · `delivery` · `document` · `essential` · `file` · `local-file`
- **Accepts:** `text/plain`
- **Produces:** `text/markdown`, `text/plain`, `application/octet-stream`
- **Setup:** none
- **Install footprint:** **Low**, no npm dependencies

### [`git-deploy-watch`](./git-deploy-watch/)

Watch an owner-approved public Git branch and queue guarded, agent-driven deployments. The checker only reads revisions; the approved workflow owns build, verification and rollback.

- **Category:** `deployment`
- **Tags:** `git` · `watch` · `polling` · `deploy` · `static` · `github`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** public repository URL, branch, domain, owner-approved workflow and verified deployed revision; Git and `flock` must be available (Linux or compatible environment)
- **Install footprint:** **Low**, no npm dependencies or daemon; project build and deployment requirements are separate

### [`github-ops`](./github-ops/)

Check GitHub token and repository access or star a repository through the GitHub API without exposing credentials.

- **Category:** `developer`
- **Tags:** `github` · `git` · `repo` · `deployment` · `source`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** `GITHUB_TOKEN`; optional `DEFAULT_REPO`
- **Install footprint:** **Low**, no npm dependencies

### [`gmail-workspace`](./gmail-workspace/)

Read, search, send, and manage Gmail through Google Workspace CLI with OAuth or API credentials, including lease-based secretary monitoring and deterministic escalation after repeated corrective replies. Browser cookies are not accepted.

- **Category:** `communication`
- **Tags:** `email` · `essential` · `gmail` · `inbox` · `polling` · `secretary` · `send` · `workspace`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `text/plain`, `application/json`
- **Setup:** Google Workspace OAuth or API credentials
- **Install footprint:** **Medium**, one npm dependency and interactive OAuth setup

### [`image-transform`](./image-transform/)

Apply ordered, deterministic image operations in one artifact pipe: crop, resize, rotate, flip, tonal adjustment, grayscale, blur, sharpen, and format conversion.

- **Category:** `image`
- **Tags:** `adjust` · `convert` · `crop` · `flip` · `image` · `resize` · `rotate` · `transform` · `zoom`
- **Accepts:** `image/jpeg`, `image/png`, `image/webp`
- **Produces:** `image/jpeg`, `image/png`, `image/webp`
- **Setup:** `ffmpeg` available on the host
- **Install footprint:** **Low**, no npm dependencies

### [`lightpanda-browser`](./lightpanda-browser/)

Search the public web through bounded hedged providers, then open, inspect, capture, and adaptively interact with JavaScript-rendered pages through ephemeral or temporary chat-scoped Lightpanda sessions, including deterministic safe recipes and resource-limit diagnostics.

- **Category:** `web`
- **Tags:** `adaptive` · `automation` · `browser` · `browse` · `capture` · `daemon` · `headless` · `interaction` · `javascript` · `lightpanda` · `lightweight` · `mcp` · `navigation` · `page` · `public-web` · `recipe` · `render` · `replay` · `research` · `screenshot` · `search` · `semantic` · `session` · `web`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `text/plain`, `application/json`, `image/png`
- **Setup:** run `npm run install-browser` with `ARISA_PACKAGE_DIR` set, or configure an absolute `LIGHTPANDA_BINARY`
- **Runtime:** chat-scoped auto-start daemon; browser sessions remain temporary and bounded
- **Install footprint:** **Medium**, verified external Lightpanda binary download and a chat-scoped daemon, with no npm dependencies

### [`markdown-pdf`](./markdown-pdf/)

Convert Markdown to PDF with support for headings, emphasis, links, code, blockquotes, lists, tables, images, rules, and footnotes.

- **Category:** `document`
- **Tags:** `artifact` · `document` · `export` · `markdown` · `pdf` · `render`
- **Accepts:** `text/markdown`, `text/plain`, `application/json`
- **Produces:** `application/pdf`
- **Setup:** none
- **Install footprint:** **Medium**, four npm dependencies

### [`magnific-mcp`](./magnific-mcp/)

Generate and upscale images directly through Magnific MCP, with interruption-safe completion monitoring and duplicate-safe artifact delivery.

- **Category:** `image`
- **Tags:** `artifact` · `generate` · `image` · `magnific` · `mcp` · `nano-banana` · `reactive` · `upscale`
- **Accepts:** `image/jpeg`, `image/png`, `image/webp`, `application/json`, `text/plain`
- **Produces:** images, `application/json`, `text/plain`
- **Setup:** authenticated Magnific profile in `mcp-client`
- **Tool dependencies:** `mcp-client@^0.2.0`
- **Install footprint:** **Medium**, one tool dependency and a remote Magnific account

### [`mcp-client`](./mcp-client/)

Connect to allowlisted remote MCP servers over Streamable HTTP with chat-scoped profiles, OAuth device authorization, encrypted credentials, and bounded result handling.

- **Category:** `integration`
- **Tags:** `client` · `integration` · `mcp` · `oauth` · `remote-tools` · `streamable-http`
- **Accepts:** text, JSON, images, PDF, and binary artifacts
- **Produces:** `application/json`, `text/plain`, images, and binary artifacts
- **Setup:** a public HTTPS MCP endpoint; OAuth when required by the server
- **Install footprint:** **Medium**, one npm dependency and optional OAuth authorization

### [`official-tool-sync`](./official-tool-sync/)

Compare installed official tools with the catalog and safely apply non-conflicting updates while preserving configuration and local additions.

- **Category:** `developer`
- **Tags:** `catalog` · `compare` · `developer` · `essential` · `official` · `sync` · `tools` · `update` · `upgrade`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** none
- **Tool dependencies:** `trash@^1.0.0`
- **Install footprint:** **Low**, one low-footprint tool dependency and no npm dependencies

### [`openai-transcribe`](./openai-transcribe/)

Transcribe audio files and video audio tracks through the OpenAI audio transcription API.

- **Category:** `transcription`
- **Tags:** `audio` · `essential` · `normalization` · `openai` · `speech-to-text` · `transcribe` · `video`
- **Accepts:** common audio and video formats
- **Produces:** `text/plain`
- **Setup:** `OPENAI_API_KEY`
- **Install footprint:** **Low**, no npm dependencies

### [`openai-tts`](./openai-tts/)

Convert text into OGG/Opus speech audio through the OpenAI speech API.

- **Category:** `speech`
- **Tags:** `audio` · `openai` · `speech` · `text-to-speech` · `tts` · `voice`
- **Accepts:** `text/plain`
- **Produces:** `audio/ogg`
- **Setup:** `OPENAI_API_KEY`
- **Install footprint:** **Low**, no npm dependencies

### [`pr-campaign`](./pr-campaign/)

Manage personalized PR outreach with contact history, email validation, DNS checks, drafts, daily caps, bounces, commercial offers, and follow-up eligibility.

- **Category:** `communication`
- **Tags:** `campaign` · `contacts` · `deliverability` · `email` · `follow-up` · `outreach` · `pr` · `press` · `verification`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** `gmail-workspace` for Gmail draft and send actions
- **Install footprint:** **Medium**, Gmail setup and no npm dependencies

### [`process-retrospective`](./process-retrospective/)

Run periodic evidence-based process reviews, rotate analytical focus after a bounded number of passes, stay silent when operations look healthy, and propose improvements without applying them automatically.

- **Category:** `operations`
- **Tags:** `analysis` · `continuous-improvement` · `evaluation` · `operations` · `reflection` · `retrospective` · `scheduler`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** none
- **Install footprint:** **Low**, no npm dependencies

### [`roster-sites`](./roster-sites/)

Manage and publish small HTTPS sites through a global RosterServer daemon.

- **Category:** `deployment`
- **Tags:** `deployment` · `domain` · `essential` · `hosting` · `https` · `publish` · `roster` · `site`
- **Accepts:** `text/html`, `text/plain`, `application/json`
- **Produces:** `application/json`
- **Setup:** public VPS, DNS, and ports 80 and 443 for Let's Encrypt
- **Runtime:** global auto-start daemon
- **Install footprint:** **Medium**, two npm dependencies and a server daemon

### [`schedule-agent-task`](./schedule-agent-task/)

Schedule one-shot or recurring Pi Agent tasks through Arisa's async task queue.

- **Category:** `scheduler`
- **Tags:** `agent-task` · `async` · `essential` · `polling` · `reminder` · `schedule` · `task`
- **Accepts:** `text/plain`
- **Produces:** `application/json`
- **Setup:** none
- **Install footprint:** **Low**, no npm dependencies

### [`signaling-server`](./signaling-server/)

Run a standalone WebRTC signaling service with public in-memory rooms.

- **Category:** `realtime`
- **Tags:** `daemon` · `rooms` · `server` · `signaling` · `webrtc` · `websocket`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`
- **Setup:** a public WebSocket endpoint
- **Runtime:** global auto-start daemon
- **Install footprint:** **Medium**, one npm dependency and a daemon

### [`site-builder`](./site-builder/)

Generate or audit landing-page, portfolio, and static-site briefs with bundled frontend design guidance.

- **Category:** `site`
- **Tags:** `audit` · `brief` · `design` · `frontend` · `html` · `landing-page` · `site-generator`
- **Accepts:** `text/plain`, `text/markdown`, `application/json`
- **Produces:** `text/html`, `text/markdown`, `application/json`
- **Setup:** none
- **Install footprint:** **Low**, no npm dependencies

### [`stop-slop-writer`](./stop-slop-writer/)

Load the complete stop-slop writing guidance as editorial context for drafting and review.

- **Category:** `writing`
- **Tags:** `anti-slop` · `editing` · `markdown` · `prose` · `review` · `style` · `writing`
- **Accepts:** `text/plain`, `text/markdown`, `application/json`
- **Produces:** `text/markdown`, `application/json`
- **Setup:** none
- **Install footprint:** **Low**, no npm dependencies

### [`telemetry-ledger`](./telemetry-ledger/)

Record chat-scoped operational metrics, summarize latency and counters, compare adjacent windows, and surface correlated regression hypotheses without claiming causality.

- **Category:** `operations`
- **Tags:** `analytics` · `compare` · `counter` · `latency` · `metrics` · `observability` · `regression` · `telemetry`
- **Accepts:** `application/json`, `text/plain`
- **Produces:** `application/json`, `text/plain`
- **Setup:** none
- **Install footprint:** **Low**, no npm dependencies

### [`tools-archive`](./tools-archive/)

Create a review-before-sharing ZIP of installed tool source while excluding local configuration, credentials, dependencies, browser sessions, caches, and runtime data.

- **Category:** `developer`
- **Tags:** `archive` · `backup` · `developer` · `source` · `tools` · `zip`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/zip`
- **Setup:** zip command
- **Install footprint:** **Medium**, external zip binary and no npm dependencies

### [`trash`](./trash/)

Move files and directories into chat-scoped recoverable trash, restore mistakes, and report retained storage safely.

- **Category:** `filesystem`
- **Tags:** `delete` · `essential` · `filesystem` · `recover` · `restore` · `safety` · `storage` · `trash` · `undo`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** none
- **Install footprint:** **Low**, no npm dependencies

### [`travel-companion`](./travel-companion/)

Organize chat-scoped trips, source-backed itineraries and guarded reminders. Optional public flight and weather checks support bounded proactive reviews; the tool never books or pays.

- **Category:** `travel`
- **Tags:** `trip` · `itinerary` · `flight` · `reminder` · `weather` · `document` · `whatsapp` · `telegram`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** explicit trip timezone and exact delivery destination; WhatsApp delivery requires a separately configured `whatsapp-web` tool
- **Install footprint:** **Low**, no npm dependencies or daemon; optional WhatsApp setup is separate

### [`turn-server`](./turn-server/)

Run a coturn TURN relay for WebRTC fallback connectivity.

- **Category:** `realtime`
- **Tags:** `coturn` · `daemon` · `networking` · `relay` · `server` · `turn` · `webrtc`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`
- **Setup:** coturn and public UDP/TCP port 3478
- **Runtime:** global auto-start daemon
- **Install footprint:** **High**, external server binary and daemon

### [`url-to-markdown`](./url-to-markdown/)

Fetch a URL as readable Markdown and return it as a document artifact.

- **Category:** `web`
- **Tags:** `document` · `essential` · `fetch` · `markdown` · `readability` · `url` · `web`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `text/markdown`
- **Setup:** none
- **Install footprint:** **Low**, no npm dependencies

### [`video-analyze`](./video-analyze/)

Create a lightweight, evenly sampled video contact sheet and a JSON timing manifest. Audio transcription remains a separate pipe.

- **Category:** `media`
- **Tags:** `video` · `frames` · `contact-sheet` · `grid` · `ffmpeg` · `lightweight` · `analysis`
- **Accepts:** `video/*`
- **Produces:** `application/zip`
- **Setup:** ffmpeg and ffprobe
- **Install footprint:** **Medium**, external binaries and no npm dependencies

### [`video-downloader`](./video-downloader/)

Download videos from YouTube, TikTok, Instagram, Facebook, X/Twitter, and other sites supported by yt-dlp.

- **Category:** `media`
- **Tags:** `download` · `instagram` · `media` · `tiktok` · `twitter` · `video` · `youtube` · `yt-dlp`
- **Accepts:** `text/plain`
- **Produces:** `video/mp4`
- **Setup:** yt-dlp and ffprobe
- **Install footprint:** **Medium**, external binaries and no npm dependencies

### [`web-browser`](./web-browser/)

Search the web and open pages as readable text.

- **Category:** `web`
- **Tags:** `browse` · `essential` · `page` · `readability` · `research` · `search` · `web`
- **Accepts:** `text/plain`
- **Produces:** `text/plain`
- **Setup:** none
- **Install footprint:** **Low**, no npm dependencies

### [`web-pentest-auditor`](./web-pentest-auditor/)

Perform non-destructive security audits of authorized web targets, including headers, CORS, public API routes, auth behavior, source maps, and client-side clues.

- **Category:** `security`
- **Tags:** `audit` · `authorized` · `cors` · `headers` · `non-destructive` · `pentest` · `security` · `web`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `text/markdown`, `application/json`
- **Setup:** explicit authorization for the target
- **Install footprint:** **Low**, no npm dependencies

### [`whatsapp-web`](./whatsapp-web/)

Use isolated per-chat WhatsApp Web sessions to log in, send messages, and receive or process replies. A dedicated auxiliary number is recommended because browser automation can trigger Meta restrictions.

- **Category:** `communication`
- **Tags:** `contacts` · `daemon` · `essential` · `inbox` · `messaging` · `send` · `watch` · `whatsapp`
- **Accepts:** `text/plain`, `image/*`, `video/*`, `audio/*`, `application/pdf`
- **Produces:** `text/plain`, `application/json`
- **Setup:** Chrome or Chromium and WhatsApp login
- **Runtime:** chat-scoped on-demand daemon
- **Install footprint:** **High**, three npm dependencies, browser, and interactive login

### [`whispermix-transcribe`](./whispermix-transcribe/)

Transcribe audio locally with WhisperMix while a persistent daemon keeps the model warm.

- **Category:** `transcription`
- **Tags:** `audio` · `daemon` · `local` · `normalization` · `speech-to-text` · `transcribe` · `whisper`
- **Accepts:** `audio/ogg`, `audio/mpeg`, `audio/wav`, `audio/mp4`
- **Produces:** `text/plain`
- **Setup:** local WhisperMix installation and model
- **Runtime:** global on-demand daemon
- **Install footprint:** **High**, one npm dependency, local model, and daemon

### [`x-campaign-runner`](./x-campaign-runner/)

Run profile-driven organic X outreach. It discovers evidence-backed candidates, excludes prior recipients, checks DM availability, personalizes one message, and persists one tamper-resistant approval at a time.

- **Category:** `social`
- **Tags:** `x` · `twitter` · `dm` · `campaign` · `discovery` · `outreach` · `personalization` · `dedupe` · `research`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `application/json`, `text/plain`
- **Setup:** web research and an X/Twitter session
- **Tool dependencies:** `x-dm@^0.2.0`
- **Install footprint:** **High**, one browser-backed tool dependency and approval workflow

### [`x-dm`](./x-dm/)

Manage X/Twitter outreach, follows, account profile changes, and explicitly confirmed posts with account pinning and post-change verification.

- **Category:** `social`
- **Tags:** `x` · `twitter` · `dm` · `message` · `outreach` · `campaign` · `playwright` · `cookies` · `social` · `profile` · `bio` · `post`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `text/plain`, `application/json`
- **Setup:** X/Twitter session cookies and Chromium
- **Install footprint:** **High**, one npm dependency and a persistent browser session

### [`x-reader`](./x-reader/)

Read recent public posts through the official X API without browser automation or session cookies.

- **Category:** `social`
- **Tags:** `api` · `posts` · `reader` · `social` · `twitter` · `x`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `text/plain`, `application/json`
- **Setup:** `X_BEARER_TOKEN`
- **Install footprint:** **Low**, no npm dependencies

### [`x-session-reader`](./x-session-reader/)

Read posts and bookmarks visible through a user-provided X/Twitter web session without bypassing login or anti-bot controls.

- **Category:** `social`
- **Tags:** `browser` · `cookies` · `playwright` · `bookmarks` · `download` · `export` · `posts` · `reader` · `session` · `social` · `twitter` · `x`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `text/plain`, `application/json`, `text/markdown`, `text/csv`
- **Setup:** X/Twitter session cookies and Chromium
- **Install footprint:** **High**, one npm dependency and a browser session

### [`youtube-transcript`](./youtube-transcript/)

Download YouTube subtitles with yt-dlp and return a plain-text or Markdown transcript.

- **Category:** `transcription`
- **Tags:** `youtube` · `transcript` · `subtitles` · `captions` · `yt-dlp` · `cookies` · `video`
- **Accepts:** `text/plain`, `application/json`
- **Produces:** `text/plain`, `text/markdown`
- **Setup:** yt-dlp; optional chat-scoped YouTube cookies
- **Install footprint:** **Medium**, external yt-dlp binary and no npm dependencies

**Install footprint guides autonomy.** Low-footprint tools can be installed and used within the same request without asking the user first. Medium and High-footprint tools require confirmation because they add external binaries, heavier dependency trees, daemons, or interactive setup. A missing secret follows the normal missing-config flow and does not by itself require installation approval.

Tools that execute deterministic logic over skill content must vendor the required skill assets inside the tool package. `skillHints` remains advisory metadata for the agent and registry; it must not be the only runtime source for tool behavior.

## Installing a tool

Tools are installed by copying the tool directory into `~/.arisa/tools/<tool-name>` and running `pnpm install` or `npm install` inside it. Catalog tools resolve Arisa core helpers at runtime through the `ARISA_PACKAGE_DIR` environment variable that Arisa provides when invoking tools.

## Tool-to-Arisa IPC

Tools use local IPC when they need to call back into Arisa. Arisa does not discover or mount tool-provided web routes in core.

If a tool needs a web UI or HTTP endpoint, the tool should run its own server, usually from a daemon built with Arisa's shared daemon runtime. That server handles requests internally and uses IPC to access Arisa capabilities or run another registered tool.

Example IPC client usage from a tool:

```js
import path from "node:path";
import { pathToFileURL } from "node:url";

const importCore = (relativePath) => import(pathToFileURL(path.join(process.env.ARISA_PACKAGE_DIR, "src", relativePath)).href);
const { createArisaClient } = await importCore("core/tools/ipc-client.js");

const arisa = createArisaClient({ toolName: "example-tool", chatId });
await arisa.artifacts.createText({ text: "hello" });
```

Tool-owned web servers can use `tools.run` for request/response interactions without adding core HTTP routes or proxies:

```js
const result = await arisa.tools.run({
  name: "strudel-agent",
  text: prompt,
  args: {
    bpm,
    tags,
    currentCode
  }
}, { timeoutMs: 120_000 });
```

The IPC client supports explicit capabilities only: tools, artifacts, tasks, agent events, and runtime paths. Chat-scoped calls require `chatId`.

## Tool contract

Every tool must have:

- **`tool.manifest.json`**: name, description, entry point, accepted input/output MIME types, config schema, category, and `keywords` used as discovery tags. A resource-intensive tool may also declare `execution.resourceClass` and a positive integer `execution.weight`; Arisa then applies the shared weighted capacity for that class while leaving undeclared lightweight tools unconstrained. Use a separate class for an orchestrator and its nested leaf tools to avoid holding the capacity that a dependency needs. `execution.deduplicateConcurrent: true` is an explicit opt-in for joining exact same-chat requests only while the first execution remains active.
- **`index.js`**: the executable entry point. It must handle `--help` and `run --request-file <json>`.
- **`config.js`**: default config values merged with user-supplied secrets at runtime.
- **`package.json`**: isolated dependencies. Tools run in their own `node_modules`.

## Adding a tool

1. Create a new directory under `tools/`.
2. Add `tool.manifest.json` with at minimum `name`, `description`, `entry`, `input`, `output`, and `configSchema`. Add `category` and `keywords` so capability discovery can classify the tool.
3. Implement `index.js` following the `toolOk` and `toolError` result contract.
4. Add `config.js` with generic defaults. Keep user credentials empty.
5. Run `pnpm install` or `npm install` inside the tool directory.
