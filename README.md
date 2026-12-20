<h1 align="center">Bitwarden Auto-Backup Manager</h1>

<p align="center">Automatic, encrypted local backups for your Bitwarden vaults - without your master password.<br>Windows, macOS and Linux. <br><br> <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPLv3-blue.svg"></a><br><br> <a href="https://buymeacoffee.com/eckingerm"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="50"></a></p>

## Features

- Encrypted backups of your Bitwarden vaults, scheduled daily, weekly, or monthly.
- Configurable storage folder, **file name template** and **number of backups to keep** (e.g. always the last 5).
- Restore your vault from any backup (fully local, no internet needed).
- No master password required: your existing Bitwarden Desktop session is used.
- Multiple accounts, self-hosted servers and Vaultwarden supported.
- Optional **Google Drive upload**: users just click "Sign in with Google" (OAuth client built into the app, `drive.file` scope, refresh token in the OS keychain). Own OAuth credentials can optionally be entered under "Advanced". The same retention (keep newest N) applies on Drive.

### Google Drive setup (maintainer, one-time)

1. [Google Cloud Console](https://console.cloud.google.com/) → new project → enable **Google Drive API**.
2. OAuth consent screen: type *External*, add scope `.../auth/drive.file` (non-sensitive, no Google review needed), then **publish to "In production"** (otherwise refresh tokens expire after 7 days).
3. Credentials → *Create OAuth client ID* → type **Desktop app**.
4. Create `utils/gdriveClient.local.js` (gitignored, never committed) exporting `BUILTIN_CLIENT_ID` and `BUILTIN_CLIENT_SECRET` (see [utils/gdriveClient.js](utils/gdriveClient.js)). It is bundled into installers you build locally (`npm run dist`); CI builds without it have no built-in client, users then use "Advanced".
- Built-in updater: after each backup run the app checks GitHub Releases and asks whether to download the new version (SHA-256 verified).
- **English and German** UI, dialogs, notifications and error messages (Settings → Language; default follows the system language). New languages: add a dictionary to `utils/i18n.js`.
- Missed backups (PC was off) are caught up automatically, failed ones are retried with backoff, and you get a notification if a backup stays overdue.

## Requirements

You'll need the [Bitwarden Desktop app](https://bitwarden.com/download/#downloads-desktop) installed and logged in before using this tool. The app is used to discover your logged-in accounts and securely authenticate with the Bitwarden API, allowing vault syncing without unsafely storing your master password.

> [!WARNING]
> **Linux users:** Snap and Flatpak installations of Bitwarden Desktop store credentials in an isolated keychain that cannot be accessed externally. If you encounter issues retrieving your refresh token, please install Bitwarden Desktop using a `.deb` or `.rpm` package instead.

> [!CAUTION]
> **This project currently supports personal Bitwarden accounts, utilizing the PBKDF2 KDF algorithm (Argon2id is not supported). You can [click here](https://vault.bitwarden.com/#/settings/security/security-keys) to view and update your current KDF configuration.**

## Installation

Download the installer for your platform from the [releases page](https://github.com/eckingerm/bitwarden-auto-backup-manager/releases), launch the app and configure your backup settings.

## Configuration

Everything can be set in the *Settings* tab or directly in `settings.json` (in the app's user-data folder: `%APPDATA%/Bitwarden Auto-Backup Manager` on Windows, `~/Library/Application Support/...` on macOS, `~/.config/...` on Linux):

| Key | Default | Meaning |
| --- | --- | --- |
| `occurrence` | `day` | `day`, `week` or `month` |
| `folder` | `~/Bitwarden Backups` | Where backups are stored (one sub-folder per account) |
| `fileName` | `bitwarden_encrypted_export_{datetime}` | File name template without `.json`. Tokens: `{datetime}` `{date}` `{time}` `{uid}`. A name without token is overwritten on each run. |
| `keeping` | `5` | Number of newest backups kept per account; older ones are deleted (locally and on Drive) |
| `gdrive` | disabled | `{enabled, clientId, clientSecret, folder}` for the Google Drive upload |

## Development

```
npm ci
npm start      # run the app
npm run lint
npm run dist   # build installers into dist/
```

Releases are built by GitHub Actions: bump `version` in `package.json`, then `git tag vX.Y.Z && git push --tags`.

## Credits

This project was made possible thanks to these projects:

- [`electron`](https://www.npmjs.com/package/electron) | The framework that powers this desktop app across Windows, macOS, and Linux!
- [`bitwarden/clients`](https://github.com/bitwarden/clients/tree/main/libs/common/src) | The Bitwarden client library (incl. `@bitwarden/sdk-internal`) is used for proper vault data formatting and compatibility.
- [`electron-builder`](https://www.npmjs.com/package/electron-builder) | Packages and builds native installers for all supported platforms.
- [`electron-log`](https://www.npmjs.com/package/electron-log) | Handles logging throughout the app for debugging and diagnostics.
- [`jquery`](https://www.npmjs.com/package/jquery) | Used throughout the front-end UI for updating the UI and event handling.

... and much more (refer to the **package.json** for more information)!

## License

GPL-3.0, see [LICENSE](LICENSE). The license cannot be changed to a more permissive one because the project is derived from GPL-3.0 code (it also bundles Bitwarden's GPL-3.0 client libraries, see [libs/BW.LICENSE](libs/BW.LICENSE)).

This project is a fork of [brianwalczak/Bitwarden-Auto-Backup-Manager](https://github.com/brianwalczak/Bitwarden-Auto-Backup-Manager) (GPL-3.0) and continues its history.

## FAQ

### Why do I need the Bitwarden Desktop app?

Bitwarden Desktop is used to access your logged-in accounts and their configuration, which allows this tool to communicate with the Bitwarden API and sync your vault.

### Can I manage multiple Bitwarden accounts?

Yes! You can set up automatic and manual backups for multiple accounts. Just make sure each one is logged in through the Bitwarden Desktop app first.

### Will backups run if my computer is off?

No, you will **not** receive backups if your computer isn't turned on. The app needs to be running in the background to create backups.

### Do I need an internet connection?

An internet connection is **only** required for creating backups, because your vault needs to be synced via the Bitwarden API. Restoring from an existing backup file works entirely offline.

### Why are some of my older backups being removed?

Looks like your maximum backup threshold has been reached and your old backups are being deleted to free up space for new ones. To modify this limit, open settings and update the number under _"Number of backups to keep"_.

### Why isn't this built into Bitwarden Desktop by default?

The answer is, nobody knows! There currently is no way to create automatic backups in the Bitwarden Desktop app, which is why this tool exists. If you'd like to submit your feedback directly to Bitwarden, you can click <a href='https://bitwarden.com/contact/'>here</a>.

### How can I stay informed of future updates?

The app checks GitHub Releases on launch and after every backup run, and asks whether to download a newer version.

### How can I report a bug or give feedback?

Open an issue on the [issues page](https://github.com/eckingerm/bitwarden-auto-backup-manager/issues).
