# Windows desktop verification

## Checked on the development PC

- The workspace build, type check, lint, test suite and smoke test passed. The existing suite ran 954 tests.
- Rust compiled for Windows x64. Four unit tests cover all eight startup choices, Windows token protection, local network defaults and remote pairing validation. Clippy passed with warnings treated as errors.
- The staged runtime worked from a temporary folder containing spaces outside the checkout. The website served built assets, accepted a local pairing and reopened the same database. A real agent connected to a fresh test Hub. A second launch reused the Hub and machine identity.
- A competing server reported a port conflict. Invalid initial credentials failed. After an admin password change and restart, both the old named login and the old password-only login failed. The new password worked.
- The hidden controller launched a website, accepted a duplicate sign-in invocation and exited via its shutdown command. The test used a temporary Windows profile directory.
- The installed controller matched the release executable by SHA-256. Its startup shortcut targeted the installed executable with `--signin`. The live health check reported one machine online.

## Remaining Windows acceptance checks

Use a disposable Windows account for tests that change sign-in settings or replace an installed version.

1. Install on a PC without developer tools. Complete all three setup modes. Check a fresh Cline profile and a configured one.
2. Sign out and in for each combination of tray, website and relay. Confirm that only checked components start and that no console flashes. Test relays connecting to local and external servers.
3. Restart the relay while a second PC remains connected. Stop during a cold Hub launch. Verify revoked credentials and an unavailable network produce different outcomes.
4. Test direct TLS and a reverse proxy from another device, including live WebSocket traffic. Check missing certificate files and a certificate name mismatch.
5. With the tray hidden, cause a port conflict. Select the notification while the controller is running and again after quitting. Verify a single settings window opens and user preferences are preserved.
6. Upgrade while a shared Hub runs. Verify user settings, machine identity and credentials persist. Test rollback and uninstall, including startup shortcut and notification registration cleanup.
