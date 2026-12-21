# Privacy Policy — QuickActions for Proxmox Virtual Environment

**Last updated:** 2026-12-21

QuickActions for Proxmox Virtual Environment ("the extension") is a browser extension
that lets you monitor and control your own Proxmox VE server from your browser toolbar.
It is a self-hosted client: it talks directly to the Proxmox VE server you configure.

## Data the extension handles

The extension does not operate any backend service and does not include analytics,
advertising, tracking, or telemetry. It does not send any data to the developer or to
any third party.

- **Connection settings you enter:** Proxmox VE URL, API token ID, API token secret,
  backup storage name, and UI preferences (theme, sorting, auto-refresh interval).
  These are stored locally in your browser's extension storage
  (`chrome.storage.local` / `browser.storage.local`) and are not synchronized.
  The API token is sent only to the Proxmox VE server URL you configured, as an
  `Authorization` header, to perform the actions you trigger.
- **Proxmox VE data:** guest and host status, names, IDs, uptime, CPU/RAM/disk usage,
  temperature readings, and Proxmox version. This data is fetched directly from your
  configured Proxmox VE server when you open the popup or refresh. It is rendered in
  the extension UI and is not sent to the developer or any third party.

## Permissions

- **storage** — stores your connection settings and UI preferences locally.
- **Host permission for your Proxmox VE server** — requested at runtime only for the
  server origin you enter in the settings, so the extension can call that server's
  `/api2/json` endpoints. No access to other websites is requested.

## Data sharing and use

- The extension does **not** collect, sell, transfer, or share user data with third
  parties.
- User data is **not** used for advertising, profiling, or to determine
  creditworthiness or lending eligibility.
- User data is used only to provide the extension's single purpose: displaying the
  status of, and sending actions to, the Proxmox VE server you configured.
- Use of information handled by this extension complies with the Chrome Web Store
  User Data Policy, including the Limited Use requirements.

## Security and retention

- Credentials stay in local extension storage on your device. Communication with your
  Proxmox VE server uses the URL you enter; HTTPS is recommended. If your server uses
  a self-signed certificate, you must accept that certificate in your browser once.
- You can remove all stored settings at any time by clearing the extension's data or
  uninstalling the extension.

## Contact

Questions or requests about this policy: open an issue at
<https://github.com/AndiAtom/quickactions-for-proxmox/issues>.
