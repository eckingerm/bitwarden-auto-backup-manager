/* eslint-disable no-unused-vars */
// Renderer-side translations. The dictionary comes from the main process (see renderer/preload.js).
const t = (key, vars = {}) => (window.i18n.dict[key] ?? key).replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));

const formatDateTime = (ts) => new Date(ts).toLocaleString(window.i18n.lang, { dateStyle: "medium", timeStyle: "short" });

// Fills every element marked with data-i18n / data-i18n-placeholder
function applyI18n() {
    document.documentElement.lang = window.i18n.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => (el.textContent = t(el.dataset.i18n)));
    document.querySelectorAll("[data-i18n-title]").forEach((el) => (el.title = t(el.dataset.i18nTitle)));
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => (el.placeholder = t(el.dataset.i18nPlaceholder)));
}

applyI18n();
