import { BrowserWindow, Menu, dialog, shell, app, ipcMain } from "electron";
import log from "electron-log/main.js";
import path from "node:path";

import { checkForUpdates } from "./updater.js";
import { injectIpcHandlers } from "./ipc.js";
import { collectBackups } from "./backup.js";
import { getSettings } from "./settings.js";
import { getActiveUsers } from "./users.js";
import { updateTray, updateStatusCache } from "./tray.js";
import { globals } from "./shared.js";
import { t } from "../utils/i18n.js";

let win = null; // holds the window instance

function getWindow() {
    return win;
}

async function showWindow(reload = true) {
    if (!win) return await createWindow();
    if (app.dock) app.dock.show();

    win.show();
    if (reload) win.reload();
    win.focus();
    return win;
}

function prompt(config) {
    return new Promise((resolve) => {
        const modal = new BrowserWindow({
            parent: getWindow() ?? undefined,
            modal: true,
            show: false,
            width: 420,
            height: 140 + (config?.fields?.length || 1) * 65,
            resizable: false,
            frame: false,
            webPreferences: {
                preload: path.join(import.meta.dirname, "../renderer/components/prompt/preload.js"),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: false,
            },
        });

        modal.loadFile(path.join(import.meta.dirname, "../renderer/components/prompt/index.html"));

        modal.webContents.once("did-finish-load", () => {
            modal.webContents.send("init", config);
            modal.show();
        });

        const onceResponse = (_, data) => {
            ipcMain.removeListener("response", onceResponse);

            modal.destroy();
            resolve(data);
        };

        ipcMain.once("response", onceResponse);
    });
}

// (Re)builds the application menu in the current language
function applyMenu() {
    const aboutAction = () => {
        dialog
            .showMessageBox({
                type: "info",
                title: "Bitwarden Auto-Backup Manager",
                message: `Software Details`,
                detail: `Bitwarden Auto-Backup Manager v${app.getVersion()}\nLicensed under GPL-3.0.`,
                buttons: ["GitHub Repository", "OK"],
                cancelId: 1,
            })
            .then((response) => {
                switch (response.response) {
                    case 0:
                        shell.openExternal("https://github.com/eckingerm/bitwarden-auto-backup-manager");
                        break;
                    default:
                        break;
                }
            })
    };

    const helpAction = () => {
        shell.openExternal("https://github.com/eckingerm/bitwarden-auto-backup-manager");
    };

    let menu = Menu.buildFromTemplate([
        {
            label: t("menu.about"),
            click() {
                aboutAction();
            },
        },
        {
            label: t("menu.help"),
            click() {
                helpAction();
            },
        },
        {
            label: t("menu.restart"),
            click() {
                win.reload();
            },
        },
        {
            label: t("menu.quit"),
            click() {
                win.close();
            },
        },
    ]);

    if (process.platform === "darwin") {
        menu = Menu.buildFromTemplate([
            {
                label: app.getName(),
                submenu: [
                    {
                        label: t("menu.aboutApp", { name: app.getName() }),
                        click: aboutAction,
                    },
                    { type: "separator" },
                    {
                        label: t("menu.github"),
                        click: helpAction,
                    },
                ],
            },
            { role: "fileMenu" },
            { role: "editMenu" },
            { role: "viewMenu" },
            { role: "windowMenu" },
            { role: "help" },
        ]);
    }

    Menu.setApplicationMenu(menu);
}

// Applies a changed language: rebuilds menu + tray and reloads the window
async function refreshLanguage() {
    applyMenu();
    await updateTray();
    if (win) {
        win.webContents.once("did-finish-load", () => win?.webContents.send("toast", { title: t("settings.updatedTitle"), body: t("settings.updatedBody") }));
        win.reload();
    }
}

async function createWindow(show = true) {
    if (app.dock) {
        if (!show) app.dock.hide();
        if (show) app.dock.show();
    }

    win = new BrowserWindow({
        width: 750,
        height: 600,
        resizable: false,
        show,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: false,
            preload: path.join(import.meta.dirname, "../renderer/preload.js"),
        },
    });

    win.loadFile(path.join(import.meta.dirname, "../renderer/index.html"));

    if (process.platform === "win32") {
        app.setAppUserModelId(app.name); // Set the app name for notifications
    }

    applyMenu();

    win.on("close", (event) => {
        if (!globals.isQuitting) {
            event.preventDefault();
            if (app.dock) app.dock.hide();
            
            win.destroy();
            win = null;
        }
    });

    win.webContents.on("did-finish-load", async () => {
        checkForUpdates(); // Check for updates to inform user
        const settings = await getSettings();
        const backups = await collectBackups(settings.folder);

        await updateStatusCache([...settings.users, { lastBackup: settings.lastBackup }]); // Update the tray status on startup

        try {
            const users = await getActiveUsers(true);
            if (users) win.webContents.send("users", users);

            win.webContents.send("settings", settings);
            win.webContents.send("backups", backups);
        } catch (error) {
            return log.error("[Main Process] Error while loading the window page:", error);
        }
    });

    injectIpcHandlers();
    updateTray();
    return win;
}

export { getWindow, showWindow, createWindow, prompt, refreshLanguage };