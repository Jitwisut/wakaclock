//! Filesystem hints only. The capture parsers remain responsible for accepting evidence.

use notify::{event::ModifyKind, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{
    sync::{mpsc, Notify},
    time::Instant,
};

#[derive(Default)]
pub(super) struct Changes {
    pub paths: BTreeSet<PathBuf>,
    pub rediscover: bool,
    pub watcher_failed: bool,
}

const MAX_HINTS: usize = 256;
const RESCAN: u8 = 1;
const WATCH_FAILED: u8 = 2;

impl Changes {
    fn from_event(result: notify::Result<Event>) -> Self {
        let mut changes = Self::default();
        match result {
            Ok(event) if !event.need_rescan() => {
                if matches!(event.kind, EventKind::Access(_)) {
                    return changes;
                }
                let topology = matches!(
                    event.kind,
                    EventKind::Create(_)
                        | EventKind::Remove(_)
                        | EventKind::Modify(ModifyKind::Name(_))
                );
                for path in event.paths {
                    if path
                        .extension()
                        .is_some_and(|extension| extension == "jsonl")
                    {
                        changes.add(path);
                    } else if topology && path.extension().is_none() {
                        changes.rediscover = true;
                    }
                }
            }
            Ok(_) => changes.rediscover = true,
            Err(_) => {
                changes.rediscover = true;
                changes.watcher_failed = true;
            }
        }
        changes
    }

    fn add(&mut self, path: PathBuf) {
        if self.paths.len() < MAX_HINTS {
            self.paths.insert(path);
        } else if !self.paths.contains(&path) {
            self.rediscover = true;
        }
    }

    fn merge(&mut self, changes: Self) {
        self.rediscover |= changes.rediscover;
        self.watcher_failed |= changes.watcher_failed;
        for path in changes.paths {
            self.add(path);
        }
    }

    fn is_pending(&self) -> bool {
        self.rediscover || !self.paths.is_empty()
    }
}

pub(super) struct CaptureWatch {
    watcher: RecommendedWatcher,
    changes: mpsc::Receiver<Changes>,
    ready: Arc<Notify>,
    overflow: Arc<AtomicU8>,
    roots: Vec<PathBuf>,
    watching: BTreeMap<PathBuf, (u64, u64)>,
    next_wake: Instant,
}

impl CaptureWatch {
    pub fn new(home: &Path) -> notify::Result<Self> {
        let (send, changes) = mpsc::channel(MAX_HINTS);
        let ready = Arc::new(Notify::new());
        let overflow = Arc::new(AtomicU8::new(0));
        let notify_ready = ready.clone();
        let signal_overflow = overflow.clone();
        let watcher = notify::recommended_watcher(move |event| {
            let changes = Changes::from_event(event);
            if changes.is_pending() {
                let failure_flag = if changes.watcher_failed {
                    WATCH_FAILED
                } else {
                    0
                };
                if send.try_send(changes).is_err() {
                    signal_overflow.fetch_or(RESCAN | failure_flag, Ordering::Release);
                }
                notify_ready.notify_one();
            }
        })?;
        let mut instance = Self {
            watcher,
            changes,
            ready,
            overflow,
            roots: [
                ".codex/sessions",
                ".claude/projects",
                ".wakaclock/activity-sources",
                ".gemini/antigravity/brain",
                ".gemini/antigravity-ide/brain",
                ".gemini/antigravity-cli/brain",
                ".gemini/antigravity-acp/brain",
            ]
            .map(|root| home.join(root))
            .into(),
            watching: BTreeMap::new(),
            next_wake: Instant::now(),
        };
        instance.refresh_roots()?;
        Ok(instance)
    }

    pub fn refresh_roots(&mut self) -> notify::Result<()> {
        let existing: BTreeMap<_, _> = self
            .roots
            .iter()
            .filter_map(|root| {
                let metadata = fs::metadata(root).ok()?;
                if !metadata.is_dir() {
                    return None;
                }
                #[cfg(unix)]
                let identity = {
                    use std::os::unix::fs::MetadataExt;
                    (metadata.dev(), metadata.ino())
                };
                #[cfg(not(unix))]
                let identity = {
                    let _ = metadata;
                    (0, 0)
                };
                Some((root.clone(), identity))
            })
            .collect();
        for (root, old_identity) in &self.watching {
            if existing.get(root) != Some(old_identity) {
                let _ = self.watcher.unwatch(root);
            }
        }
        for (root, identity) in &existing {
            if self.watching.get(root) != Some(identity) {
                self.watcher.watch(root, RecursiveMode::Recursive)?;
            }
        }
        self.watching = existing;
        Ok(())
    }

    pub async fn changed(&mut self) -> Changes {
        loop {
            self.ready.notified().await;
            tokio::time::sleep_until(self.next_wake).await;
            let changes = self.take();
            if changes.is_pending() {
                self.next_wake = Instant::now() + Duration::from_secs(1);
                return changes;
            }
        }
    }

    pub fn take(&mut self) -> Changes {
        let flags = self.overflow.swap(0, Ordering::AcqRel);
        let mut changes = Changes {
            rediscover: flags & RESCAN != 0,
            watcher_failed: flags & WATCH_FAILED != 0,
            ..Changes::default()
        };
        for _ in 0..MAX_HINTS {
            let Ok(hint) = self.changes.try_recv() else {
                break;
            };
            changes.merge(hint);
        }
        if !self.changes.is_empty() {
            self.ready.notify_one();
        }
        changes
    }
}

pub(super) fn is_antigravity(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|name| name == "transcript.jsonl")
        && path.ancestors().any(|ancestor| {
            ancestor.file_name().is_some_and(|name| {
                matches!(
                    name.to_str(),
                    Some("antigravity" | "antigravity-ide" | "antigravity-cli" | "antigravity-acp")
                )
            }) && ancestor
                .parent()
                .and_then(Path::file_name)
                .is_some_and(|name| name == ".gemini")
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hints_coalesce_and_an_observer_error_requests_discovery() {
        let path = PathBuf::from("session.jsonl");
        let event = Event::new(EventKind::Modify(ModifyKind::Any)).add_path(path.clone());
        let mut changes = Changes::from_event(Ok(event.clone()));
        changes.merge(Changes::from_event(Ok(event)));
        changes.merge(Changes::from_event(Err(notify::Error::generic(
            "watch lost",
        ))));
        assert_eq!(changes.paths, BTreeSet::from([path]));
        assert!(changes.rediscover);
        assert!(changes.watcher_failed);
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn macos_watcher_wakes_on_transcript_append() {
        let home = std::env::temp_dir().join(format!("capture-watch-{}", uuid::Uuid::new_v4()));
        struct Temp(PathBuf);
        impl Drop for Temp {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let temp = Temp(home);
        let directory = temp.0.join(".codex/sessions");
        fs::create_dir_all(&directory).unwrap();
        let session = directory.join("session.jsonl");
        fs::write(&session, "").unwrap();
        let mut watcher = CaptureWatch::new(&temp.0).unwrap();
        fs::write(&session, "{}\n").unwrap();
        let changes = tokio::time::timeout(Duration::from_secs(5), watcher.changed())
            .await
            .expect("macOS did not report the changed transcript");
        assert!(!changes.watcher_failed);
        assert!(
            changes.rediscover
                || changes
                    .paths
                    .iter()
                    .any(|path| path.ends_with("session.jsonl"))
        );
    }

    #[test]
    fn only_real_antigravity_roots_match_provider_wake() {
        assert!(is_antigravity(Path::new(
            "/home/.gemini/antigravity-ide/brain/session/.system_generated/logs/transcript.jsonl"
        )));
        assert!(!is_antigravity(Path::new(
            "/home/repo/antigravity/brain/session/transcript.jsonl"
        )));
    }
}
