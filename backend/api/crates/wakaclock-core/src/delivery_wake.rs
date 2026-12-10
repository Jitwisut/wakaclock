//! A best-effort local hint that committed queue work may be ready.
//! The datagram carries no activity data and is never part of the delivery protocol.

use std::path::{Path, PathBuf};

pub fn socket_path(queue_directory: &Path) -> PathBuf {
    queue_directory.join("delivery-wake").join("ready.sock")
}

#[cfg(target_os = "macos")]
pub(crate) fn signal(queue_path: Option<&str>) {
    let Some(directory) = queue_path.and_then(|path| Path::new(path).parent()) else {
        return;
    };
    let path = socket_path(directory);
    if !path.exists() {
        return;
    }

    if let Ok(socket) = std::os::unix::net::UnixDatagram::unbound() {
        if socket.set_nonblocking(true).is_ok() {
            let _ = socket.send_to(&[1], path);
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn signal(_: Option<&str>) {}
