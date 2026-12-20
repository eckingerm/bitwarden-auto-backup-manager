import { app, dialog, shell } from "electron";
import { compareVersions } from "compare-versions";
import log from "electron-log/main.js";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { getWindow } from "./window.js";
import { t } from "../utils/i18n.js";

// Update source: GitHub Releases of this repository (see package.json -> "updateRepo").
// Private repos need a read-only token: env BWABM_UPDATE_TOKEN or <userData>/update.json {"repo": "...", "token": "..."}.
const DEFAULT_REPO = "eckingerm/bitwarden-auto-backup-manager";
const MIN_CHECK_INTERVAL = 30 * 60 * 1000; // don't hit the GitHub API more than every 30 minutes

let cachedRelease = null; // { version, tag, htmlUrl, assets }
let promptedVersion = null; // version we already asked the user about in this session
let lastCheck = 0;
let downloading = false;

async function getUpdateConfig() {
    let file = {};
    try {
        file = JSON.parse(await fsp.readFile(path.join(app.getPath("userData"), "update.json"), "utf8"));
    } catch {
        // optional file
    }

    return {
        repo: file.repo || process.env.BWABM_UPDATE_REPO || DEFAULT_REPO,
        token: file.token || process.env.BWABM_UPDATE_TOKEN || null,
    };
}

function apiHeaders(token, accept = "application/vnd.github+json") {
    const headers = { Accept: accept, "User-Agent": "bitwarden-auto-backup-manager", "X-GitHub-Api-Version": "2022-11-28" };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
}

// Picks the installer asset that matches the current OS / CPU architecture
function pickAsset(assets) {
    const arch = process.arch === "arm64" ? ["arm64", "aarch64"] : ["x64", "amd64", "x86_64"];
    const byExt = (ext) => assets.filter((a) => a.name.toLowerCase().endsWith(ext));
    const byArch = (list) => list.find((a) => arch.some((k) => a.name.toLowerCase().includes(k))) ?? list[0];

    if (process.platform === "win32") return byArch(byExt(".exe"));
    if (process.platform === "darwin") return byExt(".dmg")[0];

    // linux: prefer the package type that matches the distro
    const rpmBased = fs.existsSync("/etc/redhat-release") || fs.existsSync("/etc/fedora-release") || fs.existsSync("/etc/SuSE-release");
    return byArch(byExt(rpmBased ? ".rpm" : ".deb")) ?? byArch(byExt(rpmBased ? ".deb" : ".rpm"));
}

// Checks GitHub for a newer release. Safe to call often (throttled), never throws.
// Returns "available" | "upToDate" | "error" | undefined (throttled). `manual` = user clicked the button: always prompts.
async function checkForUpdates({ force = false, prompt = true, manual = false } = {}) {
    try {
        if (!force && Date.now() - lastCheck < MIN_CHECK_INTERVAL) return;
        lastCheck = Date.now();

        const { repo, token } = await getUpdateConfig();
        const req = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: apiHeaders(token) });

        if (!req.ok) {
            log.warn(`[Main Process] Failed to check for updates (${repo}: HTTP ${req.status}), skipping.${req.status === 404 && !token ? " (private repo? set BWABM_UPDATE_TOKEN)" : ""}`);
            return "error";
        }

        const rel = await req.json();
        const latest = String(rel.tag_name || "").replace(/^v/i, "");
        if (!latest) return "error";

        const currentVersion = app.getVersion();
        const upToDate = compareVersions(currentVersion, latest) >= 0;

        cachedRelease = upToDate ? null : { version: latest, tag: rel.tag_name, htmlUrl: rel.html_url, notes: rel.body || "", assets: rel.assets || [] };
        getWindow()?.webContents.send("version", { currentVersion, upToDate, latestVersion: latest, downloadUrl: rel.html_url });

        if (!upToDate && prompt && (manual || promptedVersion !== latest)) {
            promptedVersion = latest;
            await askToUpdate();
        }
        return upToDate ? "upToDate" : "available";
    } catch (error) {
        log.error("[Main Process] Unable to check for new updates (unknown error):", error);
        return "error";
    }
}

async function askToUpdate() {
    if (!cachedRelease) return;
    const rel = cachedRelease;

    const { response } = await dialog.showMessageBox({
        type: "info",
        title: t("upd.availableTitle"),
        message: t("upd.availableMessage", { version: rel.version, current: app.getVersion() }),
        detail: t("upd.availableDetail", { notes: rel.notes.slice(0, 600) }).trim(),
        buttons: [t("upd.download"), t("upd.later")],
        defaultId: 0,
        cancelId: 1,
    });

    if (response === 0) await downloadUpdate();
}

// Downloads the installer for this platform into the Downloads folder, verifies SHA-256 (if published) and opens it.
async function downloadUpdate() {
    if (downloading) return;
    if (!cachedRelease) await checkForUpdates({ force: true, prompt: false });
    if (!cachedRelease) return;

    downloading = true;
    const rel = cachedRelease;

    try {
        const { token } = await getUpdateConfig();
        const asset = pickAsset(rel.assets);

        if (!asset) {
            log.warn("[Main Process] No installer found for this platform in the release, opening release page.");
            return shell.openExternal(rel.htmlUrl);
        }

        const target = path.join(app.getPath("downloads"), asset.name);
        getWindow()?.webContents.send("toast", { title: t("upd.downloadingTitle"), body: t("upd.downloadingBody", { name: asset.name }) });

        const res = await fetch(asset.url, { headers: apiHeaders(token, "application/octet-stream"), redirect: "follow" });
        if (!res.ok || !res.body) throw new Error(t("upd.httpFailed", { status: res.status }));

        const hash = crypto.createHash("sha256");
        const tmp = `${target}.part`;
        const source = Readable.fromWeb(res.body);
        source.on("data", (chunk) => hash.update(chunk));
        await pipeline(source, fs.createWriteStream(tmp));
        const digest = hash.digest("hex");

        const sums = rel.assets.find((a) => /^SHA256SUMS(\.txt)?$/i.test(a.name));
        if (sums) {
            const sumsRes = await fetch(sums.url, { headers: apiHeaders(token, "application/octet-stream"), redirect: "follow" });
            const text = await sumsRes.text();
            const line = text.split(/\r?\n/).find((l) => l.trim().endsWith(asset.name));
            const expected = line?.trim().split(/\s+/)[0]?.toLowerCase();

            if (!expected || expected !== digest) {
                await fsp.unlink(tmp).catch(() => {});
                throw new Error(t("upd.checksum"));
            }
        } else {
            log.warn("[Main Process] Release has no SHA256SUMS file, skipping checksum verification.");
        }

        await fsp.rename(tmp, target);

        const { response } = await dialog.showMessageBox({
            type: "info",
            title: t("upd.downloadedTitle"),
            message: t(sums ? "upd.downloadedVerified" : "upd.downloadedMessage", { version: rel.version }),
            detail: target,
            buttons: process.platform === "win32" ? [t("upd.installNow"), t("showInFolder")] : [t("upd.open"), t("showInFolder")],
            defaultId: 0,
            cancelId: 1,
        });

        if (response === 0) {
            await shell.openPath(target);
            if (process.platform === "win32") app.quit();
        } else {
            shell.showItemInFolder(target);
        }
    } catch (error) {
        log.error("[Main Process] Unable to download the update:", error);
        dialog.showErrorBox(t("upd.failedTitle"), t("upd.failedBody", { error: error.toString() }));
    } finally {
        downloading = false;
    }
}

export { checkForUpdates, downloadUpdate };
