use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::ptr::null_mut;
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
pub fn home() -> PathBuf {
    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap()).join("Cline Remote")
}
pub fn exe() -> PathBuf {
    std::env::current_exe().unwrap()
}
pub fn log(s: &str) {
    let path = home().join("events.log");
    if path.metadata().is_ok_and(|m| m.len() > 1_000_000) {
        let _ = fs::rename(&path, home().join("events.old.log"));
    }
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{:?} {}", std::time::SystemTime::now(), s);
    }
}
pub fn protect(data: &[u8], lock: bool) -> Result<Vec<u8>, String> {
    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as _,
        };
        let mut out = std::mem::zeroed();
        let n = null_mut();
        let ok = if lock {
            CryptProtectData(&input, n, null_mut(), null_mut(), null_mut(), 1, &mut out)
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                1,
                &mut out,
            )
        };
        if ok == 0 {
            return Err("Windows could not access the pairing token".into());
        }
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData as _);
        Ok(bytes)
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Config {
    pub auto: [bool; 3],
    pub enabled: [bool; 2],
    pub host: String,
    pub port: String,
    pub url: String,
    pub proxy: bool,
    pub cert: String,
    pub key: String,
    pub name: String,
    pub remote: String,
    pub secret: String,
    pub id: String,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            auto: [true; 3],
            enabled: [true; 2],
            host: "127.0.0.1".into(),
            port: "8080".into(),
            url: String::new(),
            proxy: false,
            cert: String::new(),
            key: String::new(),
            name: std::env::var("COMPUTERNAME").unwrap_or("PC".into()),
            remote: String::new(),
            secret: String::new(),
            id: String::new(),
        }
    }
}
impl Config {
    pub fn sign_in(&self) -> [bool; 2] {
        [
            self.auto[1] && self.enabled[0],
            self.auto[2] && self.enabled[1],
        ]
    }
    pub fn load() -> Result<Self, String> {
        let data = fs::read(home().join("settings.json")).map_err(|e| e.to_string())?;
        serde_json::from_slice(&data).map_err(|e| e.to_string())
    }
    pub fn persist(&self) -> Result<(), String> {
        let path = home().join("settings.tmp");
        fs::write(&path, serde_json::to_vec_pretty(self).unwrap())
            .and_then(|_| fs::rename(path, home().join("settings.json")))
            .map_err(|e| e.to_string())
    }
    pub fn token(&mut self, t: &str) -> Result<(), String> {
        if !t.starts_with("crp_") {
            return Err("Invalid pairing token".into());
        }
        self.secret = STANDARD.encode(protect(t.as_bytes(), true)?);
        Ok(())
    }
    pub fn local_url(&self) -> String {
        let host = match self.host.as_str() {
            "0.0.0.0" => "127.0.0.1",
            "::" => "[::1]",
            v => v,
        };
        format!("http://{}:{}", host, self.port)
    }
    pub fn web(&self) -> String {
        if !self.url.is_empty() {
            self.url.clone()
        } else {
            self.local_url()
        }
    }
    pub fn address(&self) -> String {
        if !self.remote.is_empty() {
            self.remote.clone()
        } else if !self.cert.is_empty() {
            self.url.clone()
        } else {
            self.local_url()
        }
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.enabled[0] {
            if self.port.parse::<u16>().unwrap_or(0) == 0 || self.host.is_empty() {
                return Err("Enter an address and port (1–65535)".into());
            }
            if !self.url.is_empty() && !secure(&self.url) {
                return Err("Enter an HTTPS public URL".into());
            }
            if !self.cert.is_empty() || !self.key.is_empty() {
                if self.proxy
                    || !secure(&self.url)
                    || !Path::new(&self.cert).is_file()
                    || !Path::new(&self.key).is_file()
                {
                    return Err("Direct HTTPS requires a public HTTPS URL, certificate and key, with proxy off".into());
                }
            } else if self.proxy {
                if !secure(&self.url) {
                    return Err("Enter the proxy HTTPS address".into());
                }
            } else if !matches!(self.host.as_str(), "127.0.0.1" | "localhost" | "::1")
                || !self.url.is_empty()
            {
                return Err("Use localhost or configure HTTPS or a reverse proxy".into());
            }
        }
        if self.enabled[1] {
            if self.name.is_empty() {
                return Err("Enter the PC name".into());
            }
            if !self.remote.is_empty()
                && !(secure(&self.remote)
                    || self.remote.starts_with("http://localhost:")
                    || self.remote.starts_with("http://127.0.0.1:"))
            {
                return Err("Enter an HTTPS server address".into());
            }
            if (!self.remote.is_empty() || !self.enabled[0]) && self.secret.is_empty() {
                return Err("Enter a pairing token for the existing website".into());
            }
        }
        Ok(())
    }
}
fn secure(s: &str) -> bool {
    s.starts_with("https://") && s.len() > 8 && !s.contains([' ', '@', '\\', '?', '#'])
}
pub fn startup(c: &Config) -> Result<(), String> {
    let path = PathBuf::from(std::env::var_os("APPDATA").unwrap())
        .join("Microsoft/Windows/Start Menu/Programs/Startup/Cline Remote.lnk");
    if !c.auto.contains(&true) {
        if path.exists() {
            fs::remove_file(path).map_err(|e| e.to_string())?
        }
        return Ok(());
    }
    let status=ps().env("CR_EXE",exe()).env("CR_LNK",path).arg("$ErrorActionPreference='Stop'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CR_LNK); $s.TargetPath=$env:CR_EXE; $s.Arguments='--signin'; $s.Save()").status();
    if !status.is_ok_and(|s| s.success()) {
        return Err("Could not save the Windows startup shortcut".into());
    }
    Ok(())
}
fn ps() -> Command {
    let mut cmd = Command::new(
        PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    );
    cmd.creation_flags(0x08000000)
        .args(["-NoProfile", "-NonInteractive", "-Command"]);
    cmd
}
pub fn notify(text: String) {
    thread::spawn(move || {
        let r=ps().env("CR_MESSAGE",text).arg(r#"$ErrorActionPreference='Stop'
[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime] > $null
$x=[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]::new()
$x.LoadXml('<toast activationType="protocol" launch="clineremote-settings:open"><visual><binding template="ToastGeneric"><text>Cline Remote</text><text>Problem</text></binding></visual></toast>')
$x.GetElementsByTagName('text').Item(1).InnerText=$env:CR_MESSAGE
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('ClineRemote.Desktop').Show([Windows.UI.Notifications.ToastNotification]::new($x))"#).status();
        if !r.is_ok_and(|x| x.success()) {
            log("Notification unavailable")
        }
    });
}

pub struct Worker {
    child: Child,
    events: mpsc::Receiver<Value>,
    pub stopping: Option<Instant>,
}
impl Worker {
    pub fn launch(c: &Config, site: bool, password: &str) -> Result<Self, String> {
        let config = if site {
            json!({"website":true,"host":c.host,"port":c.port,"url":c.url,"cert":c.cert,"key":c.key,"proxy":c.proxy,"password":password,"data":home().join("website")})
        } else {
            let token = protect(
                &STANDARD.decode(&c.secret).map_err(|e| e.to_string())?,
                false,
            )?;
            json!({"name":c.name,"hubDir":home().join("hub"),"address":c.address(),"token":String::from_utf8(token).unwrap_or_default()})
        };
        let dir = exe().parent().unwrap().join("runtime");
        let mut command = Command::new(dir.join("node.exe"));
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().starts_with("CLINE_REMOTE_") {
                command.env_remove(key);
            }
        }
        let mut child = command
            .current_dir(&dir)
            .arg(dir.join("worker.mjs"))
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let out = child.stdout.take().unwrap();
        let (tx, events) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if let Some(v) = line
                    .strip_prefix("@tray ")
                    .and_then(|s| serde_json::from_str(s).ok())
                {
                    if tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        let mut worker = Self {
            child,
            events,
            stopping: None,
        };
        worker.send(config)?;
        Ok(worker)
    }
    pub fn send(&mut self, data: Value) -> Result<(), String> {
        writeln!(self.child.stdin.as_mut().unwrap(), "{data}").map_err(|e| e.to_string())
    }
    pub fn stop(&mut self) {
        if self.stopping.is_none() {
            self.stopping = Some(Instant::now());
            let _ = self.send(json!({"stop":true}));
        }
    }
    pub fn poll(&mut self) -> (bool, Vec<Value>) {
        if self
            .stopping
            .is_some_and(|s| s.elapsed() > Duration::from_secs(10))
        {
            let _ = self.child.kill();
        }
        let ended = self.child.try_wait().ok().flatten().is_some();
        (ended, self.events.try_iter().collect())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_eight_startup_combinations() {
        for bits in 0..8 {
            let c = Config {
                auto: [bits & 1 != 0, bits & 2 != 0, bits & 4 != 0],
                ..Config::default()
            };
            assert_eq!(c.sign_in(), [bits & 2 != 0, bits & 4 != 0]);
            assert_eq!(c.auto.contains(&true), bits != 0);
            assert_eq!(c.auto[0], bits % 2 == 1);
        }
    }
    #[test]
    fn credentials_round_trip_under_current_user() {
        let mut c = Config::default();
        c.token("crp_test_credential").unwrap();
        assert!(!serde_json::to_string(&c).unwrap().contains("crp_test"));
        assert_eq!(
            protect(&STANDARD.decode(c.secret).unwrap(), false).unwrap(),
            b"crp_test_credential"
        );
    }
    #[test]
    fn local_only_until_https_configured() {
        let mut c = Config {
            enabled: [true, false],
            ..Config::default()
        };
        assert!(c.validate().is_ok());
        c.host = "0.0.0.0".into();
        assert!(c.validate().is_err());
        c.proxy = true;
        c.url = "https://cline.example.com".into();
        assert!(c.validate().is_ok());
        assert_eq!(c.address(), "http://127.0.0.1:8080");
        assert_eq!(c.web(), c.url);
        c.port = "0".into();
        assert!(c.validate().is_err());
    }
    #[test]
    fn relay_only_requires_pairing() {
        let mut c = Config {
            enabled: [false, true],
            remote: "https://cline.example.com".into(),
            ..Config::default()
        };
        assert!(c.validate().is_err());
        c.token("crp_test").unwrap();
        assert!(c.validate().is_ok());
        c.remote = "http://example.com".into();
        assert!(c.validate().is_err());
    }
}
