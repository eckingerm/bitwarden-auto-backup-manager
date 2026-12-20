import { t } from "./i18n.js";
// Minimal Google Drive client (OAuth2 loopback + PKCE, no extra dependencies).
// Uses the OAuth client built into the app (gdriveClient.js); advanced users may supply their own. Scope: drive.file
// (the app can only see files it created itself). The refresh token is kept in the OS keychain.
import { shell } from "electron";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import keytar from "keytar";
import { BUILTIN_CLIENT_ID, BUILTIN_CLIENT_SECRET } from "./gdriveClient.js";

const SERVICE = "BitwardenAutoBackupManager";
const ACCOUNT = "gdrive_refreshToken";
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const FOLDER_MIME = "application/vnd.google-apps.folder";

let access = { token: null, expires: 0 };
const folderCache = new Map();

const b64url = (buf) => buf.toString("base64url");

// Custom credentials (advanced) win; otherwise the OAuth client built into the app is used.
function resolveCreds(cfg = {}) {
    const id = cfg.clientId?.trim();
    const secret = cfg.clientSecret?.trim();
    return id && secret ? { clientId: id, clientSecret: secret } : { clientId: BUILTIN_CLIENT_ID, clientSecret: BUILTIN_CLIENT_SECRET };
}

// true if sign-in can work at all (built-in client present or custom credentials given)
function hasCreds(cfg = {}) {
    const c = resolveCreds(cfg);
    return !!(c.clientId && c.clientSecret);
}

async function getRefreshToken() {
    try {
        return (await keytar.getPassword(SERVICE, ACCOUNT)) || null;
    } catch {
        return null;
    }
}

async function isConnected() {
    return !!(await getRefreshToken());
}

async function tokenRequest(params) {
    const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(t("gdrive.oauthError", { error: json.error_description || json.error || res.status }));
    return json;
}

// Opens the browser for consent, waits for the redirect on 127.0.0.1 and stores the refresh token.
async function connect(cfg) {
    const { clientId, clientSecret } = resolveCreds(cfg);
    if (!clientId || !clientSecret) throw new Error(t("gdrive.needCreds"));

    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));

    const { code, redirectUri } = await new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
            const url = new URL(req.url, "http://127.0.0.1");
            if (url.pathname !== "/callback") {
                res.writeHead(404).end();
                return;
            }

            const ok = url.searchParams.get("state") === state && url.searchParams.get("code");
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(`<html><body style="font-family:sans-serif;text-align:center;margin-top:20vh"><h2>${ok ? t("gdrive.pageOk") : t("gdrive.pageFail")}</h2><p>${t("gdrive.pageClose")}</p></body></html>`);

            clearTimeout(timer);
            server.close();
            if (ok) resolve({ code: url.searchParams.get("code"), redirectUri: `http://127.0.0.1:${server.address()?.port ?? port}/callback` });
            else reject(new Error(url.searchParams.get("error") || t("gdrive.authFailedState")));
        });

        let port = 0;
        const timer = setTimeout(() => {
            server.close();
            reject(new Error(t("gdrive.timeout")));
        }, 3 * 60 * 1000);

        server.listen(0, "127.0.0.1", () => {
            port = server.address().port;
            const redirect = `http://127.0.0.1:${port}/callback`;
            const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
            auth.search = new URLSearchParams({
                client_id: clientId,
                redirect_uri: redirect,
                response_type: "code",
                scope: SCOPE,
                access_type: "offline",
                prompt: "consent",
                code_challenge: challenge,
                code_challenge_method: "S256",
                state,
            }).toString();
            shell.openExternal(auth.toString());
        });
    });

    const tokens = await tokenRequest({ client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirectUri });
    if (!tokens.refresh_token) throw new Error(t("gdrive.noRefresh"));

    await keytar.setPassword(SERVICE, ACCOUNT, tokens.refresh_token);
    access = { token: tokens.access_token, expires: Date.now() + (tokens.expires_in - 60) * 1000 };
    folderCache.clear();
    return true;
}

async function disconnect() {
    access = { token: null, expires: 0 };
    folderCache.clear();
    try {
        await keytar.deletePassword(SERVICE, ACCOUNT);
    } catch {
        // nothing stored
    }
    return true;
}

async function getAccessToken(cfg) {
    const { clientId, clientSecret } = resolveCreds(cfg);
    if (access.token && Date.now() < access.expires) return access.token;

    const refresh = await getRefreshToken();
    if (!refresh) throw new Error(t("gdrive.notConnected"));

    const tokens = await tokenRequest({ client_id: clientId, client_secret: clientSecret, refresh_token: refresh, grant_type: "refresh_token" });
    access = { token: tokens.access_token, expires: Date.now() + (tokens.expires_in - 60) * 1000 };
    return access.token;
}

async function api(cfg, url, options = {}) {
    const token = await getAccessToken(cfg);
    const res = await fetch(url, { ...options, headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) } });
    if (!res.ok) throw new Error(t("gdrive.apiError", { status: res.status, body: (await res.text()).slice(0, 200) }));
    return res.status === 204 ? null : res.json();
}

const q = (s) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

// Finds (or creates) a folder by name below `parent` ("root" = My Drive)
async function ensureFolder(cfg, name, parent = "root") {
    const key = `${parent}/${name}`;
    if (folderCache.has(key)) return folderCache.get(key);

    const list = await api(cfg, `https://www.googleapis.com/drive/v3/files?` + new URLSearchParams({ q: `name='${q(name)}' and mimeType='${FOLDER_MIME}' and '${parent}' in parents and trashed=false`, fields: "files(id)", pageSize: "1" }));
    let id = list.files?.[0]?.id;

    if (!id) {
        const created = await api(cfg, "https://www.googleapis.com/drive/v3/files?fields=id", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }),
        });
        id = created.id;
    }

    folderCache.set(key, id);
    return id;
}

// Uploads a local backup file into <folderName>/<subFolder>, replaces a same-named file, keeps only the newest `keeping` files.
async function uploadBackup(cfg, { filePath, name, subFolder, folderName, keeping }) {
    const root = await ensureFolder(cfg, folderName || "Bitwarden Backups");
    const folder = subFolder ? await ensureFolder(cfg, subFolder, root) : root;
    const content = await fs.readFile(filePath);

    const existing = await api(cfg, `https://www.googleapis.com/drive/v3/files?` + new URLSearchParams({ q: `name='${q(name)}' and '${folder}' in parents and trashed=false`, fields: "files(id)", pageSize: "1" }));
    const existingId = existing.files?.[0]?.id;

    const boundary = "bwabm" + crypto.randomBytes(8).toString("hex");
    const meta = JSON.stringify(existingId ? { name } : { name, parents: [folder] });
    const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n`), content, Buffer.from(`\r\n--${boundary}--`)]);

    const base = existingId ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}` : "https://www.googleapis.com/upload/drive/v3/files";
    const file = await api(cfg, `${base}?uploadType=multipart&fields=id,name`, {
        method: existingId ? "PATCH" : "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body,
    });

    // retention: delete everything beyond the newest N
    const all = await api(cfg, `https://www.googleapis.com/drive/v3/files?` + new URLSearchParams({ q: `'${folder}' in parents and mimeType!='${FOLDER_MIME}' and trashed=false`, orderBy: "createdTime desc", fields: "files(id)", pageSize: "1000" }));
    for (const old of (all.files || []).slice(Math.max(1, Number(keeping) || 5))) {
        await api(cfg, `https://www.googleapis.com/drive/v3/files/${old.id}`, { method: "DELETE" });
    }

    return file;
}

export { connect, disconnect, isConnected, uploadBackup, hasCreds };
