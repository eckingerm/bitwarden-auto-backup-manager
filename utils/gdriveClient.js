// Google OAuth client ("Desktop app" type) used for "Sign in with Google", so users only have to click one button.
// The credentials are NOT stored in the repository: put them in utils/gdriveClient.local.js (gitignored), which is
// bundled into locally built installers:
//
//     export const BUILTIN_CLIENT_ID = "...apps.googleusercontent.com";
//     export const BUILTIN_CLIENT_SECRET = "GOCSPX-...";
//
// Environment variables BWABM_GOOGLE_CLIENT_ID / BWABM_GOOGLE_CLIENT_SECRET also work (development).
// Without any of these, users can still enter their own client under Settings -> Google Drive -> Advanced.
let local = {};
try {
    local = await import("./gdriveClient.local.js");
} catch {
    // no local credentials file in this build
}

export const BUILTIN_CLIENT_ID = process.env.BWABM_GOOGLE_CLIENT_ID || local.BUILTIN_CLIENT_ID || "";
export const BUILTIN_CLIENT_SECRET = process.env.BWABM_GOOGLE_CLIENT_SECRET || local.BUILTIN_CLIENT_SECRET || "";
