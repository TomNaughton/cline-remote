# Cline Remote for Windows

Run `desktop/dist/ClineRemote-Setup-x64.exe` on Windows x64. The installer includes the Rust controller, Node.js, the compiled website and the local Cline agent. You can keep a separate Docker server running if you choose **Relay only**.

## First launch

On a new installation, choose the components on **General**. Use **Network** for website ports, HTTPS or a reverse proxy. Use **Remote pairing** only to connect to another website.

After an upgrade, choosing **Open Cline Remote** in the installer starts the configured components in the tray. Left-click or right-click the icon to open its menu. Choose **Settings** or open **Cline Remote** from Start to edit the configuration. Windows sign-in uses your separate startup choices.

| What this PC does                     | Setup                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Hosts the website and runs Cline      | Check both components. Choose an admin password. Leave the other website URL and token blank for automatic pairing. |
| Hosts the website for other PCs       | Check Website only. Set an admin password and configure HTTPS for remote access.                                    |
| Connects Cline to an existing website | Check Relay only. Enter its HTTPS URL, a pairing token copied from **Machines → Add**, and a PC name.               |

Choose the three sign-in options, then select **Save and start**. Open the tray menu and select **Open Cline Remote**. For a new website, sign in as `admin` with the password you just chose. Leave the password and token fields blank on later saves to keep existing credentials.

Choose a workspace when you create each session. The relay can serve multiple projects on the same PC.

The website is the project's web server. Relay in the tray means the local agent. When both are on, wait for **Website · Running** and **Relay · Connected**. The first Hub launch can take several seconds. Configure Cline providers and workspace trust separately. See the [Cline prerequisites](../README.md#requirements-on-the-cline-machine).

## Startup and controls

- Choose **Show tray icon at Windows sign-in** to make the menu available. When clear, selected components run in the background. Open Cline Remote from Start to reveal the controls.
- Each component has its own **Start at Windows sign-in** option. The menu toggles save immediately. In Settings, use **Save and start** to apply changes and start enabled components. The checkboxes at the top enable components independently of their sign-in preferences.
- With all three sign-in options clear, nothing starts automatically. The app uses one shortcut in the current user's Startup folder. If Windows has disabled that entry, check **Settings → Apps → Startup**.
- **Stop** and **Restart** affect the current session. Restarting the website briefly disconnects its clients. **Quit** stops the processes the controller manages. The shared Cline Hub can continue running.

## Connections and recovery

The default website is local to this PC at `http://127.0.0.1:8080`. For an existing reverse proxy, enter the public HTTPS URL and select **Trust reverse proxy**. Restrict access to the listener to that trusted proxy. For direct HTTPS, enter a reachable listen address and the public HTTPS URL, certificate and private key file paths. See the [network guide](../README.md#exposing-it-safely).

If the port is occupied by a Docker server, use Relay only to keep its accounts and pairings, or choose another port for an independent website. A bundled website starts with its own database. Stop any old scheduled task or manual agent using the same pairing before enabling the tray relay.

Select an error notification to open Settings. Check **View logs** for the component involved. For a rejected pairing, sign into the website, rotate the machine token and paste the new token into Settings. If a local relay is waiting for its website, start Website from the tray.

Settings, the website database and logs live in `%LOCALAPPDATA%\Cline Remote`. Windows protects the pairing token for the current user. The existing Cline profile stays separate. Upgrades install versioned program files to avoid overwriting a running Hub. Uninstalling retains user data.

## Build and test

Use a Windows x64 development machine with Node.js 24, npm, the stable Rust MSVC toolchain, Visual Studio C++ build tools, and Inno Setup 6. From the repository root, run the following in PowerShell.

```powershell
npm ci
./desktop/build.ps1
cargo test --locked --manifest-path desktop/Cargo.toml
cargo clippy --manifest-path desktop/Cargo.toml --all-targets -- -D warnings
node desktop/smoke.mjs --standalone --hub --controller
```

The build runs the workspace build, stages production dependencies and the Node runtime, then compiles the Rust controller and installer. The staging script downloads the matching Node license if the local install omits it. Use a clean build directory for releases. The generated installer is unsigned.

The smoke test uses a temporary database, pairing and workspace. The optional flags copy the payload outside the checkout, exercise an isolated Hub, and test hidden controller startup. Controller tests skip while an existing desktop instance is running. See [verification notes](VERIFICATION.md).
