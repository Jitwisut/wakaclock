//! Delivery-only service. It reads the durable queue, never captures activity.
use fs2::FileExt;
use serde_json::{json, Value};
use std::{fs, io::Write, path::PathBuf, process::Command, time::Duration};
use wakaclock_core::{api_client::ApiClient, config::Config, queue::Queue};
const LABEL: &str = "com.atoaxis.wakaclock.delivery";
fn directory() -> Result<PathBuf, Box<dyn std::error::Error>> {
    Ok(dirs::home_dir()
        .ok_or("home directory unavailable")?
        .join(".wakaclock"))
}
fn manifest_path() -> Result<PathBuf, Box<dyn std::error::Error>> {
    if cfg!(target_os = "windows") {
        return crate::runtime_service::manifest("delivery");
    }
    let home = dirs::home_dir().ok_or("home directory unavailable")?;
    if cfg!(target_os = "macos") {
        Ok(home
            .join("Library/LaunchAgents")
            .join(format!("{LABEL}.plist")))
    } else {
        Ok(home.join(".config/systemd/user/wakaclock-delivery.service"))
    }
}
fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
pub fn status() -> Value {
    let Ok(dir) = directory() else {
        return json!({"running":false,"available":false});
    };
    let running = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(dir.join("delivery.lock"))
        .ok()
        .is_some_and(|file| file.try_lock_exclusive().is_err());
    let state = fs::read(dir.join("delivery-state.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    json!({"running":running,"installed":manifest_path().is_ok_and(|path|path.exists()),"state":state,"paused_by_user":wakaclock_core::runtime::paused("delivery")})
}
#[cfg(target_os = "macos")]
struct DeliveryWake {
    socket: tokio::net::UnixDatagram,
    path: PathBuf,
}

#[cfg(target_os = "macos")]
impl DeliveryWake {
    fn bind(queue_directory: &std::path::Path) -> std::io::Result<Self> {
        use std::os::unix::fs::{DirBuilderExt, FileTypeExt, PermissionsExt};

        let path = wakaclock_core::delivery_wake::socket_path(queue_directory);
        let directory = path.parent().expect("wake socket has a parent");
        match fs::DirBuilder::new().mode(0o700).create(directory) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        let metadata = fs::symlink_metadata(directory)?;
        if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "delivery wake directory is not private",
            ));
        }
        match fs::symlink_metadata(&path) {
            // The caller still holds the exclusive delivery lock.
            Ok(metadata) if metadata.file_type().is_socket() => fs::remove_file(&path)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
            Ok(_) => return Err(std::io::Error::other("delivery wake path is not a socket")),
        }
        let socket = tokio::net::UnixDatagram::bind(&path)?;
        Ok(Self { socket, path })
    }

    async fn ready(&self) -> std::io::Result<()> {
        let mut byte = [0];
        self.socket.recv(&mut byte).await?;
        // A stream of producers must not prevent delivery by keeping this drain busy.
        for _ in 0..255 {
            if self.socket.try_recv(&mut byte).is_err() {
                break;
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
impl Drop for DeliveryWake {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

pub async fn run(once: bool) -> Result<Value, Box<dyn std::error::Error>> {
    let dir = directory()?;
    fs::create_dir_all(&dir)?;
    let mut file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("delivery.lock"))?;
    file.try_lock_exclusive()
        .map_err(|_| "delivery worker already running")?;
    file.set_len(0)?;
    writeln!(file, "{}", std::process::id())?;
    let binary_hash = crate::runtime_service::executable_hash()?;
    fs::write(
        dir.join("delivery-state.json"),
        serde_json::to_vec(
            &json!({"schema_version":2,"checked_at":chrono::Utc::now(),"status":"starting","binary_sha256":binary_hash,"pid":std::process::id(),"incomplete":true}),
        )?,
    )?;
    let mut interval = tokio::time::interval(Duration::from_secs(15));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut config = Config::load();
    let mut history_at = std::time::Instant::now() - Duration::from_secs(60);
    #[cfg(target_os = "macos")]
    let mut wake = if !once && std::env::var("ATOAXIS_DELIVERY_WAKE").as_deref() == Ok("1") {
        match DeliveryWake::bind(&dir) {
            Ok(wake) => Some(wake),
            Err(error) => {
                tracing::warn!(kind = ?error.kind(), "delivery wake unavailable, using polling");
                None
            }
        }
    } else {
        None
    };
    loop {
        #[cfg(target_os = "macos")]
        let periodic = if let Some(receiver) = wake.as_ref() {
            tokio::select! {
                biased;
                _ = interval.tick() => true,
                result = receiver.ready() => {
                    if result.is_err() {
                        wake = None;
                        continue;
                    }
                    false
                }
            }
        } else {
            interval.tick().await;
            true
        };
        #[cfg(not(target_os = "macos"))]
        let periodic = {
            interval.tick().await;
            true
        };
        if wakaclock_core::runtime::paused("delivery") {
            let state = json!({"schema_version":2,"checked_at":chrono::Utc::now(),"status":"paused_by_user","binary_sha256":binary_hash,"incomplete":true,"pid":std::process::id(),"git_sha":env!("WAKACLOCK_GIT_SHA")});
            fs::write(dir.join("delivery-state.json"), serde_json::to_vec(&state)?)?;
            if once {
                return Ok(state);
            }
            continue;
        }
        // Reload the credential/origin each round; queues remain scope-bound.
        if let Some(fresh) = Config::try_load() {
            config = fresh;
        }
        super::apply_env_overrides(&mut config)?;
        let api = ApiClient::new(config.clone())?;
        let started = std::time::Instant::now();
        let result = api.drain_delivery_tick().await;
        let queue = Queue::open();
        let summary = queue
            .as_ref()
            .ok()
            .and_then(|q| q.status_scoped(&api.queue_scope()).ok());
        let details = queue
            .as_ref()
            .ok()
            .and_then(|q| q.delivery_details_scoped(&api.queue_scope()).ok());
        let capture = crate::capture_service::status();
        let delivery_incomplete =
            result.is_err() || summary.is_none_or(|s| s.pending > 0 || s.dead_letter > 0);
        let capture_incomplete = capture["incomplete"].as_bool().unwrap_or(true);
        let state = json!({"schema_version":2,"checked_at":chrono::Utc::now(),
            "pid":std::process::id(),"version":env!("CARGO_PKG_VERSION"),"git_sha":env!("WAKACLOCK_GIT_SHA"),"binary_sha256":binary_hash,
            "pending":summary.map(|s|s.pending),"dead_letter":summary.map(|s|s.dead_letter),"details":details,
            "tick_elapsed_ms":started.elapsed().as_millis(),
            "oldest_pending_at":summary.and_then(|s|s.oldest_pending_at).and_then(|at|chrono::DateTime::from_timestamp(at,0)),
            "pending_age_seconds":summary.and_then(|s|s.oldest_pending_at).map(|at|(chrono::Utc::now().timestamp()-at).max(0)),
            "flushed":result.as_ref().ok().map(|r|r.flushed),"read_status":if summary.is_some(){"available"}else{"unavailable"},
            "error_code":if result.is_err(){Some("delivery_tick_failed")}else{None::<&str>},
            "capture":capture,
            "delivery_incomplete":delivery_incomplete,"capture_incomplete":capture_incomplete,
            "incomplete":delivery_incomplete || capture_incomplete});
        let temporary_path = dir.join("delivery-state.tmp");
        fs::write(&temporary_path, serde_json::to_vec(&state)?)?;
        fs::rename(temporary_path, dir.join("delivery-state.json"))?;
        if history_at.elapsed() >= Duration::from_secs(60) {
            let history = dir.join("delivery-history");
            fs::create_dir_all(&history)?;
            let mut options = fs::OpenOptions::new();
            options.create(true).append(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut log = options
                .open(history.join(format!("{}.jsonl", chrono::Local::now().date_naive())))?;
            use sha2::{Digest, Sha256};
            let scope = api.queue_scope();
            let entry = json!({"scope":format!("{:x}",Sha256::digest(format!("{}\n{}",scope.destination,scope.owner).as_bytes())),"observation":state});
            writeln!(log, "{}", entry)?;
            history_at = std::time::Instant::now();
        }
        // Await telemetry when idle too, so an empty queue never goes stale simply
        // because the user stopped typing. Capture rate remains once per minute.
        if periodic {
            let _ = api.publish_delivery_status().await;
        }
        if once {
            return Ok(state);
        }
    }
}
pub fn uninstall() -> Result<Value, Box<dyn std::error::Error>> {
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        return crate::runtime_service::uninstall("delivery");
    }
    if cfg!(target_os = "macos") {
        let uid = String::from_utf8(Command::new("id").arg("-u").output()?.stdout)?
            .trim()
            .to_string();
        let _ = Command::new("launchctl")
            .args(["bootout", &format!("gui/{uid}/{LABEL}")])
            .output();
    } else if cfg!(target_os = "linux") {
        let _ = Command::new("systemctl")
            .args(["--user", "disable", "--now", "wakaclock-delivery.service"])
            .output();
    }
    let path = manifest_path()?;
    if path.exists() {
        fs::remove_file(path)?;
    }
    Ok(status())
}
/// launchd unregisters a stopped job asynchronously. Do not race its old
/// registration when reinstalling, and never claim success if bootstrap fails.
pub(crate) fn bootstrap_launch_agent(
    uid: &str,
    label: &str,
    path: &std::path::Path,
) -> Result<(), Box<dyn std::error::Error>> {
    bootstrap_launch_agent_using(std::path::Path::new("launchctl"), uid, label, path)
}
fn bootstrap_launch_agent_using(
    launcher: &std::path::Path,
    uid: &str,
    label: &str,
    path: &std::path::Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let domain = format!("gui/{uid}");
    // Only an explicit install reaches this helper. Clear the persistent launchd override.
    if !Command::new(launcher)
        .args(["enable", &format!("{domain}/{label}")])
        .output()?
        .status
        .success()
    {
        return Err("launchctl enable failed".into());
    }
    for _ in 0..30 {
        if !Command::new(launcher)
            .args(["print", &format!("{domain}/{label}")])
            .output()?
            .status
            .success()
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    for _ in 0..3 {
        if Command::new(launcher)
            .args(["bootstrap", &domain])
            .arg(path)
            .output()?
            .status
            .success()
        {
            return Ok(());
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    Err("launchctl bootstrap failed".into())
}

pub fn install(recovery_probe: bool) -> Result<Value, Box<dyn std::error::Error>> {
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        let dir = directory()?;
        fs::create_dir_all(&dir)?;
        fs::write(
            dir.join("delivery-recovery-enabled"),
            if recovery_probe { "1" } else { "0" },
        )?;
        return crate::runtime_service::install("delivery");
    }
    if !cfg!(any(target_os = "macos", target_os = "linux")) {
        return Err("run `wakaclock delivery run` with your platform's service manager".into());
    }
    let _ = uninstall()?;
    let dir = directory()?;
    fs::create_dir_all(dir.join("bin"))?;
    // A separate runtime copy makes service upgrades atomic and reversible.
    let exe = dir.join("bin/wakaclock-delivery");
    let temporary_path = dir.join("bin/wakaclock-delivery.new");
    fs::copy(std::env::current_exe()?, &temporary_path)?;
    fs::rename(temporary_path, &exe)?;
    let path = manifest_path()?;
    fs::create_dir_all(path.parent().ok_or("invalid manifest path")?)?;
    let content = if cfg!(target_os = "macos") {
        format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict><key>Label</key><string>{LABEL}</string><key>ProgramArguments</key><array><string>{}</string><string>delivery</string><string>run</string></array><key>EnvironmentVariables</key><dict><key>HOME</key><string>{}</string><key>WAKACLOCK_RECOVERY_PROBE</key><string>{}</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>15</integer><key>StandardOutPath</key><string>{}</string><key>StandardErrorPath</key><string>{}</string></dict></plist>",escape(&exe.to_string_lossy()),escape(&dirs::home_dir().unwrap().to_string_lossy()),if recovery_probe{"1"}else{"0"},escape(&dir.join("delivery.log").to_string_lossy()),escape(&dir.join("delivery.log").to_string_lossy()))
    } else {
        format!("[Unit]\nDescription=AtoAxis durable heartbeat delivery\n[Service]\nExecStart=\"{}\" delivery run\nEnvironment=WAKACLOCK_RECOVERY_PROBE={}\nRestart=always\nRestartSec=15\n[Install]\nWantedBy=default.target\n",exe.display(),if recovery_probe{"1"}else{"0"})
    };
    fs::write(&path, content)?;
    if cfg!(target_os = "macos") {
        let uid = String::from_utf8(Command::new("id").arg("-u").output()?.stdout)?
            .trim()
            .to_string();
        bootstrap_launch_agent(&uid, LABEL, &path)?;
    } else {
        if !Command::new("systemctl")
            .args(["--user", "daemon-reload"])
            .status()?
            .success()
        {
            return Err("systemd reload failed".into());
        }
        if !Command::new("systemctl")
            .args(["--user", "enable", "--now", "wakaclock-delivery.service"])
            .status()?
            .success()
        {
            return Err("systemd enable failed".into());
        }
    }
    Ok(status())
}

#[cfg(all(test, unix))]
mod launchd_recovery_tests {
    #[test]
    fn explicit_install_clears_persisted_disabled_state_before_bootstrap() {
        use std::os::unix::fs::PermissionsExt;
        let directory =
            std::env::temp_dir().join(format!("atoaxis-launchd-fixture-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let launcher = directory.join("launchctl-fixture");
        std::fs::write(
            &launcher,
            br#"#!/bin/sh
case "$1" in
  enable) touch "$0.enabled"; exit 0 ;;
  print) exit 1 ;;
  bootstrap) test -f "$0.enabled"; exit $? ;;
  *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700)).unwrap();
        // Simulated persisted-disabled job: bootstrap fails until the enable action runs.
        assert!(!std::process::Command::new(&launcher)
            .arg("bootstrap")
            .status()
            .unwrap()
            .success());
        super::bootstrap_launch_agent_using(
            &launcher,
            "fixture-user",
            "fixture-service",
            &directory.join("fixture.plist"),
        )
        .unwrap();
        std::fs::remove_dir_all(directory).unwrap();
    }
}

#[cfg(all(test, target_os = "macos"))]
mod delivery_wake_tests {
    use super::*;
    use wakaclock_core::queue::QueueScope;

    #[tokio::test]
    async fn committed_ready_rows_wake_delivery_but_delayed_and_duplicate_rows_do_not() {
        // macOS has a short sockaddr_un path, even when TMPDIR is very long.
        let path = PathBuf::from("/tmp").join(format!("aw-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir(&path).unwrap();
        struct Temp(std::path::PathBuf);
        impl Drop for Temp {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let temp = Temp(path);
        let wake = DeliveryWake::bind(&temp.0).unwrap();
        let queue = Queue::open_at(&temp.0.join("queue.db")).unwrap();
        let scope = QueueScope {
            destination: "http://localhost".into(),
            owner: "user".into(),
        };
        let row = |id| json!({"heartbeat_id": id, "entity": "src/main.rs", "time": 100});
        queue
            .push_scoped_after(&row("delayed"), &scope, Some(120))
            .unwrap();
        let mut byte = [0];
        assert_eq!(
            wake.socket.try_recv(&mut byte).unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        queue.push_scoped(&row("ready"), &scope).unwrap();
        tokio::time::timeout(Duration::from_secs(1), wake.ready())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(queue.status_scoped(&scope).unwrap().pending, 2);
        queue.push_scoped(&row("ready"), &scope).unwrap();
        assert_eq!(
            wake.socket.try_recv(&mut byte).unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
}
