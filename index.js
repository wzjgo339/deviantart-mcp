#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { XMLParser } from "fast-xml-parser";
import { ProxyAgent, setGlobalDispatcher } from "undici";
import fs from "fs";
import path from "path";

// Proxy support
const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "";
if (proxyUrl) setGlobalDispatcher(new ProxyAgent(proxyUrl));

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
const CLIENT_ID = process.env.DEVIANTART_CLIENT_ID;
const CLIENT_SECRET = process.env.DEVIANTART_CLIENT_SECRET;
if (!CLIENT_ID || !CLIENT_SECRET) {
  throw new Error("Missing DEVIANTART_CLIENT_ID or DEVIANTART_CLIENT_SECRET environment variables");
}
const TOKEN_FILE = path.join(import.meta.dirname, ".token_cache.json");

// ─── OAuth2 Token Manager ───────────────────────────────────────────────

let tokenCache = null;

function loadTokenCache() {
  if (tokenCache) return tokenCache;
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      tokenCache = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf-8"));
    }
  } catch {}
  if (!tokenCache && process.env.DEVIANTART_REFRESH_TOKEN) {
    tokenCache = { refresh_token: process.env.DEVIANTART_REFRESH_TOKEN };
  }
  return tokenCache;
}

function saveTokenCache() {
  if (tokenCache) {
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(tokenCache, null, 2));
  }
}

function hasRefreshToken() {
  const cache = loadTokenCache();
  return !!(cache?.refresh_token);
}

async function getAccessToken() {
  const cache = loadTokenCache();
  const now = Date.now();

  // Use cached access token if still valid (with 60s buffer)
  if (cache?.access_token && cache?.expires_at && now < cache.expires_at - 60000) {
    return cache.access_token;
  }

  // Prefer refresh_token flow, fall back to client_credentials
  if (cache?.refresh_token) {
    const res = await fetch("https://www.deviantart.com/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: "refresh_token",
        refresh_token: cache.refresh_token,
      }).toString(),
    });

    if (res.ok) {
      const data = await res.json();
      cache.access_token = data.access_token;
      cache.expires_at = now + (data.expires_in || 3600) * 1000;
      if (data.refresh_token) cache.refresh_token = data.refresh_token;
      saveTokenCache();
      return cache.access_token;
    }
  }

  // Fallback: client_credentials grant (no refresh_token needed)
  const res = await fetch("https://www.deviantart.com/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: "client_credentials",
    }).toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Auth failed: HTTP ${res.status} ${text}`);
  }

  const data = await res.json();
  if (cache) {
    cache.access_token = data.access_token;
    cache.expires_at = now + (data.expires_in || 3600) * 1000;
  }
  return data.access_token;
}

async function apiGet(path, params = {}) {
  const token = await getAccessToken();
  const url = new URL(path, "https://www.deviantart.com");
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}`, "User-Agent": USER_AGENT },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`API ${path} failed: HTTP ${res.status} ${text}`);
  }
  return res.json();
}

// ─── RSS (search fallback) ──────────────────────────────────────────────

const RSS_URL = "https://backend.deviantart.com/rss.xml";
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  isArray: () => false,
});

async function rssSearch(query, limit = 50, offset = 0) {
  const url = `${RSS_URL}?q=${encodeURIComponent(query)}&type=deviation&offset=${offset}`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`RSS fetch failed: HTTP ${res.status}`);
  const xml = await res.text();
  const parsed = xmlParser.parse(xml);
  let items = parsed?.rss?.channel?.item;
  if (!items) return [];
  if (!Array.isArray(items)) items = [items];
  return items.slice(0, limit).map(item => ({
    title: item.title || "",
    url: item.link || item.guid || "",
    image_url: item["media:content"]?.["@_url"] || "",
    thumbnail_url: item["media:thumbnail"]?.["@_url"] || "",
    published: item.pubDate || "",
  }));
}

// ─── API-based Gallery ──────────────────────────────────────────────────

async function fetchUserGalleryApi(username, limit = 50, offset = 0) {
  const pageSize = Math.min(limit || 50, 24);
  const data = await apiGet("/api/v1/oauth2/gallery/all", {
    username,
    limit: pageSize,
    offset,
    mature_content: true,
  });
  return (data.results || []).map(item => ({
    deviationid: item.deviationid,
    title: item.title || "",
    url: item.url || "",
    is_mature: item.is_mature || false,
    is_downloadable: item.is_downloadable || false,
    image_url: item.content?.src || item.thumbs?.[0]?.src || "",
    thumbnail_url: item.thumbs?.[0]?.src || "",
    video_src: item.videos?.[0]?.src || "",
    published: item.published_time || "",
    author: item.author?.username || username,
  }));
}

async function fetchAllDeviationsApi(username, limit = 0) {
  const items = [];
  const seen = new Set();
  let offset = 0;
  const pageSize = 24;

  while (true) {
    const page = await fetchUserGalleryApi(username, pageSize, offset);
    if (page.length === 0) break;

    for (const item of page) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      items.push(item);
      if (limit > 0 && items.length >= limit) return items;
    }

    if (page.length < pageSize) break;
    offset += pageSize;
    await new Promise(r => setTimeout(r, 2000)); // avoid rate limit
  }

  return items;
}

// ─── API-based Deviation Detail ─────────────────────────────────────────

function extractDeviationId(url) {
  // Try UUID format first
  const uuidMatch = url.match(/[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/i);
  if (uuidMatch) return uuidMatch[0];
  // Fallback: numeric ID at end of URL
  const numMatch = url.match(/(\d+)\/?$/);
  return numMatch ? numMatch[1] : "";
}

async function fetchDeviationDetailApi(deviationUrl) {
  const devId = extractDeviationId(deviationUrl);
  if (!devId) throw new Error("Could not extract deviation ID from URL: " + deviationUrl);

  // Get basic info
  const detail = await apiGet(`/api/v1/oauth2/deviation/${devId}`);

  let imageUrl = detail.content?.src || detail.thumbs?.[0]?.src || "";
  let videoUrl = detail.videos?.[0]?.src || "";
  const isMature = detail.is_mature || false;
  const isDownloadable = detail.is_downloadable || false;

  // Get original download URL if available
  let downloadUrl = "";
  let downloadSize = 0;
  if (isDownloadable) {
    try {
      const dl = await apiGet(`/api/v1/oauth2/deviation/download/${devId}`);
      downloadUrl = dl.src || "";
      downloadSize = dl.filesize || 0;
    } catch {}
  }

  // For images: prefer download URL > content.src
  const bestImageUrl = downloadUrl || imageUrl;

  if (videoUrl) {
    return {
      type: "video",
      video_url: videoUrl,
      image_url: imageUrl,
      title: detail.title || "",
      page_url: deviationUrl,
      is_mature: isMature,
    };
  }

  return {
    type: "image",
    image_url: bestImageUrl,
    title: detail.title || "",
    page_url: deviationUrl,
    is_mature: isMature,
    is_downloadable: isDownloadable,
    download_url: downloadUrl || undefined,
    download_filesize: downloadSize || undefined,
    original_width: detail.content?.width || undefined,
    original_height: detail.content?.height || undefined,
  };
}

// ─── Downloads ──────────────────────────────────────────────────────────

async function downloadImage(imageUrl, outputPath, referer = "") {
  const headers = { "User-Agent": USER_AGENT };
  if (referer) headers["Referer"] = referer;
  const res = await fetch(imageUrl, { headers });
  if (!res.ok) throw new Error(`Image download failed: HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const ct = res.headers.get("content-type") || "";
  const ext = ct.includes("png") ? ".png" : ct.includes("gif") ? ".gif" : ct.includes("webp") ? ".webp" : ".jpg";
  const fp = outputPath + ext;
  fs.writeFileSync(fp, buffer);
  return { file: fp, size: buffer.length };
}

async function downloadVideo(videoUrl, outputPath, referer = "") {
  const headers = { "User-Agent": USER_AGENT };
  if (referer) headers["Referer"] = referer;
  const res = await fetch(videoUrl, { headers });
  if (!res.ok) throw new Error(`Video download failed: HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const fp = `${outputPath}.mp4`;
  fs.writeFileSync(fp, buffer);
  return { file: fp, size: buffer.length };
}

function sanitizeFilename(name) {
  return name.replace(/[<>:"/\\|?*.]/g, "_").replace(/\s+/g, "_").slice(0, 100);
}

// ─── MCP Server ─────────────────────────────────────────────────────────

const server = new Server(
  { name: "deviantart-mcp", version: "2.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "get_user_gallery",
      description: "获取 DeviantArt 指定用户的全部作品列表。通过 OAuth2 API 实现分页。",
      inputSchema: {
        type: "object",
        properties: {
          username: { type: "string", description: "DeviantArt 用户名" },
          limit:    { type: "number", description: "本次获取数量，默认 50，最大 24" },
          offset:   { type: "number", description: "分页偏移量，默认 0" },
        },
        required: ["username"],
      },
    },
    {
      name: "get_deviation_detail",
      description: "获取 DeviantArt 单张作品的详细信息（图片返回原图 URL，视频返回 mp4 链接）",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "作品页面完整 URL" },
        },
        required: ["url"],
      },
    },
    {
      name: "download_user_images",
      description: "下载指定 DeviantArt 用户的所有作品（图片和视频）到本地文件夹",
      inputSchema: {
        type: "object",
        properties: {
          username:   { type: "string", description: "DeviantArt 用户名" },
          limit:      { type: "number", description: "下载数量上限，默认 0=不限制" },
          offset:     { type: "number", description: "跳过前 N 个作品" },
          output_dir: { type: "string", description: "保存目录（默认 ./downloads/deviantart/{username}）" },
        },
        required: ["username"],
      },
    },
    {
      name: "search_deviations",
      description: "按关键词搜索 DeviantArt 上的作品（通过 RSS）",
      inputSchema: {
        type: "object",
        properties: {
          keywords: { type: "string", description: "搜索关键词" },
          limit:    { type: "number", description: "获取数量，默认 30" },
          offset:   { type: "number", description: "分页偏移量" },
        },
        required: ["keywords"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (name === "get_user_gallery") {
    const items = await fetchUserGalleryApi(args.username, args.limit || 50, args.offset || 0);
    const output = { count: items.length, items };
    if (!hasRefreshToken()) {
      output._warning = "当前使用 client_credentials 模式，无法访问 R18/mature 内容。如需下载 R18 作品，请运行 node setup-oauth.mjs 完成 OAuth2 授权。";
    }
    return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }] };
  }

  if (name === "get_deviation_detail") {
    const info = await fetchDeviationDetailApi(args.url);
    return { content: [{ type: "text", text: JSON.stringify(info, null, 2) }] };
  }

  if (name === "search_deviations") {
    const items = await rssSearch(`${args.keywords} sort:popular`, args.limit || 30, args.offset || 0);
    return { content: [{ type: "text", text: JSON.stringify({ count: items.length, items }, null, 2) }] };
  }

  if (name === "download_user_images") {
    const { username, limit = 0, offset = 0, output_dir } = args;
    const outDir = output_dir || path.join(process.cwd(), "downloads", "deviantart", username);
    fs.mkdirSync(outDir, { recursive: true });

    let items = await fetchAllDeviationsApi(username, limit);
    if (offset > 0) items = items.slice(offset);
    const results = [];

    // Use deviation detail API to get the best (original) image URL for each item
    // This gives us the download_url (full resolution) instead of the gallery preview
    async function getBestImageUrl(item) {
      if (!item.deviationid) return item.image_url;
      try {
        const detail = await apiGet(`/api/v1/oauth2/deviation/${item.deviationid}`);
        const imageUrl = detail.content?.src || item.image_url;
        let downloadUrl = "";
        if (detail.is_downloadable) {
          try {
            const dl = await apiGet(`/api/v1/oauth2/deviation/download/${item.deviationid}`);
            downloadUrl = dl.src || "";
          } catch {}
        }
        return downloadUrl || imageUrl;
      } catch {
        return item.image_url;
      }
    }

    // Download with limited concurrency (3 at a time)
    const CONCURRENCY = 3;
    for (let i = 0; i < items.length; i += CONCURRENCY) {
      const batch = items.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(batch.map(async (item, batchIdx) => {
        try {
          const idx = offset + i + batchIdx + 1;
          const name = `${idx}_${sanitizeFilename(item.title)}`;

          if (item.video_src) {
            const saved = await downloadVideo(item.video_src, path.join(outDir, name), item.url);
            return { title: item.title, file: saved.file, size: saved.size, status: "ok", type: "video" };
          }

          // Get best image URL via detail API
          const bestUrl = await getBestImageUrl(item);
          if (bestUrl) {
            const saved = await downloadImage(bestUrl, path.join(outDir, name), item.url);
            return { title: item.title, file: saved.file, size: saved.size, status: "ok" };
          }

          return { title: item.title, status: "skipped", reason: "no image URL" };
        } catch (err) {
          return { title: item.title, status: "error", error: err.message };
        }
      }));
      results.push(...batchResults);
    }

    const output = {
      username,
      output_dir: outDir,
      total: items.length,
      downloaded: results.filter(r => r.status === "ok").length,
      results,
    };

    // Warn if using client_credentials (no R18 access)
    if (!hasRefreshToken()) {
      output._warning = "当前使用 client_credentials 模式，无法访问 R18/mature 内容。如需下载 R18 作品，请运行 node setup-oauth.mjs 完成 OAuth2 授权。";
    }

    return {
      content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
});

// ─── Startup ──────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
