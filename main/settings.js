import { isDeepStrictEqual } from "node:util";
import log from "electron-log/main.js";
import path from "node:path";
import { app } from "electron";
import os from "node:os";

import { readFile, saveFile, mergeDeep } from "../utils/utils.js";
import { updateStatusCache } from "./tray.js";
import { getActiveUsers } from "./users.js";
import { globals } from "./shared.js";
import { setLanguage, t } from "../utils/i18n.js";

// Get the settings from the settings file
async function getSettings() {
    try {
        const settings = await readFile(globals.config.settings);

        const data = {
            occurrence: settings?.occurrence ?? "day",
            language: settings?.language ?? "auto", // "auto" | "en" | "de"
            lastBackup: settings?.lastBackup ?? null, // time of the latest backup of any kind (automatic or manual)
            folder: (settings?.folder ?? path.join(os.homedir(), "Bitwarden Backups")).replaceAll("\\", "/"),
            keeping: settings?.keeping ?? 5,
            fileName: settings?.fileName ?? "bitwarden_encrypted_export_{datetime}", // tokens: {datetime} {date} {time} {uid}
            gdrive: { enabled: false, clientId: "", clientSecret: "", folder: "Bitwarden Backups", ...(settings?.gdrive ?? {}) },
            users: settings?.users ?? [],
        };

        setLanguage(data.language, app.getLocale());

        if (!isDeepStrictEqual(settings, data)) {
            await saveFile(globals.config.settings, data);
        }

        return data;
    } catch (error) {
        log.warn("[Main Process] Unable to read the settings file, using generic settings configuration:", error);

        return {
            occurrence: "day",
            language: "auto",
            lastBackup: null,
            folder: path.join(os.homedir(), "Bitwarden Backups"),
            keeping: 5,
            fileName: "bitwarden_encrypted_export_{datetime}",
            gdrive: { enabled: false, clientId: "", clientSecret: "", folder: "Bitwarden Backups" },
            users: [],
        };
    }
}

// Update the settings to the settings file
async function updateSettings(data) {
    const settings = await getSettings();
    if (!data || typeof data !== "object") return { success: false, reason: t("settings.readError") };

    try {
        if (data.fileName !== undefined) data.fileName = String(data.fileName).trim() || "bitwarden_encrypted_export_{datetime}";
        if (data.keeping !== undefined) data.keeping = Math.max(1, Math.min(1000, Number(data.keeping) || 5));
        if (data.folder) data.folder = data.folder.replaceAll("\\", "/"); // Replace all "\" occurrences in the directory with "/"

        mergeDeep(settings, data);

        const users = await getActiveUsers(false);
        if (users) {
            settings.users = settings.users.filter((user) => users.find((u) => u.uid === user.uid));
        }

        await saveFile(globals.config.settings, settings);
        await updateStatusCache([...settings.users, { lastBackup: settings.lastBackup }]);

        return { success: true, data: settings };
    } catch (error) {
        log.error("[Main Process] Unable to update the settings file:", error);
        return { success: false, reason: error.toString() };
    }
}

export { getSettings, updateSettings };