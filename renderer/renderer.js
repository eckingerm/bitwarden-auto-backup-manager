/* global t, formatDateTime */
window.ipcRenderer.on("toast", (event, data) => {
    const toast = $(`
        <div class="toast">
            ${data.title ? `<p class="toast-title">${data.title}</p>` : ""}
            <p class="toast-body">${data.body}</p>
            ${data.link ? `<a class="toast-link" href="#">${data.link.label}</a>` : ""}
        </div>
    `);

    const dismiss = () => {
        if (toast.hasClass("removing")) return;

        toast.addClass("removing");
        setTimeout(() => toast.remove(), 300);
    };

    if (data.link) {
        toast.find(".toast-link").on("click", (e) => {
            e.preventDefault();

            window.ipcRenderer.send(data.link.channel, data.link.data);
            if (data.link.closeOnClick) dismiss();
        });
    }

    $(".toast-container").append(toast);
    setTimeout(dismiss, 4000);
});

// Colors the status card (kind: ok | warn | bad | neutral)
function setStatus(kind, text) {
    $("#status").removeClass("ok warn bad neutral").addClass(kind);
    $("#status .status").text(text);
}

window.ipcRenderer.on("users", (event, data) => {
    let isProtected = true;
    let someProtected = false;
    $(".results.users").empty();

    if (data.length === 0) {
        return $(".results.users").append($("<p>").text(t("r.home.noAccounts")));
    }

    data.forEach((user) => {
        const userElement = $(`
            <div class="result" uid="${user.id}">
                <p></p>
                <small></small>
                <small></small>
                <label class="switch">
                    <input type="checkbox" class="toggle" ${user.active ? "checked" : ""} />
                    <span class="slider"></span>
                    <span class="switch-label ${user.active ? "on" : ""}"></span>
                </label>
                <button class="secondary backup"></button>
            </div>
        `);

        // texts are set via .text() so account data can never be interpreted as HTML
        userElement.find("p").text(`${user.name ?? t("r.user.default")} `).append($("<span class='chip'>").text(user.region));
        userElement.find("small").eq(0).text(`${t("r.user.email")} ${user.email}`);
        userElement.find("small").eq(1).text(`${t("r.user.id")} ${user.uid}`);
        userElement.find(".switch-label").text(user.active ? t("r.user.enabled") : t("r.user.disabled"));
        userElement.find(".backup").text(t("r.user.backupNow"));

        userElement.find(".toggle").on("change", () => {
            window.ipcRenderer.send("toggle", user);
        });

        userElement.find(".backup").on("click", () => {
            userElement.find(".backup").text(t("r.user.backingUp")).prop("disabled", true);
            window.ipcRenderer.send("backup", user);

            setTimeout(() => {
                userElement.find(".backup").text(t("r.user.backupNow")).prop("disabled", false);
            }, 1000);
        });

        $(".results.users").append(userElement);
        if (!user.active) {
            isProtected = false;
        } else {
            someProtected = true;
        }
    });

    if (isProtected) return setStatus("ok", data.length > 1 ? t("r.status.allMany") : t("r.status.allOne"));
    if (someProtected && data.length > 1) return setStatus("warn", t("r.status.some"));
    return setStatus("bad", data.length > 1 ? t("r.status.noneMany") : t("r.status.noneOne"));
});

window.ipcRenderer.on("backups", (event, data) => {
    $(".results.backups").empty();

    if (data.length === 0) {
        return $(".results.backups").append($("<p>").text(t("r.backups.none")));
    }

    data.forEach((backup) => {
        const backupElement = $(`
					<div class="result">
						<small>${t("r.backup.created")} <b>${formatDateTime(backup.createdAt)}</b></small>
						<small >${t("r.backup.location")} ${backup.id}</small>
						<small >${t("r.backup.size")} ${backup.size} ${t("r.backup.bytes")}</small>
						<button class="secondary restore">${t("r.backup.restore")}</button>
					</div>
				`);

        backupElement.find(".restore").on("click", () => {
            window.ipcRenderer.send("restore", backup.location);
        });

        $(".results.backups").append(backupElement);
    });
});

window.ipcRenderer.on("settings", (event, data) => {
    try {
        $("#occurrence .selected").val(data.occurrence);

        const label = $(`#occurrence .select div[value="${data.occurrence}"]`).text();
        $("#occurrence .selected").text(label);

        const language = data.language ?? "auto";
        $("#language .selected").attr("value", language).val(language).text($(`#language .select div[value="${language}"]`).text());

        $("#folder").val(data.folder);
        $("#keeping").val(data.keeping);
        $("#fileName").val(data.fileName);
        $("#gd_enabled").prop("checked", !!data.gdrive?.enabled);
        $("#gd_clientId").val(data.gdrive?.clientId ?? "");
        $("#gd_clientSecret").val(data.gdrive?.clientSecret ?? "");
        $("#gd_folder").val(data.gdrive?.folder ?? "Bitwarden Backups");
        window.ipcRenderer.send("gdrive_status");

        let latestBackup = data.lastBackup ?? 0;

        for (const user of data.users) {
            if (user?.lastBackup && user.lastBackup > latestBackup) {
                latestBackup = user.lastBackup;
            }
        }

        if (latestBackup > 0) {
            $("#last_backup").text(formatDateTime(latestBackup));
        } else {
            $("#last_backup").text(t("r.never"));
        }
    } catch {
        log.error("[Renderer] Failed to load settings from main process.");
        return;
    }
});

window.ipcRenderer.on("version", (event, res) => {
    if (res?.currentVersion) $("#about_version").text(`${t("r.version.label")} v${res.currentVersion}`);
    try {
        if (res.upToDate) {
            $("#version").text(`${t("r.version.label")} v${res.currentVersion} (${t("r.version.upToDate")})`);
        } else {
            $("#version")
                .text(`${t("r.version.label")} v${res.currentVersion} (v${res.latestVersion} ${t("r.version.available")} - `)
                .append($("<u id='update_now' style='cursor: pointer;'>").text(t("r.version.updateNow")), ")");

            $("#update_now").on("click", () => {
                window.ipcRenderer.send("download_update");
            });
        }
    } catch (error) {
        log.warn("[Renderer] Unable to load version information, displaying generic version info:", error);

        if (res.currentVersion) {
            $("#version").text(`${t("r.version.label")} v${res.currentVersion} (${t("r.version.unknown")})`);
        } else {
            $("#version").text(t("r.version.outdated"));
        }
    }
});

window.ipcRenderer.on("tray_click", (event, data) => {
    const elem = $(`.nav-item[name="${data.action}"]`);
    if (!elem) return;

    $(".nav-item").removeClass("active");
    $(".page").removeClass("active");

    elem.addClass("active");
    $(".page." + elem.attr("name")).addClass("active");
});

// Settings are saved automatically whenever a field changes (no save button)
function saveSettings() {
    const occurrence = $("#occurrence .selected").val();
    const language = $("#language .selected").val();
    const folder = $("#folder").val();
    const keeping = $("#keeping").val();
    const fileName = $("#fileName").val();

    const gdrive = { enabled: $("#gd_enabled").prop("checked"), clientId: $("#gd_clientId").val().trim(), clientSecret: $("#gd_clientSecret").val().trim(), folder: $("#gd_folder").val().trim() || "Bitwarden Backups" };

    window.ipcRenderer.send("settings", { occurrence, language, folder, keeping, fileName, gdrive });
}

$(".tab-panel input").on("change", saveSettings);

$(".tab").on("click", function () {
    $(".tab, .tab-panel").removeClass("active");
    $(this).addClass("active");
    $(`.tab-panel[data-panel="${$(this).data("tab")}"]`).addClass("active");
});

$("#app_restart").on("click", () => window.ipcRenderer.send("app_restart"));
$("#app_quit").on("click", () => window.ipcRenderer.send("app_quit"));
$("#about_update").on("click", () => window.ipcRenderer.send("check_update"));
$("#about_donate").on("click", () => window.ipcRenderer.send("open_external", "https://buymeacoffee.com/eckingerm"));
$("#about_github, #about_help").on("click", () => window.ipcRenderer.send("open_external", "https://github.com/eckingerm/bitwarden-auto-backup-manager"));

if (window.platform === "win32") $("#uninstall").show();
$("#uninstall").on("click", () => window.ipcRenderer.send("uninstall"));

window.ipcRenderer.on("gdrive_status", (event, data) => {
    $("#gd_status").text(data.connected ? t("r.gd.connected") : t("r.gd.notConnected")).css("color", data.connected ? "var(--ok)" : "");
    $("#gd_connect").text(data.connected ? t("r.gd.reconnect") : t("r.gd.connect"));
    $("#gd_disconnect").toggle(!!data.connected);
});

$("#gd_connect").on("click", () => {
    window.ipcRenderer.send("gdrive_connect", { clientId: $("#gd_clientId").val(), clientSecret: $("#gd_clientSecret").val() });
});

$("#gd_disconnect").on("click", () => window.ipcRenderer.send("gdrive_disconnect"));

$("#restore_backup").on("click", () => {
    return window.ipcRenderer.send("restore");
});

$(document).ready(function () {
    $(".nav-item").on("click", function () {
        $(".nav-item").removeClass("active");
        $(".page").removeClass("active");

        $(this).addClass("active");
        $(".page." + $(this).attr("name")).addClass("active");
    });

    $(".dropdown .button").on("click", function () {
        const dropdown = $(this).closest(".dropdown");

        $(".dropdown").not(dropdown).removeClass("open");
        dropdown.toggleClass("open");
    });

    $(".dropdown .select div").on("click", function () {
        const value = $(this).attr("value");
        const label = $(this).text();
        const dropdown = $(this).closest(".dropdown");

        const changed = dropdown.find(".selected").attr("value") !== value;

        dropdown.find(".selected").attr("value", value).val(value).text(label);
        dropdown.removeClass("open");
        if (changed) saveSettings();
    });

    $(document).on("click", function (e) {
        if (!$(e.target).closest(".dropdown").length) {
            $(".dropdown").removeClass("open");
        }
    });

    const now = new Date();
    const hour = now.getHours();
    let greeting;

    if (hour >= 5 && hour < 12) {
        greeting = t("r.greeting.morning");
    } else if (hour >= 12 && hour < 17) {
        greeting = t("r.greeting.afternoon");
    } else {
        greeting = t("r.greeting.evening");
    }

    $(".title").text(`${greeting}! 👋`);
});
