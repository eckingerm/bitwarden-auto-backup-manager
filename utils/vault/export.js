import { getAuthToken, syncVault, getIterations } from "../bitwarden.js";
import { getDesktopRefreshToken, getLocalRefreshToken, setLocalRefreshToken, deleteLocalRefreshToken } from "../credentials.js";
import { readFile } from "../utils.js";

import { Cipher, CipherData, CipherWithIdExport, Folder, FolderData, FolderWithIdExport } from "../../libs/common.cjs";
import { t } from "../i18n.js";

// Obtain an access token by first checking our own credential store, then falling back to Bitwarden Desktop
async function getAccessToken({ appData, userId }, region, urls) {
    // attempt reading from our credential store first
    const localToken = await getLocalRefreshToken(userId);

    if (localToken) {
        try {
            const { accessToken, refreshToken } = await getAuthToken(localToken, region, urls);
            
            await setLocalRefreshToken(userId, refreshToken ?? localToken); // store latest refresh token (if present)
            return accessToken;
        } catch (error) {
            if (!error.invalidGrant) throw error;
            await deleteLocalRefreshToken(userId); // token is dead, remove it from credential store
        }
    }

    // fall back to Bitwarden Desktop's credential store entry, then save the token
    const bitwardenToken = await getDesktopRefreshToken(userId);

    if (!bitwardenToken) {
        const isSnap = appData.includes("snap/bitwarden") || appData.includes("snap\\bitwarden");
        const isFlatpak = appData.includes(".var/app/com.bitwarden.desktop") || appData.includes(".var\\app\\com.bitwarden.desktop");

        if (isSnap || isFlatpak) {
            throw new Error(t("export.noTokenSandbox", { kind: isSnap ? "Snap" : "Flatpak" }));
        }

        throw new Error(t("export.noToken"));
    }

    const { accessToken, refreshToken } = await getAuthToken(bitwardenToken, region, urls);

    await setLocalRefreshToken(userId, refreshToken ?? bitwardenToken);
    return accessToken;
}

async function exportVault(appData, uid = null) {
    const userData = await readFile(appData);
    if (!userData) throw new Error(t("export.noUserData", { path: appData }));

    const userId = uid ?? userData.global_account_activeAccountId;
    if (!userId) throw new Error(t("export.noUser"));

    const region = userData?.[`user_${userId}_environment_environment`]?.region?.trim() || "US";
    const urls = userData?.[`user_${userId}_environment_environment`]?.urls || null;

    const accessToken = await getAccessToken({ appData, userId }, region, urls);
    if (!accessToken) throw new Error(t("export.noAccess"));

    const vault = await syncVault(accessToken, region, urls);
    if (!vault) throw new Error(t("export.noVault"));
    if (!vault.profile) throw new Error(t("export.noProfile"));
    if (!vault.profile.email) throw new Error(t("export.noEmail"));
    if (!vault.profile.key) throw new Error(t("export.noKey"));

    // Cipher/Folder constructors require CipherData/FolderData instances, so wrap the raw JSON first
    let ciphersData = {};
    let foldersData = {};

    vault?.ciphers?.forEach((item) => {
        const data = new CipherData(item);
        if (!data || !data.id) return;

        ciphersData[data.id] = data;
    });

    vault?.folders?.forEach((item) => {
        const data = new FolderData(item);
        if (!data || !data.id) return;

        foldersData[data.id] = data;
    });

    // https://github.com/bitwarden/clients/blob/3cfc9d8e8a7f544abb7db973e65042d724c6ef73/libs/tools/export-vault-core/src/services/individual-vault-export.service.ts#L237
    let folders = [];
    let ciphers = [];

    for (const id in ciphersData) {
        if (Object.hasOwn(ciphersData, id)) {
            ciphers.push(new Cipher(ciphersData[id], null));
        }
    }

    for (const id in foldersData) {
        if (Object.hasOwn(foldersData, id)) {
            folders.push(new Folder(foldersData[id]));
        }
    }

    ciphers = ciphers.filter((f) => f?.deletedDate == null);
    const iterations = await getIterations(vault.profile.email, region, urls);
    if (!iterations) throw new Error(t("export.argon"));

    const jsonDoc = {
        encrypted: true,
        userData: {
            email: vault.profile.email,
            iterations,
            autoBackup_encryptionKey_DO_NOT_EDIT: vault.profile.key,
        },
        folders: [],
        items: [],
    };

    folders.forEach((f) => {
        if (f.id == null) {
            return;
        }

        const folder = new FolderWithIdExport();
        folder.build(f);
        jsonDoc.folders.push(folder);
    });

    ciphers.forEach((c) => {
        if (c.organizationId != null) {
            return;
        }

        const cipher = new CipherWithIdExport();
        cipher.build(c);
        cipher.collectionIds = null;
        jsonDoc.items.push(cipher);
    });

    return jsonDoc;
}

export { exportVault };
