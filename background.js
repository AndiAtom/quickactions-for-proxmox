/**
 * background.js — Service Worker (Manifest V3)
 *
 * Central API communication with Proxmox VE (PVE 9, /api2/json).
 * Receives messages from the popup/options page, executes API calls,
 * returns the results.
 *
 * PVE 9 specifics (verified live):
 *   - Token-Auth via Authorization-Header funktioniert
 *   - storage?type=backup does NOT exist in PVE 9 → instead,
 *     list /storage and filter by content "backup"
 *   - the vzdump parameter is called "vmid" (singular, comma-separated)
 */

// Cross-browser API namespace: Firefox exposes `browser` (promise-based),
// Chromium exposes `chrome` (promise-based for all APIs used here since 95+).
// Newer Chromium also ships a `browser` alias, but older builds only have `chrome`.
const ext = globalThis.browser ?? globalThis.chrome;

// --- Default config ---
// Deliberately empty: no defaults for URLs/nodes — the user configures their own
// PVE instance in the options (AMO-compliant, nothing hardcoded).
const DEFAULT_CONFIG = {
  pveUrl: "",         // e.g. "https://pve.example.com:8006"
  apiTokenId: "",     // Format: USER@REALM!TOKENID
  apiTokenSecret: "",
  backupStorage: "",  // PVE storage name for vzdump
  theme: "dark",      // "dark" | "light"
  sortBy: "name",    // "name" (alphabetical) | "vmid" (by ID) | "status" (by status)
  statusFirst: true,  // sort running guests first
  refreshInterval: 30 // auto-refresh in seconds; 0 = off
};

// --- Config normalization ---
const VALID_THEMES = ["dark", "light", "nord", "oled", "dracula", "catppuccin", "tokyo-night", "solarized-dark", "monochrome"];
const VALID_SORT_OPTIONS = ["name", "vmid", "status"];

/**
 * Normalizes a PVE base URL: trims whitespace, strips trailing slashes,
 * accepts only http:// or https:// URLs. Invalid/empty input → "".
 * @param {*} value
 * @returns {string}
 */
function normalizePveUrl(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  return trimmed.replace(/\/+$/, "");
}

/** Trims a string field; non-strings fall back to "". */
function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Normalizes a raw config object and fills missing/invalid values from DEFAULT_CONFIG.
 * @param {Object} raw
 * @returns {Object}
 */
function normalizeConfig(raw) {
  const merged = { ...DEFAULT_CONFIG, ...(raw && typeof raw === "object" ? raw : {}) };
  const parsedRefresh = Number.parseInt(merged.refreshInterval, 10);
  return {
    pveUrl: normalizePveUrl(merged.pveUrl),
    apiTokenId: normalizeString(merged.apiTokenId),
    apiTokenSecret: normalizeString(merged.apiTokenSecret),
    backupStorage: normalizeString(merged.backupStorage),
    theme: VALID_THEMES.includes(merged.theme) ? merged.theme : DEFAULT_CONFIG.theme,
    sortBy: VALID_SORT_OPTIONS.includes(merged.sortBy) ? merged.sortBy : DEFAULT_CONFIG.sortBy,
    statusFirst: typeof merged.statusFirst === "boolean" ? merged.statusFirst : DEFAULT_CONFIG.statusFirst,
    refreshInterval: Number.isNaN(parsedRefresh)
      ? DEFAULT_CONFIG.refreshInterval
      : Math.min(3600, Math.max(0, parsedRefresh))
  };
}

/**
 * Config cache with fallback — works around the MV3 event page problem:
 * After the idle timeout (~30s) the background page wakes up on the next
 * message handler. Storage reads on a cold start can be stale/empty
 * → auth header missing → PVE answers 401 (user field empty in the log).
 * Solution: re-cache the config on wake-up + retry once on 401 with a fresh
 * config.
 */
let configCache = null;
const DEBUG = false; // true = console logs in the background worker (about:debugging → Inspect)

function debugLog(...args) {
  if (DEBUG) console.log("[QA]", ...args);
}

/**
 * Loads the stored configuration from extension storage.
 * Falls back to DEFAULT_CONFIG for missing values.
 * @param {boolean} [forceRefresh=true] - ignore the cache and reload
 * @returns {Promise<Object>}
 */
async function getConfig(forceRefresh = true) {
  if (!forceRefresh && configCache) return configCache;
  const stored = await ext.storage.local.get("pveConfig");
  configCache = normalizeConfig(stored.pveConfig || {});
  return configCache;
}

/**
 * Normalizes and persists the configuration, then refreshes the cache.
 * A non-empty but invalid PVE URL is rejected instead of being silently dropped.
 * @param {Object} raw
 * @returns {Promise<Object>} - normalized config
 */
async function saveConfig(raw) {
  const rawUrl = raw && raw.pveUrl != null ? raw.pveUrl : "";
  const rawUrlEmpty = typeof rawUrl === "string" && !rawUrl.trim();
  if (!rawUrlEmpty && !normalizePveUrl(rawUrl)) {
    throw new Error("Invalid PVE URL — must be a valid http:// or https:// URL");
  }
  const normalized = normalizeConfig(raw);
  await ext.storage.local.set({ pveConfig: normalized });
  configCache = normalized;
  return normalized;
}

// Reload the config cache when the event page wakes up
ext.runtime.onStartup.addListener(() => { configCache = null; });
// Patrol: also reload the cache on every top-level message received,
// since the page can sleep between messages (see the message handler below).

/**
 * Checks whether the configuration is sufficient for API calls.
 * @param {Object} config
 * @returns {boolean}
 */
function isConfigured(config) {
  return Boolean(config.pveUrl && config.apiTokenId && config.apiTokenSecret);
}

/**
 * Builds the Authorization header for Proxmox API token auth.
 * @param {Object} config
 * @returns {string} - "PVEAPIToken=USER@REALM!TOKENID=SECRET"
 */
function buildAuthHeader(config) {
  return `PVEAPIToken=${config.apiTokenId}=${config.apiTokenSecret}`;
}

const REQUEST_TIMEOUT_MS = 15000;

/**
 * Safely extracts an error detail from a failed PVE response.
 * Never throws on non-JSON bodies (e.g. a reverse-proxy HTML error page).
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function readErrorDetail(response) {
  const fallback = response.statusText || "";
  let text = "";
  try {
    text = await response.text();
  } catch {
    return fallback;
  }
  if (!text) return fallback;
  try {
    const body = JSON.parse(text);
    if (typeof body === "string") return body.trim() || fallback;
    if (body && typeof body === "object") {
      if (body.errors && typeof body.errors === "object") {
        const detail = Object.entries(body.errors)
          .map(([key, value]) => `${key}: ${value}`)
          .join("; ");
        if (detail) return detail;
      }
      if (body.message) return String(body.message);
      return fallback;
    }
  } catch {
    // Not JSON — fall back to raw body text below.
  }
  return text.trim() || fallback;
}

/**
 * Central fetch function for the Proxmox API — with timeout and 401 retry:
 * On auth errors the config is loaded fresh from storage once
 * (works around MV3 cold-start stale reads) and the request is retried.
 * @param {string} path - API path (without base URL), e.g. "/api2/json/cluster/resources"
 * @param {Object} options - fetch() options (method, body, etc.)
 * @param {Object} config - configuration (PVE URL, token)
 * @param {boolean} [isRetry=false] - internal retry marker
 * @param {boolean} [allowFreshConfigRetry=true] - false for explicit/unsaved
 *   configs (e.g. testConnection) so a 401 never falls back to stored settings
 * @returns {Promise<Object>} - parsed JSON response (data value)
 * @throws {Error} - on config, network, timeout, or API errors
 */
async function pveApiCall(path, options = {}, config, isRetry = false, allowFreshConfigRetry = true) {
  if (!isConfigured(config)) {
    throw new Error("Not configured — please enter the PVE URL and API token in the settings");
  }

  const url = `${config.pveUrl}${path}`;
  const headers = {
    "Authorization": buildAuthHeader(config),
    "Content-Type": "application/x-www-form-urlencoded"
  };

  debugLog("pveApiCall", options.method || "GET", path,
    "retry:", isRetry,
    "tokenLen:", (config.apiTokenId || "").length,
    "secretLen:", (config.apiTokenSecret || "").length);

  let response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    // credentials: 'omit' — deliberately NOT sending any cookies!
    // Otherwise the add-on silently authenticates via the PVE web UI session
    // (cookie auth), which lets GETs through but rejects POSTs with 401
    // without a CSRF token. The add-on shall authenticate via the API token ONLY.
    response = await fetch(url, {
      ...options,
      headers,
      credentials: "omit",
      signal: controller.signal
    });
  } catch (err) {
    if (controller.signal.aborted || (err && err.name === "AbortError")) {
      throw new Error(`Request to PVE timed out after 15s (${config.pveUrl})`);
    }
    // fetch throws on network errors (including TLS problems).
    // Most common cause: self-signed certificate without an accepted exception
    // in the Firefox profile (the URL must have been opened in the browser once).
    const reason = err && err.message ? err.message : String(err);
    throw new Error(`Connection to ${config.pveUrl} failed: ${reason}. ` +
      "Hint: for a self-signed certificate the URL must be opened and accepted in the browser once.");
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401) {
    // Retry once with a freshly loaded config (MV3 cold-start fix)
    if (!isRetry && allowFreshConfigRetry) {
      const freshConfig = await getConfig(true);
      if (isConfigured(freshConfig)) {
        debugLog("401 — retry with fresh config",
          "tokenLen:", (freshConfig.apiTokenId || "").length,
          "secretLen:", (freshConfig.apiTokenSecret || "").length);
        return pveApiCall(path, options, freshConfig, true);
      }
    }
    throw new Error("Authentication failed (401) — check the API token ID and secret");
  }

  if (response.status === 403) {
    // Permission problem, not a stale-config problem — do not retry.
    const detail = await readErrorDetail(response);
    throw new Error("Permission denied (403) — check the API token's role and permissions " +
      "(VM.Audit, VM.PowerMgmt, VM.Snapshot, VM.Backup, Datastore.AllocateSpace)" +
      (detail ? `: ${detail}` : ""));
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw new Error(`PVE API ${response.status}: ${detail || response.statusText}`);
  }

  let json;
  try {
    json = JSON.parse(await response.text());
  } catch {
    throw new Error(`Invalid JSON response from PVE API (${url})`);
  }
  // Proxmox wraps responses in { "data": [...] }
  return json && json.data !== undefined ? json.data : json;
}

/**
 * Loads all VMs/LXCs including status.
 * @param {Object} config
 * @param {boolean} [allowFreshConfigRetry=true]
 * @returns {Promise<Array>}
 */
async function getResources(config, allowFreshConfigRetry = true) {
  return pveApiCall("/api2/json/cluster/resources?type=vm", {}, config, false, allowFreshConfigRetry);
}

/**
 * Loads all storages and filters for backup-capable ones (content contains "backup").
 * PVE 9: /storage?type=backup no longer exists — content filter instead.
 * @param {Object} config
 * @param {boolean} [allowFreshConfigRetry=true]
 * @returns {Promise<Array>}
 */
async function getBackupStorages(config, allowFreshConfigRetry = true) {
  const storages = await pveApiCall("/api2/json/storage", {}, config, false, allowFreshConfigRetry);
  return storages.filter(s => (s.content || "").includes("backup"));
}

// --- Host (PVE node) system monitor ---

/**
 * Extracts the CPU package temperature from the lm-sensors JSON output
 * (field "sensorsOutput" of /nodes/{node}/status, PVE 9.2+, verified live).
 *
 * Structure: { "<chip>": { "Adapter": "...", "<feature>": { "tempN_input": 28.0, ... } } }
 * Strategy:
 *   1. Only known CPU chip drivers count (coretemp, k10temp, zenpower, cpu_thermal) —
 *      other chips (e.g. jc42 memory sensor) would report a misleading value.
 *   2. Within the chip: "Package id 0" / "Tctl" / "Tdie" first, then the first
 *      feature that has a tempN_input.
 *   3. No CPU chip found → null (the UI shows N/A instead of a wrong value).
 * @param {string} sensorsOutput - JSON string from lm-sensors (or null/undefined)
 * @returns {number|null} - temperature in °C, or null if not determinable
 */
function parseCpuTemp(sensorsOutput) {
  if (!sensorsOutput) return null;
  let chips;
  try {
    chips = JSON.parse(sensorsOutput);
  } catch {
    return null;
  }
  if (!chips || typeof chips !== "object") return null;

  /** Reads the first plausible tempN_input from a sensor feature. */
  const featureTemp = (feature) => {
    if (!feature || typeof feature !== "object") return null;
    for (const [key, value] of Object.entries(feature)) {
      if (/^temp\d+_input$/.test(key) && typeof value === "number" && value > 0 && value < 150) {
        return value;
      }
    }
    return null;
  };

  const cpuChipPattern = /coretemp|k10temp|zenpower|cpu_thermal/i;
  const preferredFeature = /^(Package id \d+|Tctl|Tdie)$/i;

  for (const [chip, data] of Object.entries(chips)) {
    if (!cpuChipPattern.test(chip)) continue;
    const features = Object.entries(data || {}).filter(([name]) => name !== "Adapter");

    // Preferred features first (CPU package temperature, not a single core)
    for (const [name, feature] of features) {
      if (preferredFeature.test(name)) {
        const temp = featureTemp(feature);
        if (temp !== null) return temp;
      }
    }
    // Fallback within the chip: first feature with a temperature
    for (const [, feature] of features) {
      const temp = featureTemp(feature);
      if (temp !== null) return temp;
    }
  }
  return null;
}

/**
 * Loads the PVE host(s) themselves — read-only system monitor data:
 * CPU, RAM and uptime from /nodes; rootfs disk usage, PVE version and
 * CPU temperature from /nodes/{node}/status (one call per node).
 * A failed /status call does NOT abort the others — the host entry
 * then renders with partial data (statusError set).
 * @param {Object} config
 * @returns {Promise<Array<Object>>} - [{ node, status, cpu, mem, maxmem,
 *   uptime, pveversion, disk: {used, total}|null, cpuTemp: number|null,
 *   statusError?: string }]
 */
async function getHostStatus(config) {
  const nodes = await pveApiCall("/api2/json/nodes", {}, config);
  const hosts = [];

  for (const n of nodes) {
    const host = {
      node: n.node,
      status: n.status || "unknown", // "online" | "offline" | "unknown"
      cpu: n.cpu || 0,
      mem: n.mem || 0,
      maxmem: n.maxmem || 0,
      uptime: n.uptime || 0,
      pveversion: null, // e.g. "pve-manager/9.2.24/66bc407c6d90a67a"
      disk: null,      // { used, total } — rootfs
      cpuTemp: null    // °C
    };

    if (n.status === "online") {
      try {
        const st = await pveApiCall(`/api2/json/nodes/${encodeURIComponent(n.node)}/status`, {}, config);
        if (st.rootfs && st.rootfs.total) {
          host.disk = { used: st.rootfs.used || 0, total: st.rootfs.total };
        }
        if (st.pveversion) host.pveversion = st.pveversion;
        host.cpuTemp = parseCpuTemp(st.sensorsOutput);
      } catch (err) {
        host.statusError = err.message; // partial data — entry still renders
      }
    }
    hosts.push(host);
  }
  return hosts;
}

// --- Input validation for guest actions ---
const POWER_ACTIONS = ["start", "stop", "reboot", "shutdown"];
const GUEST_TYPES = ["lxc", "qemu"];

/** Validates a node name and returns it trimmed. */
function validateNode(node) {
  if (typeof node !== "string" || !node.trim()) {
    throw new Error("Invalid node: must be a non-empty string");
  }
  return node.trim();
}

/** Validates a guest type ("lxc" or "qemu"). */
function validateGuestType(type) {
  if (!GUEST_TYPES.includes(type)) {
    throw new Error(`Invalid type: ${String(type)} (expected ${GUEST_TYPES.join(" or ")})`);
  }
  return type;
}

/** Validates a VMID (positive integer). */
function validateVmid(vmid) {
  if (!Number.isInteger(vmid) || vmid <= 0) {
    throw new Error("Invalid vmid: must be a positive integer");
  }
  return vmid;
}

/** Validates a non-empty string field and returns it trimmed. */
function validateNonEmptyString(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Invalid ${label}: must be a non-empty string`);
  }
  return value.trim();
}

/** Validates a power action command. */
function validatePowerCmd(cmd) {
  if (!POWER_ACTIONS.includes(cmd)) {
    throw new Error(`Invalid power action: ${String(cmd)} (expected ${POWER_ACTIONS.join(", ")})`);
  }
  return cmd;
}

/**
 * Executes a power action (start/stop/reboot/shutdown).
 * @param {Object} config
 * @param {string} node
 * @param {string} type - "lxc" or "qemu"
 * @param {number} vmid
 * @param {string} cmd - "start" | "stop" | "reboot" | "shutdown"
 */
async function doPowerAction(config, node, type, vmid, cmd) {
  const validNode = validateNode(node);
  validateGuestType(type);
  validateVmid(vmid);
  validatePowerCmd(cmd);
  await pveApiCall(`/api2/json/nodes/${encodeURIComponent(validNode)}/${type}/${vmid}/status/${cmd}`, { method: "POST" }, config);
}

/**
 * Creates a snapshot with an auto name — including collision retry.
 * Proxmox does not allow duplicate snapshot names per VM/LXC.
 * On collision (same second) a suffix -1, -2, ... is appended.
 * @param {Object} config
 * @param {string} node
 * @param {string} type
 * @param {number} vmid
 * @param {string} snapname - e.g. "qa-20260910-143000"
 */
async function createSnapshot(config, node, type, vmid, snapname) {
  const validNode = validateNode(node);
  validateGuestType(type);
  validateVmid(vmid);
  const baseName = validateNonEmptyString(snapname, "snapshot name");
  const maxRetries = 5;
  let currentName = baseName;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      await pveApiCall(`/api2/json/nodes/${encodeURIComponent(validNode)}/${type}/${vmid}/snapshot`, {
        method: "POST",
        body: `snapname=${encodeURIComponent(currentName)}`
      }, config);
      return; // success
    } catch (err) {
      // Detect collision: PVE reports 500 with "snapshot name already in use"
      const isCollision = err.message.includes("already in use") ||
                          err.message.includes("exist");
      if (isCollision && attempt < maxRetries) {
        currentName = `${baseName}-${attempt + 1}`;
        continue;
      }
      throw err; // other error, or retries exhausted
    }
  }
}

/**
 * Triggers ad-hoc vzdump backups — groups VMIDs by node
 * (cluster-safe: vzdump is a node endpoint, each VM lives on one node).
 * @param {Object} config
 * @param {Array<{node: string, vmid: number}>} vmList - [{node, vmid}, ...]
 * @param {string} storage - PVE storage name
 */
async function triggerBackup(config, vmList, storage) {
  if (!Array.isArray(vmList) || vmList.length === 0) {
    throw new Error("Invalid vmList: must be a non-empty array");
  }
  const validStorage = validateNonEmptyString(storage, "storage");
  const targets = vmList.map((vm) => {
    if (!vm || typeof vm !== "object") {
      throw new Error("Invalid vmList entry: expected { node, vmid }");
    }
    return {
      node: validateNode(vm.node),
      vmid: validateVmid(vm.vmid)
    };
  });

  // Group by node
  const byNode = {};
  for (const { node, vmid } of targets) {
    (byNode[node] = byNode[node] || []).push(vmid);
  }
  // One vzdump per node — PVE 9: the parameter is called "vmid" (singular, comma-separated)
  for (const [node, vmids] of Object.entries(byNode)) {
    await pveApiCall(`/api2/json/nodes/${encodeURIComponent(node)}/vzdump`, {
      method: "POST",
      body: `vmid=${encodeURIComponent(vmids.join(","))}&storage=${encodeURIComponent(validStorage)}&mode=snapshot&compress=zstd`
    }, config);
  }
}

// --- Message handler ---
// The popup and options page send messages to the service worker.
// Each message has an `action` property that selects the handler.

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Async handler — must return true for an async response
  (async () => {
    try {
      const config = await getConfig();

      switch (message.action) {
        case "getResources": {
          const data = await getResources(config);
          sendResponse({ success: true, data });
          break;
        }

        case "getHostStatus": {
          const data = await getHostStatus(config);
          sendResponse({ success: true, data });
          break;
        }

        case "powerAction": {
          const { node, type, vmid, powerAction } = message;
          await doPowerAction(config, node, type, vmid, powerAction);
          sendResponse({ success: true });
          break;
        }

        case "createSnapshot": {
          const { node, type, vmid, snapname } = message;
          await createSnapshot(config, node, type, vmid, snapname);
          sendResponse({ success: true });
          break;
        }

        case "triggerBackup": {
          const { vmList, storage } = message;
          await triggerBackup(config, vmList, storage);
          sendResponse({ success: true });
          break;
        }

        case "testConnection": {
          // Test the supplied config without saving it to storage.
          const testConfig = normalizeConfig(message.config);
          if (!isConfigured(testConfig)) {
            throw new Error("Not configured — please enter the PVE URL and API token in the settings");
          }
          const data = await getResources(testConfig, false);
          sendResponse({ success: true, data });
          break;
        }

        case "getBackupStorages": {
          const hasOverride = message.config != null;
          const storageConfig = hasOverride ? normalizeConfig(message.config) : config;
          const data = await getBackupStorages(storageConfig, !hasOverride);
          sendResponse({ success: true, data });
          break;
        }

        case "getConfig": {
          // Do not send the secret — it would only be needed to prefill the options page;
          // but the options page needs it to be able to leave it unchanged.
          sendResponse({ success: true, data: config });
          break;
        }

        case "saveConfig": {
          await saveConfig(message.config);
          sendResponse({ success: true });
          break;
        }

        default:
          sendResponse({ success: false, error: `Unknown action: ${message.action}` });
      }
    } catch (err) {
      sendResponse({ success: false, error: err.message });
    }
  })();

  return true; // Async response
});
