import { dialog, Notification } from "electron";
import log from "electron-log/main.js";
import fs from "node:fs/promises";
import path from "node:path";

import { exportVault } from "../utils/vault/export.js"; // Exports a user vault from their Bitwarden Desktop configuration
import { getSettings, updateSettings } from "./settings.js";
import { getFileName, saveFile } from "../utils/utils.js";
import { getWindow, showWindow } from "./window.js";
import { globals } from "./shared.js";
import { checkForUpdates } from "./updater.js";
import { uploadBackup, isConnected } from "../utils/gdrive.js";

// Performs a backup of the user's vault and saves to backup directory
async function performBackup(uid) {
    const settings = await getSettings();

    try {
        const encBackup = await exportVault(globals.config.data, uid);
        const file = getFileName({ encrypted: true, template: settings.fileName, uid });
        const folder = path.join(settings.folder, uid);

        await saveFile(path.join(folder, file), encBackup, { recursive: true });
        let cloud = null;
        const g = settings.gdrive;
        if (g?.enabled && g.clientId && g.clientSecret && (await isConnected())) {
            try {
                await uploadBackup({ clientId: g.clientId, clientSecret: g.clientSecret }, { filePath: path.join(folder, file), name: file, subFolder: uid, folderName: g.folder, keeping: settings.keeping });
                cloud = "uploaded";
            } catch (error) {
                log.error("[Main Process] Google Drive upload failed:", error);
                cloud = error.toString();
            }
        }

        await checkOldBackups(settings); // Check all old backups to see if the configuration by the user exceeded

        const backups = await collectBackups(settings.folder);
        getWindow()?.webContents.send("backups", backups);

        return { success: true, location: path.join(folder, file), cloud };
    } catch (error) {
        log.error("[Main Process] Unable to perform backup for user " + uid + ":", error);
        return { success: false, reason: error.toString() };
    }
}

// Deletes old backups if they are more than the user specified to hold at once
async function checkOldBackups(settings) {
    for (const user of settings.users) {
        try {
            const folder = path.join(settings.folder, user.uid);
            const files = await fs.readdir(folder);
            const keeping = Number(settings.keeping);
            if (files.length <= keeping) continue; // Don't continue if the limit hasn't yet been exceeded

            const fileStats = await Promise.all(
                files.map(async (file) => {
                    const filePath = path.join(folder, file);
                    const stats = await fs.stat(filePath);
                    return { filePath, birthtimeMs: stats.birthtimeMs };
                })
            );

            fileStats.sort((a, b) => a.birthtimeMs - b.birthtimeMs); // Sort oldest first
            const toDelete = fileStats.slice(0, fileStats.length - keeping);

            for (const file of toDelete) {
                await fs.unlink(file.filePath);
            }
        } catch {
            continue;
        }
    }

    return true;
}

// --- Catch-up scheduling -------------------------------------------------------------------------
// The computer may be off for days. `nextDate` is persisted, so a backup that was due while the PC was off
// is simply "overdue" at the next start and runs as soon as possible. If it fails (offline, Bitwarden Desktop
// locked/not ready, ...), `nextDate` is NOT advanced: it stays overdue and is retried with backoff until it works.
const STARTUP_GRACE_MS = 60 * 1000; // give network + Bitwarden Desktop time after login/boot/resume
const RETRY_DELAYS_MS = [5, 15, 30, 60, 120, 240].map((m) => m * 60 * 1000); // backoff, capped at 4 hours
const LATE_THRESHOLD_MS = 30 * 60 * 1000; // if a backup ran later than this, re-anchor the schedule to "now"

let graceUntil = Date.now() + STARTUP_GRACE_MS;
const NOTIFY_AFTER_ATTEMPTS = 3; // only warn after repeated failures, so a short offline moment after boot stays silent
const NOTIFY_INTERVAL_MS = 24 * 60 * 60 * 1000; // remind at most once a day per account
let checkRunning = false;
const retryState = new Map(); // uid -> { attempts, retryAt }

// Tells the user (OS notification, works while the window is hidden) that a backup is overdue and why
function notifyBackupProblem(user, reason, attempts) {
    const state = retryState.get(user.uid);
    if (attempts < NOTIFY_AFTER_ATTEMPTS || Date.now() - (state?.notifiedAt ?? 0) < NOTIFY_INTERVAL_MS) return;
    if (state) state.notifiedAt = Date.now();

    const fmt = (t) => new Date(t).toLocaleString();
    const cause = String(reason ?? "Unknown error").replace(/^Error:\s*/, "").split("\n")[0].slice(0, 220);
    const body = [
        `Last successful backup: ${user.lastBackup ? fmt(user.lastBackup) : "never"}.`,
        `It was due: ${fmt(user.nextDate)}.`,
        `Reason: ${cause}`,
        "Make sure you're logged in to Bitwarden Desktop and online. The backup will be retried automatically.",
    ].join("\n");

    try {
        if (Notification.isSupported()) {
            const n = new Notification({ title: "Bitwarden backup problem", body });
            n.on("click", () => showWindow(false));
            n.show();
        }
    } catch (error) {
        log.error("[Main Process] Unable to show backup problem notification:", error);
    }

    getWindow()?.webContents.send("toast", { title: "Bitwarden backup problem", body });
}

// Called after the system resumes from sleep/lock, so overdue backups don't wait for the next full cycle
function deferBackupCheck(delayMs = 30 * 1000) {
    graceUntil = Math.max(graceUntil, Date.now() + delayMs);
    setTimeout(backgroundBackupCheck, delayMs + 1000);
}

// Checks for upcoming or overdue backups in the background
async function backgroundBackupCheck() {
    if (checkRunning || Date.now() < graceUntil) return true; // never overlap, and wait out the startup grace period
    checkRunning = true;

    try {
        const settings = await getSettings();
        let ranBackup = false;

        for (const user of settings.users) {
            const now = Date.now();
            if (!user.nextDate || now < user.nextDate) continue; // not due yet
            if (now < (retryState.get(user.uid)?.retryAt ?? 0)) continue; // failed recently, waiting for the next retry

            const overdueMs = now - user.nextDate;
            const backup = await performBackup(user.uid); // Perform and save the backup
            ranBackup = true;

            if (backup.success) {
                retryState.delete(user.uid);
                user.lastBackup = Date.now();
                // on time -> keep the original time of day; late (PC was off) -> next backup one period from now
                user.nextDate = getNextBackup(settings.occurrence, overdueMs > LATE_THRESHOLD_MS ? Date.now() : user.nextDate);
                if (overdueMs > LATE_THRESHOLD_MS) log.info(`[Main Process] Caught up missed backup for ${user.uid} (was overdue by ${Math.round(overdueMs / 60000)} min).`);
            } else {
                // keep nextDate as is (stays overdue) and retry later instead of losing this backup cycle
                const attempts = (retryState.get(user.uid)?.attempts ?? 0) + 1;
                const delay = RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)];
                retryState.set(user.uid, { attempts, retryAt: Date.now() + delay, notifiedAt: retryState.get(user.uid)?.notifiedAt });
                notifyBackupProblem(user, backup.reason, attempts);
                log.warn(`[Main Process] Backup for ${user.uid} failed (attempt ${attempts}), retrying in ${delay / 60000} min: ${backup.reason}`);
            }

            await updateSettings(settings);
            getWindow()?.webContents.send("settings", settings); // Send the updated settings to the renderer process
        }

        if (ranBackup) checkForUpdates(); // after every sync/backup run, look for a newer app version and ask the user

        globals.silentBgError = false; // it was successful, remove the silent error flag
    } catch (error) {
        if (!globals.silentBgError) {
            log.error("[Main Process] Unable to perform background backup check:", error);
            dialog.showErrorBox("Background Backup Error", `Failed to check for upcoming scheduled backups.\n\n${error.toString()}`);
            globals.silentBgError = true; // set flag to true to prevent multiple error popups
        }
    } finally {
        checkRunning = false;
    }

    return true;
}

// Get the next backup date in Epoch time based on occurrence, counted from `from`
// If `from` is far in the past, the result is advanced until it lies in the future
function getNextBackup(occurrence, from = Date.now()) {
    const advance = (d) => {
        switch (occurrence) {
            case "week":
                d.setDate(d.getDate() + 7);
                break;
            case "month":
                d.setMonth(d.getMonth() + 1);
                break;
            default: // day
                d.setDate(d.getDate() + 1);
        }
    };

    const date = new Date(from);
    do advance(date);
    while (date.getTime() <= Date.now());

    return date.getTime();
}

// Collects all backups from the user's backup folder
async function collectBackups(folder) {
    const backups = [];

    try {
        await fs.mkdir(folder, { recursive: true }); // Create requested directory if doesn't exist
        const fileList = await fs.readdir(folder, { withFileTypes: true });
        const folders = fileList.filter((file) => file.isDirectory() && file.name !== "Restored");
        const oldFiles = fileList.filter((file) => file.isFile() && file.name.endsWith(".json") && !file.name.includes("decrypted_")); // add support for old backups (v1.3.0 and below)

        for (const dir of folders) {
            const dirPath = path.join(folder, dir.name);
            const files = (await fs.readdir(dirPath, { withFileTypes: true })).filter((file) => file.isFile() && file.name.endsWith(".json") && !file.name.includes("decrypted_"));

            for (const file of files) {
                const filePath = path.join(dirPath, file.name);
                const stats = await fs.stat(filePath);

                backups.push({
                    id: dir.name,
                    name: file.name.replace(".json", ""),
                    createdAt: stats.birthtimeMs,
                    size: stats.size,
                    location: filePath,
                });
            }
        }

        for (const file of oldFiles) {
            const filePath = path.join(folder, file.name);
            const stats = await fs.stat(filePath);

            backups.push({
                id: "main directory",
                name: file.name.replace(".json", ""),
                createdAt: stats.birthtimeMs,
                size: stats.size,
                location: filePath,
            });
        }
    } catch (error) {
        log.error("[Main Process] Failed to read saved backups from " + folder + ":", error);
        return [];
    }

    return backups.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export { performBackup, backgroundBackupCheck, deferBackupCheck, collectBackups };