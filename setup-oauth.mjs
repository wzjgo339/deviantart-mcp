#!/usr/bin/env node
/**
 * DeviantArt OAuth2 授权设置工具 (PKCE)
 *
 * 通过浏览器完成 OAuth2 PKCE 授权，获取 refresh_token
 * 使用用户授权 token 替代 client_credentials，以获得更完整的 API 访问权限
 *
 * 注意: demo app (client_id 67089) 不支持 mature_content scope，
 *       如需访问 R18 内容，需自行注册 DeviantArt App 并在设置中启用 mature_content scope。
 *
 * 用法:
 *   node setup-oauth.mjs
 *   HTTPS_PROXY=http://127.0.0.1:7890 node setup-oauth.mjs
 */
import fs from "fs";
import http from "http";
import path from "path";
import crypto from "crypto";
import { execSync } from "child_process";
import { ProxyAgent, setGlobalDispatcher } from "undici";

const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "";
if (proxyUrl) setGlobalDispatcher(new ProxyAgent(proxyUrl));

const CLIENT_ID = process.env.DEVIANTART_CLIENT_ID;
const CLIENT_SECRET = process.env.DEVIANTART_CLIENT_SECRET;

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error("需要设置 DEVIANTART_CLIENT_ID 和 DEVIANTART_CLIENT_SECRET 环境变量");
  process.exit(1);
}

const SCOPES = "browse collection user";

// ─── PKCE 工具 ────────────────────────────────────────────────

function generateCodeVerifier() {
  // 生成 64 字节随机数 → base64url (≈86 字符)
  return crypto.randomBytes(64)
    .toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function generateCodeChallenge(verifier) {
  const hash = crypto.createHash("sha256").update(verifier).digest();
  return hash.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ─── 工具函数 ──────────────────────────────────────────────────

function saveToken(data) {
  const dir = path.dirname(process.argv[1]);
  const tokenFile = path.join(dir, ".token_cache.json");
  const now = Date.now();
  const cache = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: now + (data.expires_in || 3600) * 1000,
    scope: data.scope || "",
  };
  fs.writeFileSync(tokenFile, JSON.stringify(cache, null, 2));
  return tokenFile;
}

async function exchangeCode(code, redirectUri, codeVerifier) {
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  }).toString();

  let res;
  try {
    res = await fetch("https://www.deviantart.com/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch (err) {
    throw new Error(`Token exchange 网络请求失败: ${err.cause?.code || err.message}`);
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Token exchange failed: HTTP ${res.status} ${text}`);
  }
  return res.json();
}

function openBrowser(url) {
  try {
    const platform = process.platform;
    if (platform === "win32") {
      execSync(`start "" "${url}"`, { timeout: 5000, shell: true });
    } else if (platform === "darwin") {
      execSync(`open "${url}"`, { timeout: 5000 });
    } else {
      execSync(`xdg-open "${url}"`, { timeout: 5000 });
    }
    return true;
  } catch {
    return false;
  }
}

function buildAuthUrl(redirectUri) {
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallenge(codeVerifier);

  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    scope: SCOPES,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  return {
    url: `https://www.deviantart.com/oauth2/authorize?${params.toString()}`,
    codeVerifier,
  };
}

// ─── 授权流程 ──────────────────────────────────────────────────

async function getToken() {
  const REDIRECT_PORT = parseInt(process.env.DEVIANTART_REDIRECT_PORT || "23445", 10);
  const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}`;
  const { url: authUrl, codeVerifier } = buildAuthUrl(REDIRECT_URI);

  console.log(`\n模式: 自动 (本地回调服务器 :${REDIRECT_PORT})`);
  console.log(`Redirect URI: ${REDIRECT_URI}\n`);

  const codePromise = new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, REDIRECT_URI);
      const code = url.searchParams.get("code");
      const err = url.searchParams.get("error");

      if (err) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<h1>授权失败</h1><p>错误: ${err}</p>`);
        server.close();
        reject(new Error(`OAuth2 error: ${err}`));
        return;
      }
      if (code) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<h1>✓ 授权成功!</h1><p>请关闭此页面返回终端。</p>");
        server.close();
        resolve(code);
      } else {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<h1>缺少授权码</h1>");
      }
    });

    server.listen(REDIRECT_PORT, () => {
      console.log(`  → 本地回调服务器已启动: http://localhost:${REDIRECT_PORT}`);
    });
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        reject(new Error(`端口 ${REDIRECT_PORT} 被占用`));
      } else {
        reject(err);
      }
    });
    setTimeout(() => { server.close(); reject(new Error("超时")); }, 10 * 60 * 1000);
  });

  printStep1(authUrl);

  const code = await codePromise;
  const tokenData = await exchangeCode(code, REDIRECT_URI, codeVerifier);
  return tokenData;
}

// ─── 公共输出 ──────────────────────────────────────────────────

function printStep1(authUrl) {
  console.log(`\n步骤 1: 在浏览器中打开以下链接:\n`);
  console.log(`  ${authUrl}\n`);
  console.log(`步骤 2: 登录 DeviantArt 并点击 "Accept" 授权。\n`);

  if (openBrowser(authUrl)) {
    console.log("  ✓ 浏览器已自动打开\n");
  } else {
    console.log("  (请手动复制链接到浏览器中打开)\n");
  }
}

function printResult(tokenData, tokenFile) {
  console.log(`\n✓ 授权成功!`);
  console.log(`  Refresh token 已保存到: ${tokenFile}`);

  if (tokenData.scope) {
    const hasMature = tokenData.scope.includes("mature_content");
    console.log(`  Token scopes: ${tokenData.scope}`);
    console.log(`  支持 R18 内容: ${hasMature ? "✓ 是" : "✗ 否"}`);
  }

  console.log(`\n如需在 .mcp.json 中配置环境变量:`);
  console.log(`  "DEVIANTART_REFRESH_TOKEN": "${tokenData.refresh_token}"`);
  console.log(`\n现在重启 Claude Code 或执行 /mcp restart deviantart 即可。\n`);
}

// ─── 主流程 ──────────────────────────────────────────────────

async function main() {
  console.log(`
╔══════════════════════════════════════════════════════════╗
║           DeviantArt OAuth2 授权设置工具                ║
╚══════════════════════════════════════════════════════════╝

  客户端 ID: ${CLIENT_ID}
  Scope:     ${SCOPES}
  协议:      PKCE (S256)
`);

  const tokenData = await getToken();

  if (!tokenData.refresh_token) {
    console.error("错误: 未收到 refresh_token。完整响应:");
    console.error(JSON.stringify(tokenData, null, 2));
    process.exit(1);
  }

  const tokenFile = saveToken(tokenData);
  printResult(tokenData, tokenFile);
}

main().catch((err) => {
  console.error(`\n错误: ${err.message}`);
  process.exit(1);
});
