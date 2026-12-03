# Joyhouse product account

Workbench 0.4.4 / shared desktop core 0.1.2 introduce a desktop-only Joyhouse account launcher in the official `settings.launcher` slot. Native DeepSeek account settings remain responsible for model access.

- Login: select 登录 Joyhouse / Sign in to Joyhouse. The system browser opens app.joyhouse.chat. Sign in with WeChat, check the account and enter the eight-character desktop code. Native polling updates the menu with the display name.
- Account: open app `/account` to view and revoke authorized desktops. Each edition and dev/release installation stores its own credential. Log out revokes that credential and clears only the product account file.
- Feedback: opens app `/feedback?product=life|work`. Users submit text and an optional screenshot there. No logs or conversation data are sent automatically.
- Model accounts, library device connections and enterprise grants remain independent; signing in never enables sync or grants data access.

Native credential files are private application data (Unix directory 0700/file 0600), not a keychain integration. Network failures preserve credentials for retry. The host only opens fixed HTTPS paths; tokens never enter URLs or iframe payloads. Expiry, browser consent and the server-side protocol belong to the cloud service, which is not public.

Browser/OS authorization has not been manually verified in this session; component, native and HTTP tests are separate evidence. Restart `pnpm desktop:dev` after updating the application; a web hot reload alone cannot register new native commands.
