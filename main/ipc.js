import { app, ipcMain, dialog, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import log from "electron-log/main.js";

import { getSettings, updateSettings } from "./settings.js";
import { restoreHandler } from "./restore.js";
import { performBackup, getNextBackup } from "./backup.js";
import { downloadUpdate, checkForUpdates } from "./updater.js";
import { connect as gdriveConnect, disconnect as gdriveDisconnect, isConnected as gdriveConnected } from "../utils/gdrive.js";
import { getActiveUsers } from "./users.js";
import { getWindow, refreshLanguage } from "./window.js";
import { t } from "../utils/i18n.js";
import { getLocalRefreshToken, getDesktopRefreshToken, setLocalRefreshToken } from "../utils/credentials.js";

let injected = false;

async function injectIpcHandlers() {
    if (injected) return;

    const gdriveStatus = async () => getWindow()?.webContents.send("gdrive_status", { connected: await gdriveConnected() });
    const toast = (title, body) => getWindow()?.webContents.send("toast", { title, body });

    ipcMain.on("gdrive_status", gdriveStatus);
    ipcMain.on("gdrive_connect", async (event, cfg) => {
        try {
            await gdriveConnect({ clientId: cfg?.clientId?.trim(), clientSecret: cfg?.clientSecret?.trim() });
            toast(t("gd.connectedTitle"), t("gd.connectedBody"));
        } catch (error) {
            log.error("[Main Process] Google Drive connect failed:", error);
            toast(t("gd.title"), error.message);
        }
        gdriveStatus();
    });
    ipcMain.on("gdrive_disconnect", async () => {
        await gdriveDisconnect();
        toast(t("gd.disconnectedTitle"), t("gd.disconnectedBody"));
        gdriveStatus();
    });

    ipcMain.on("download_update", () => downloadUpdate());
    ipcMain.on("check_update", async () => {
        const result = await checkForUpdates({ force: true, manual: true });
        if (result === "upToDate") toast(t("upd.checkTitle"), t("upd.upToDate", { version: app.getVersion() }));
        else if (result === "error") toast(t("upd.checkTitle"), t("upd.checkFailed"));
    });

    ipcMain.on("backup", async (event, user) => {
        const users = await getActiveUsers(false);
        const isUser = users.some((u) => u.uid === user.uid);

        if (!isUser) {
            log.error(`[Main Process] User not found in Bitwarden Desktop app during backup attempt (user ${user.uid || "unknown"}).`);
            return dialog.showErrorBox(t("userNotFound.title"), t("userNotFound.body"));
        }

        const backup = await performBackup(user.uid);
        checkForUpdates(); // manual sync: also look for a newer app version
        if (!backup.success) {
            log.error(`[Main Process] Error, backup failed for user (${user.uid || "unknown"}):`, backup.reason);
            return dialog.showErrorBox(t("backup.failedTitle"), t("backup.failedBody", { reason: backup.reason }));
        }

        // remember the backup so the status/last-backup display updates; if automatic backups are on for this account, the schedule restarts from now
        const current = await getSettings();
        const entry = current.users.find((u) => u.uid === user.uid);
        current.lastBackup = Date.now();

        if (entry) {
            entry.lastBackup = current.lastBackup;
            entry.nextDate = getNextBackup(current.occurrence);
        }

        await updateSettings(current);
        getWindow()?.webContents.send("settings", current);

        getWindow()?.webContents.send("toast", {
            title: t("backup.doneTitle"),
            body: backup.cloud === "uploaded" ? t("backup.doneUploaded") : backup.cloud ? t("backup.doneCloudFailed", { error: backup.cloud }) : t("backup.doneLocal"),
            link: { label: t("showInFolder"), channel: "open-path", data: backup.location, closeOnClick: true },
        });
    });

    ipcMain.on("settings", async (event, settings) => {
        const previousLanguage = (await getSettings()).language;
        const update = await updateSettings(settings);
        if (!update.success) {
            log.error("[Main Process] Failed to update settings with data:", settings);
            return dialog.showErrorBox(t("settings.failedTitle"), t("settings.failedBody", { reason: update.reason }));
        }

        await getSettings(); // re-applies the (possibly changed) language
        if (update.data.language !== previousLanguage) return refreshLanguage(); // rebuilds menu/tray and reloads the window in the new language

        getWindow()?.webContents.send("settings", update.data); // Send the updated settings to the renderer process
        return getWindow()?.webContents.send("toast", { title: t("settings.updatedTitle"), body: t("settings.updatedBody") });
    });

    ipcMain.on("toggle", async (event, user) => {
        const users = await getActiveUsers(true);
        const isUser = users.find((u) => u.uid === user.uid);

        if (!isUser) {
            log.error(`[Main Process] User not found in Bitwarden Desktop app during toggle attempt (user ${user.uid || "unknown"}).`);
            return dialog.showErrorBox(t("userNotFound.title"), t("userNotFound.body"));
        }

        const settings = await getSettings();
        const index = settings.users.findIndex((u) => u.uid === user.uid);

        if (index !== -1) {
            // User already exists, disable backups
            settings.users.splice(index, 1);
            isUser.active = false;
        } else {
            // User doesn't exist, enable backups
            settings.users.push({
                uid: user.uid,
                lastBackup: null,
                nextDate: Date.now(),
            });
            isUser.active = true;

            // preload the refresh token now while the user is still here so they can respond to the keychain prompt (macOS users)
            try {
                const localToken = await getLocalRefreshToken(user.uid);

                if (!localToken) {
                    const bitwardenToken = await getDesktopRefreshToken(user.uid);
                    if (bitwardenToken) await setLocalRefreshToken(user.uid, bitwardenToken);
                }
            } catch {
                log.warn(`[Main Process] Could not preload refresh token for user ${user.uid || "unknown"}!`);
            }
        }

        const update = await updateSettings(settings);
        if (!update.success) {
            log.error("[Main Process] Failed to update settings with data:", settings);
            return dialog.showErrorBox(t("settings.failedTitle"), t("settings.failedBody", { reason: update.reason }));
        }

        getWindow()?.webContents.send("toast", { title: t(isUser.active ? "toggle.enabledTitle" : "toggle.disabledTitle"), body: t(isUser.active ? "toggle.enabledBody" : "toggle.disabledBody") });
        getWindow()?.webContents.send("users", users); // Send the updated users to the renderer process
    });

    ipcMain.on("restore", async (event, data = null) => {
        return restoreHandler(data);
    });

    ipcMain.on("uninstall", async () => {
        if (process.platform !== "win32") return;

        // electron-builder's NSIS installer places the uninstaller next to the app executable
        const uninstaller = path.join(path.dirname(process.execPath), `Uninstall ${app.getName()}.exe`);

        if (!app.isPackaged || !fs.existsSync(uninstaller)) {
            return dialog.showErrorBox(t("uninstall.title"), t("uninstall.notFound"));
        }

        const { response } = await dialog.showMessageBox({
            type: "warning",
            title: t("uninstall.title"),
            message: t("uninstall.message"),
            detail: t("uninstall.detail"),
            buttons: [t("uninstall.confirm"), t("cancel")],
            defaultId: 1,
            cancelId: 1,
        });
        if (response !== 0) return;

        spawn(uninstaller, [], { detached: true, stdio: "ignore" }).unref();
        app.quit();
    });

    ipcMain.on("app_restart", () => {
        app.relaunch();
        app.exit(0);
    });

    ipcMain.on("app_quit", () => app.quit());

    ipcMain.on("open_external", (event, url) => {
        if (typeof url === "string" && (url.startsWith("https://github.com/eckingerm/") || url === "https://buymeacoffee.com/eckingerm")) shell.openExternal(url);
    });

    ipcMain.on("open-path", (event, filePath) => {
        shell.showItemInFolder(filePath);
    });

    injected = true;
}

export { injectIpcHandlers };