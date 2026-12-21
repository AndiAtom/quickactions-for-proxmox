/**
 * options.js — settings page logic
 *
 * - Loads/saves the configuration (extension storage)
 * - Requests host permission for the entered PVE URL
 *   (optional_host_permissions → permissions.request)
 * - Connection test against PVE
 * - Backup storage dropdown from PVE (content filter "backup")
 */

// --- Cross-browser API namespace ---
// Firefox: `browser` (promise-based). Chromium: `chrome` (promise-based for
// the APIs used here in modern versions); newer Chromium also has `browser`.
const ext = globalThis.browser ?? globalThis.chrome;

// --- DOM References ---
const elPveUrl = document.getElementById("pve-url");
const elTokenId = document.getElementById("api-token-id");
const elTokenSecret = document.getElementById("api-token-secret");
const elBackupStorage = document.getElementById("backup-storage");
const elTheme = document.getElementById("theme");
const elSortBy = document.getElementById("sort-by");
const elStatusFirst = document.getElementById("status-first");
const elRefreshInterval = document.getElementById("refresh-interval");
const elTestConnection = document.getElementById("test-connection");
const elTestResult = document.getElementById("test-result");
const elSave = document.getElementById("save");
const elSaveStatus = document.getElementById("save-status");

/**
 * Sends a message to the service worker.
 * @param {Object} message
 * @returns {Promise<Object>}
 */
function sendMessage(message) {
  return ext.runtime.sendMessage(message);
}

/**
 * Normalizes and validates a PVE URL.
 * Trims whitespace, strips trailing slashes and only accepts http(s) URLs.
 * @param {string} value
 * @returns {string|null} - normalized URL, or null if invalid
 */
function normalizePveUrl(value) {
  if (typeof value !== "string") return null;

  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
  } catch {
    return null;
  }

  return trimmed;
}

/**
 * Extracts the origin (scheme + host + port) from an http(s) URL.
 * @param {string} url
 * @returns {string|null} - e.g. "https://pve.example.com:8006"
 */
function extractOrigin(url) {
  if (typeof url !== "string") return null;

  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Reads and validates the connection fields from the form.
 * @returns {{pveUrl?: string, tokenId?: string, tokenSecret?: string, error?: string}}
 */
function readConnectionForm() {
  const rawPveUrl = elPveUrl.value.trim();
  const tokenId = elTokenId.value.trim();
  const tokenSecret = elTokenSecret.value.trim();

  if (!rawPveUrl || !tokenId || !tokenSecret) {
    return { error: "Please fill in all connection details" };
  }

  const pveUrl = normalizePveUrl(rawPveUrl);
  if (!pveUrl) {
    return { error: "Invalid PVE URL — must be a valid http:// or https:// address" };
  }

  return { pveUrl, tokenId, tokenSecret };
}

/**
 * Builds a config object from validated connection fields and the form state.
 * @param {string} pveUrl - normalized PVE URL
 * @param {string} tokenId
 * @param {string} tokenSecret
 * @returns {Object}
 */
function buildConfig(pveUrl, tokenId, tokenSecret) {
  return {
    pveUrl,
    apiTokenId: tokenId,
    apiTokenSecret: tokenSecret,
    backupStorage: elBackupStorage.value || "",
    theme: elTheme.value,
    sortBy: elSortBy.value,
    statusFirst: elStatusFirst.checked,
    refreshInterval: Number(elRefreshInterval.value)
  };
}

/**
 * Requests the host permission for the specified PVE URL.
 * Must be called from a user gesture (click).
 * @param {string} pveUrl
 * @returns {Promise<boolean>} - true if the permission is granted
 */
async function requestHostPermission(pveUrl) {
  const origin = extractOrigin(pveUrl);
  if (!origin) return false;

  const granted = await ext.permissions.request({ origins: [origin + "/*"] });
  return granted;
}

/**
 * Revokes all currently granted optional host permissions.
 * (Future URL changes get their own permission.)
 */
async function revokeAllHostPermissions() {
  const current = await ext.permissions.getAll();
  if (current.origins && current.origins.length > 0) {
    await ext.permissions.remove({ origins: current.origins });
  }
}

/**
 * Loads the stored config and fills the form fields.
 */
async function loadConfig() {
  try {
    const res = await sendMessage({ action: "getConfig" });
    if (res && res.success && res.data) {
      const config = res.data;
      elPveUrl.value = config.pveUrl || "";
      elTokenId.value = config.apiTokenId || "";
      elTokenSecret.value = config.apiTokenSecret || "";
      elBackupStorage.value = config.backupStorage || "";
      elTheme.value = config.theme || "dark";
      applyTheme(elTheme.value);
      elSortBy.value = config.sortBy || "name";
      elStatusFirst.checked = config.statusFirst !== false; // default: true
      elRefreshInterval.value = String(config.refreshInterval !== undefined ? config.refreshInterval : 30);

      // Enable the storage dropdown if already configured
      if (config.pveUrl && config.apiTokenId && config.apiTokenSecret) {
        elBackupStorage.disabled = false;
        await loadBackupStorages(config.backupStorage);
      }
    } else if (res && res.error) {
      showStatus(`Loading failed: ${res.error}`, "error");
    }
  } catch (err) {
    showStatus(`Loading failed: ${err.message}`, "error");
  }
}

/**
 * Tests the connection to PVE using the current (unsaved) form values.
 * The stored config is not modified.
 */
async function testConnection() {
  elTestResult.textContent = "";
  elTestResult.className = "test-result";

  elTestConnection.disabled = true;
  elTestConnection.textContent = "Testing...";

  try {
    const { pveUrl, tokenId, tokenSecret, error } = readConnectionForm();
    if (error) {
      showTestResult(error, "error");
      return;
    }

    // 1. Request the host permission FIRST (Chrome requires the click's user gesture)
    const granted = await requestHostPermission(pveUrl);
    if (!granted) {
      showTestResult("Host permission denied — the add-on does not work without access to the PVE URL", "error");
      return;
    }

    // 2. Test the connection with the form config (not persisted by background)
    const config = buildConfig(pveUrl, tokenId, tokenSecret);
    const res = await sendMessage({ action: "testConnection", config });
    if (res && res.success) {
      const count = Array.isArray(res.data) ? res.data.length : 0;
      showTestResult(`✓ Connection OK — ${count} resources found`, "success");
      elBackupStorage.disabled = false;
      await loadBackupStorages(elBackupStorage.value, config);
    } else {
      showTestResult(`✗ ${res && res.error ? res.error : "Connection test failed"}`, "error");
    }
  } catch (err) {
    showTestResult(`✗ ${err.message}`, "error");
  } finally {
    elTestConnection.disabled = false;
    elTestConnection.textContent = "🔌 Test connection";
  }
}

/**
 * Loads available backup storages from PVE and fills the dropdown.
 * @param {string} [currentVal] - restore the currently selected value
 * @param {Object} [overrideConfig] - use this config instead of the stored one
 */
async function loadBackupStorages(currentVal, overrideConfig) {
  try {
    const message = { action: "getBackupStorages" };
    if (overrideConfig) {
      message.config = overrideConfig;
    }

    const res = await sendMessage(message);
    if (res && res.success) {
      // Static placeholder option, built without innerHTML to keep DOM insertion safe
      elBackupStorage.textContent = "";
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "— Please choose —";
      elBackupStorage.appendChild(placeholder);

      const storages = Array.isArray(res.data) ? res.data : [];
      storages.forEach(storage => {
        const opt = document.createElement("option");
        opt.value = storage.storage;
        opt.textContent = `${storage.storage} (${storage.type})`;
        elBackupStorage.appendChild(opt);
      });
      elBackupStorage.value = currentVal || "";
    } else {
      showStatus(`Loading storages failed: ${res && res.error ? res.error : "Unknown error"}`, "error");
    }
  } catch (err) {
    showStatus(`Loading storages failed: ${err.message}`, "error");
  }
}

/**
 * Saves the current configuration (+ host permission for the URL).
 */
async function saveConfig() {
  const { pveUrl, tokenId, tokenSecret, error } = readConnectionForm();
  if (error) {
    showStatus(error, "error");
    return;
  }

  const newOrigin = extractOrigin(pveUrl);
  if (!newOrigin) {
    showStatus("Invalid PVE URL — must be a valid http:// or https:// address", "error");
    return;
  }

  const originalLabel = elSave.textContent;
  elSave.disabled = true;
  elSave.textContent = "Saving...";

  try {
    // Request the host permission FIRST (Chrome requires the click's user gesture)
    const granted = await requestHostPermission(pveUrl);
    if (!granted) {
      showStatus("Host permission denied — configuration not saved", "error");
      return;
    }

    // Remember the previously configured origin to release its permission later
    let oldOrigin = null;
    try {
      const oldRes = await sendMessage({ action: "getConfig" });
      if (oldRes && oldRes.success && oldRes.data) {
        oldOrigin = extractOrigin(oldRes.data.pveUrl || "");
      }
    } catch {
      // Best-effort only — a missing old config must not block saving
    }

    const config = buildConfig(pveUrl, tokenId, tokenSecret);
    const res = await sendMessage({ action: "saveConfig", config });
    if (!res || !res.success) {
      showStatus(`Saving failed: ${res && res.error ? res.error : "Unknown error"}`, "error");
      return;
    }

    // Release the old origin's host permission if the URL moved (best-effort)
    if (oldOrigin && oldOrigin !== newOrigin) {
      try {
        await ext.permissions.remove({ origins: [oldOrigin + "/*"] });
      } catch {
        // Ignore — revocation is best-effort and must not fail the save
      }
    }

    elPveUrl.value = pveUrl;
    showStatus("Saved ✓", "success");
  } catch (err) {
    showStatus(`Saving failed: ${err.message}`, "error");
  } finally {
    elSave.disabled = false;
    elSave.textContent = originalLabel;
  }
}

// --- Status timer ---
let saveStatusTimer = null;

/**
 * Shows a status message.
 * @param {string} msg
 * @param {string} type - "success" or "error"
 */
function showStatus(msg, type) {
  if (saveStatusTimer !== null) {
    clearTimeout(saveStatusTimer);
  }
  elSaveStatus.textContent = msg;
  elSaveStatus.className = `save-status ${type || ""}`;
  const timerId = setTimeout(() => {
    // Ignore stale callbacks — only the latest timer may clear the status
    if (saveStatusTimer !== timerId) return;
    elSaveStatus.textContent = "";
    elSaveStatus.className = "save-status";
    saveStatusTimer = null;
  }, 4000);
  saveStatusTimer = timerId;
}

/**
 * Shows the connection test result.
 * @param {string} msg
 * @param {string} type
 */
function showTestResult(msg, type) {
  elTestResult.textContent = msg;
  elTestResult.className = `test-result ${type || ""}`;
}

/**
 * Applies the theme to the options page.
 * @param {string} theme - "dark" | "light" | "nord" | "oled" | "dracula" |
 *                         "catppuccin" | "tokyo-night" | "solarized-dark" |
 *                         "monochrome"
 */
function applyTheme(theme) {
  document.body.classList.toggle("theme-light", theme === "light");
  document.body.classList.toggle("theme-nord", theme === "nord");
  document.body.classList.toggle("theme-oled", theme === "oled");
  document.body.classList.toggle("theme-dracula", theme === "dracula");
  document.body.classList.toggle("theme-catppuccin", theme === "catppuccin");
  document.body.classList.toggle("theme-tokyo-night", theme === "tokyo-night");
  document.body.classList.toggle("theme-solarized-dark", theme === "solarized-dark");
  document.body.classList.toggle("theme-monochrome", theme === "monochrome");
}

// --- Event Listeners ---
elSave.addEventListener("click", saveConfig);
elTestConnection.addEventListener("click", testConnection);

// Live theme preview when the dropdown changes
elTheme.addEventListener("change", () => applyTheme(elTheme.value));

// --- Init ---
loadConfig();
