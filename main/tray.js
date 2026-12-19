import { app, Menu, Tray, nativeImage } from "electron";
import path from "node:path";

import { restoreHandler } from "./restore.js";
import { showWindow } from "./window.js";
import { t, formatDateTime } from "../utils/i18n.js";

let tray = null; // holds the tray instance
let latestBackupCache = null; // holds the latest backup time to prevent unnecessary tray updates

function getStatusText() {
    return latestBackupCache > 0 ? `✅ ${t("tray.lastAutomatic", { date: formatDateTime(latestBackupCache) })}` : `⚠️ ${t("tray.lastNever")}`;
}

function getTrayIcon() {
    let iconPath = app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(import.meta.dirname, "..", "build", 'icon.png');
    
    // use a smaller template image so it looks right
    if (process.platform === 'darwin') {
        iconPath = app.isPackaged ? path.join(process.resourcesPath, 'trayTemplate.png') : path.join(import.meta.dirname, "..", "build", 'trayTemplate.png');
    }

    const icon = nativeImage.createFromPath(iconPath);

    if (process.platform === 'darwin') {
        icon.setTemplateImage(true);
        return icon;
    }

    return icon.resize({ width: 32, height: 32 });
}

function spawnTray() {
    if (tray) return; // prevent multiple tray instances

    tray = new Tray(getTrayIcon());
    tray.setToolTip("Bitwarden Auto-Backup Manager");
    
    if (process.platform === "win32") {
        tray.on("click", showWindow);
    }
}

// Creates the system tray app icon
async function updateTray() {
    if (!tray) spawnTray();

    const menu = Menu.buildFromTemplate([
        {
            label: getStatusText(),
            enabled: false,
        },
        { type: "separator" },
        {
            label: t("tray.backupNow"),
            click: showWindow,
        },
        {
            label: t("tray.restore"),
            click: async () => await restoreHandler(),
        },
        { type: "separator" },
        {
            label: t("tray.settings"),
            click: async () => {
                const win = await showWindow();

                win.webContents.once("did-finish-load", () => {
                    win.webContents.send("tray_click", { action: "settings" });
                });
            },
        },
        {
            label: t("tray.logs"),
            click: async () => {
                const win = await showWindow();
                
                win.webContents.once("did-finish-load", () => {
                    win.webContents.send("tray_click", { action: "backups" });
                });
            },
        },
        { type: "separator" },
        { label: t("tray.exit"), click: () => app.exit() },
    ]);

    return tray.setContextMenu(menu);
}

async function updateStatusCache(users) {
    // Update the tray status with existing data (included here to prevent large I/O reads)
    let latestBackup = 0;
    const oldBackup = latestBackupCache;

    for (const user of users) {
        if (user?.lastBackup && user.lastBackup > latestBackup) {
            latestBackup = user.lastBackup;
        }
    }

    latestBackupCache = latestBackup;

    if (oldBackup !== latestBackupCache) {
        updateTray();
    }
}

export { updateTray, updateStatusCache };