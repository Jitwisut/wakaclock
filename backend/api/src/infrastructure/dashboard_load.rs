//! Per-API read admission. Ingest and worker traffic never acquire these permits.
use axum::{body::Bytes, http::StatusCode, Json};
use parking_lot::Mutex;
use std::{collections::HashMap, future::Future, sync::Arc, time::Duration};
use tokio::sync::{OnceCell, OwnedSemaphorePermit, Semaphore, SemaphorePermit};
use tokio::time::{timeout_at, Instant};
use uuid::Uuid;

use crate::model::date_range::ResolvedRange;

const ACTIVE: usize = 24;
const MAX_REQUESTS: usize = 2048;
const PER_USER: usize = 8;
const WAIT: Duration = Duration::from_secs(12);
type Error = (StatusCode, Json<serde_json::Value>);
type Key = (Uuid, chrono::NaiveDate, chrono::NaiveDate, chrono_tz::Tz);
type Cell = OnceCell<Result<Bytes, Error>>;

fn busy() -> Error {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(serde_json::json!({
            "error": "Dashboard busy. Please retry later."
        })),
    )
}

pub(crate) struct DashboardLoad {
    requests: Semaphore,
    slots: Semaphore,
    users: Mutex<HashMap<Uuid, (usize, Arc<Semaphore>)>>,
    flights: Mutex<HashMap<Key, Arc<Cell>>>,
}

// All registrations are removed on cancellation too. Never hold a mutex across await.
struct Registration<'a> {
    load: &'a DashboardLoad,
    owner: Uuid,
    user: Arc<Semaphore>,
    _request: SemaphorePermit<'a>,
    start: Instant,
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        let mut users = self.load.users.lock();
        let (count, _) = users
            .get_mut(&self.owner)
            .expect("registered dashboard reader");
        *count -= 1;
        if *count == 0 {
            users.remove(&self.owner);
        }
    }
}

pub(crate) struct ReadPermit<'a> {
    _global: SemaphorePermit<'a>,
    _local: OwnedSemaphorePermit,
    _registration: Registration<'a>,
}

struct Flight<'a> {
    load: &'a DashboardLoad,
    key: Key,
    cell: Arc<Cell>,
}

impl Drop for Flight<'_> {
    fn drop(&mut self) {
        let mut flights = self.load.flights.lock();
        if flights
            .get(&self.key)
            .is_some_and(|entry| Arc::ptr_eq(entry, &self.cell))
            && (self.cell.initialized() || Arc::strong_count(&self.cell) == 2)
        {
            flights.remove(&self.key);
        }
    }
}

impl DashboardLoad {
    pub(crate) fn new() -> Self {
        Self {
            requests: Semaphore::new(MAX_REQUESTS),
            slots: Semaphore::new(ACTIVE),
            users: Mutex::default(),
            flights: Mutex::default(),
        }
    }

    fn register(&self, owner: Uuid) -> Result<Registration<'_>, Error> {
        let request = self.requests.try_acquire().map_err(|_| busy())?;
        let mut users = self.users.lock();
        let (count, user) = users
            .entry(owner)
            .or_insert_with(|| (0, Arc::new(Semaphore::new(2))));
        if *count >= PER_USER {
            return Err(busy());
        }
        *count += 1;
        Ok(Registration {
            load: self,
            owner,
            user: user.clone(),
            _request: request,
            start: Instant::now(),
        })
    }

    pub(crate) async fn enter(&self, owner: Uuid) -> Result<ReadPermit<'_>, Error> {
        self.register(owner)?.acquire().await
    }

    /// Share only a currently running response. Authentication, scope and rate
    /// limit checks run for each caller, before this method.
    pub(crate) async fn analytics<F>(
        &self,
        owner: Uuid,
        range: &ResolvedRange,
        work: F,
    ) -> Result<Bytes, Error>
    where
        F: Future<Output = Result<Bytes, Error>>,
    {
        let registration = self.register(owner)?;
        let key = (owner, range.start, range.end, range.timezone);
        let flight = {
            let mut flights = self.flights.lock();
            let cell = flights.entry(key).or_default();
            if cell.initialized() {
                *cell = Arc::default();
            }
            Flight {
                load: self,
                key,
                cell: cell.clone(),
            }
        };
        flight
            .cell
            .get_or_init(|| async move {
                let _permit = registration.acquire().await?;
                work.await
            })
            .await
            .clone()
    }
}

impl<'a> Registration<'a> {
    async fn acquire(self) -> Result<ReadPermit<'a>, Error> {
        // FIFO within each account, then FIFO across eligible readers.
        // Local waiters never occupy a global slot.
        let deadline = self.start + WAIT;
        let local = timeout_at(deadline, self.user.clone().acquire_owned())
            .await
            .map_err(|_| busy())?
            .map_err(|_| busy())?;
        let global = timeout_at(deadline, self.load.slots.acquire())
            .await
            .map_err(|_| busy())?
            .map_err(|_| busy())?;
        tracing::debug!(target: "dashboard_admission", wait_us = self.start.elapsed().as_micros() as u64,
            active = ACTIVE - self.load.slots.available_permits(), "dashboard_admitted");
        Ok(ReadPermit {
            _global: global,
            _local: local,
            _registration: self,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::poll;
    use std::future::pending;

    #[tokio::test]
    async fn fifo_limit_and_cancellation() {
        let gate = DashboardLoad::new();
        let mut permits = Vec::new();
        for _ in 0..ACTIVE {
            permits.push(gate.enter(Uuid::new_v4()).await.unwrap());
        }
        let mut first = Box::pin(gate.enter(Uuid::new_v4()));
        let mut second = Box::pin(gate.enter(Uuid::new_v4()));
        assert!(poll!(&mut first).is_pending());
        assert!(poll!(&mut second).is_pending());
        permits.pop();
        assert!(poll!(&mut second).is_pending());
        let held = first.await.unwrap();
        drop(second);
        drop(held);
        drop(permits);
        assert!(gate.users.lock().is_empty());
        assert_eq!(gate.slots.available_permits(), ACTIVE);
        assert_eq!(gate.requests.available_permits(), MAX_REQUESTS);
    }

    #[tokio::test]
    async fn saturation_is_bounded_and_tenant_local() {
        let gate = DashboardLoad::new();
        let owner = Uuid::new_v4();
        let _one = gate.enter(owner).await.unwrap();
        let _two = gate.enter(owner).await.unwrap();
        let mut waiting = Box::pin(gate.enter(owner));
        assert!(poll!(&mut waiting).is_pending());
        let _other = gate.enter(Uuid::new_v4()).await.unwrap();
        let _more: Vec<_> = (3..PER_USER)
            .map(|_| gate.register(owner).unwrap())
            .collect();
        assert!(matches!(
            gate.register(owner),
            Err((StatusCode::SERVICE_UNAVAILABLE, _))
        ));
        let _full = gate
            .requests
            .try_acquire_many(gate.requests.available_permits() as u32)
            .unwrap();
        assert!(matches!(
            gate.register(Uuid::new_v4()),
            Err((StatusCode::SERVICE_UNAVAILABLE, _))
        ));
    }

    #[tokio::test]
    async fn expired_waiter_releases_registration() {
        let gate = DashboardLoad::new();
        let _full = gate.slots.acquire_many(ACTIVE as u32).await.unwrap();
        let mut ready = gate.register(Uuid::new_v4()).unwrap();
        ready.start -= WAIT;
        assert!(matches!(
            ready.acquire().await,
            Err((StatusCode::SERVICE_UNAVAILABLE, _))
        ));
        assert!(gate.users.lock().is_empty());
    }

    #[tokio::test]
    async fn shares_only_overlapping_identical_reads() {
        let gate = DashboardLoad::new();
        let owner = Uuid::new_v4();
        let range = ResolvedRange::parse("2026-09-01", "2026-09-02", Some("UTC")).unwrap();
        let other = ResolvedRange::parse("2026-09-01", "2026-09-02", Some("Asia/Bangkok")).unwrap();
        let (tx, rx) = tokio::sync::oneshot::channel();
        let mut leader = Box::pin(gate.analytics(owner, &range, async { rx.await.unwrap() }));
        assert!(poll!(&mut leader).is_pending());
        let mut follower =
            Box::pin(gate.analytics(owner, &range, async { panic!("duplicate query") }));
        assert!(poll!(&mut follower).is_pending());
        for (id, dates) in [(owner, &other), (Uuid::new_v4(), &range)] {
            let mut read = Box::pin(gate.analytics(id, dates, async { Ok(Bytes::new()) }));
            assert!(poll!(&mut read).is_ready());
        }
        tx.send(Ok(Bytes::from_static(b"first"))).unwrap();
        assert_eq!(leader.await.unwrap(), "first");
        assert_eq!(
            gate.analytics(owner, &range, async { Ok(Bytes::from_static(b"fresh")) })
                .await
                .unwrap(),
            "fresh"
        );
        assert_eq!(follower.await.unwrap(), "first");
        let mut cancelled = Box::pin(gate.analytics(owner, &range, pending()));
        assert!(poll!(&mut cancelled).is_pending());
        drop(cancelled);
        assert!(gate.flights.lock().is_empty());
        assert!(gate.users.lock().is_empty());
    }
}
