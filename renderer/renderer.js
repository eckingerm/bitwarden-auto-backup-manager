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

window.ipcRenderer.on("users", (event, data) => {
    let isProtected = true;
    let someProtected = false;
    $(".results.users").empty();

    if (data.length === 0) {
        return $(".results.users").append('<p>No accounts found in Bitwarden Desktop app.</p>');
    }

    data.forEach((user) => {
        const userElement = $(`
					<div class="result" uid="${user.id}">
						<p >${user.name ?? "Bitwarden User"} (${user.region})</p>
						<small >Email Address: ${user.email}</small>
						<small >User ID: ${user.uid}</small>
						<small style="margin-top: 5px; color: ${user.active ? "var(--ok)" : "var(--bad)"}; cursor: pointer;" class="toggle">${user.active ? "Automatic backups are enabled. Click to disable." : "Automatic backups are disabled. Click to enable."}</small>
						<button class="secondary backup">Backup Now</button>
					</div>
				`);

        userElement.find(".toggle").on("click", () => {
            window.ipcRenderer.send("toggle", user);
        });

        userElement.find(".backup").on("click", () => {
            userElement.find(".backup").text("Backing up...").prop("disabled", true);
            window.ipcRenderer.send("backup", user);

            setTimeout(() => {
                userElement.find(".backup").text("Backup Now").prop("disabled", false);
            }, 1000);
        });

        $(".results.users").append(userElement);
        if (!user.active) {
            isProtected = false;
        } else {
            someProtected = true;
        }
    });

    if (isProtected) {
        return $(".status")
            .text(data.length > 1 ? "Your Bitwarden accounts are protected with automatic backups." : "Your Bitwarden account is protected with automatic backups.")
            .css("color", "var(--ok)");
    } else if (someProtected && data.length > 1) {
        return $(".status").text("Some of your Bitwarden accounts are protected with automatic backups.").css("color", "var(--warn)");
    } else {
        return $(".status")
            .text(data.length > 1 ? "Your Bitwarden accounts are not protected with automatic backups." : "Your Bitwarden account is not protected with automatic backups.")
            .css("color", "var(--bad)");
    }
});

window.ipcRenderer.on("backups", (event, data) => {
    $(".results.backups").empty();

    if (data.length === 0) {
        return $(".results.backups").append('<p>No backups found in your storage location.</p>');
    }

    data.forEach((backup) => {
        const backupElement = $(`
					<div class="result">
						<small>Created At: <b>${new Date(backup.createdAt).toLocaleDateString()} at ${new Date(backup.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</b></small>
						<small >Location: ${backup.id}</small>
						<small >Size: ${backup.size} bytes</small>
						<button class="secondary restore">Restore</button>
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

        $("#folder").val(data.folder);
        $("#keeping").val(data.keeping);
        $("#fileName").val(data.fileName);
        $("#gd_enabled").prop("checked", !!data.gdrive?.enabled);
        $("#gd_clientId").val(data.gdrive?.clientId ?? "");
        $("#gd_clientSecret").val(data.gdrive?.clientSecret ?? "");
        $("#gd_folder").val(data.gdrive?.folder ?? "Bitwarden Backups");
        window.ipcRenderer.send("gdrive_status");

        let latestBackup = 0;

        for (const user of data.users) {
            if (user?.lastBackup && user.lastBackup > latestBackup) {
                latestBackup = user.lastBackup;
            }
        }

        if (latestBackup > 0) {
            $("#last_backup").text(`${new Date(latestBackup).toLocaleDateString()} at ${new Date(latestBackup).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
        } else {
            $("#last_backup").text("Never");
        }
    } catch {
        log.error("[Renderer] Failed to load settings from main process.");
        return;
    }
});

window.ipcRenderer.on("version", (event, res) => {
    try {
        if (res.upToDate) {
            $("#version").html(`Software version: v${res.currentVersion} (up-to-date)`);
        } else {
            $("#version").html(`Software version: v${res.currentVersion} (v${res.latestVersion} available - <u id='update_now' style='cursor: pointer;'>update now</u>)`);

            $("#update_now").on("click", () => {
                window.ipcRenderer.send("download_update");
            });
        }
    } catch (error) {
        log.warn("[Renderer] Unable to load version information, displaying generic version info:", error);

        if (res.currentVersion) {
            $("#version").html(`Software version: v${res.currentVersion} (unknown)`);
        } else {
            $("#version").html(`Warning: Your software may be outdated.`);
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

$("#save_settings").on("click", () => {
    const occurrence = $("#occurrence .selected").val();
    const folder = $("#folder").val();
    const keeping = $("#keeping").val();
    const fileName = $("#fileName").val();

    const gdrive = { enabled: $("#gd_enabled").prop("checked"), clientId: $("#gd_clientId").val().trim(), clientSecret: $("#gd_clientSecret").val().trim(), folder: $("#gd_folder").val().trim() || "Bitwarden Backups" };

    window.ipcRenderer.send("settings", { occurrence, folder, keeping, fileName, gdrive });
});

window.ipcRenderer.on("gdrive_status", (event, data) => {
    $("#gd_status").text(data.connected ? "Connected to Google Drive." : "Not connected.").css("color", data.connected ? "var(--ok)" : "");
    $("#gd_connect").text(data.connected ? "Reconnect" : "Connect Google Account");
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

        dropdown.find(".selected").attr("value", value).val(value).text(label);
        dropdown.removeClass("open");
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
        greeting = "Good morning";
    } else if (hour >= 12 && hour < 17) {
        greeting = "Good afternoon";
    } else {
        greeting = "Good evening";
    }

    $(".title").text(`${greeting}! 👋`);
});
