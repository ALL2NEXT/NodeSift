use crate::shared::CommandError;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    future::Future,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore};

const MAX_COMPLETED_REQUEST_IDS: usize = 2048;
const MAX_PENDING_REQUEST_IDS: usize = 4096;

#[derive(Default)]
pub(crate) struct TaskCancellation {
    cancelled: AtomicBool,
    notify: Notify,
}

impl TaskCancellation {
    pub(crate) fn cancel(&self) {
        if !self.cancelled.swap(true, Ordering::AcqRel) {
            self.notify.notify_one();
        }
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }

    pub(crate) async fn cancelled(&self) {
        loop {
            let notified = self.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

#[derive(Default)]
pub(crate) struct TaskCancellationRegistry {
    state: Mutex<TaskCancellationState>,
}

#[derive(Default)]
struct TaskCancellationState {
    active: HashMap<String, Arc<TaskCancellation>>,
    pending: HashSet<String>,
    completed: HashSet<String>,
    completed_order: VecDeque<String>,
}

impl TaskCancellationRegistry {
    fn register(&self, request_id: &str) -> Result<Arc<TaskCancellation>, CommandError> {
        if request_id.trim().is_empty() {
            return Err(CommandError::new(
                "invalid_request_id",
                "取消请求缺少有效的请求 ID。",
            ));
        }
        let mut state = self.state.lock().map_err(|_| {
            CommandError::new("cancellation_unavailable", "无法初始化请求取消状态。")
        })?;
        if state.active.contains_key(request_id) {
            return Err(CommandError::new(
                "duplicate_request_id",
                "请求 ID 已在使用中。",
            ));
        }
        let cancellation = Arc::new(TaskCancellation::default());
        let was_cancelled = state.pending.remove(request_id);
        if was_cancelled {
            cancellation.cancel();
        }
        state.completed.remove(request_id);
        state.completed_order.retain(|id| id != request_id);
        state
            .active
            .insert(request_id.to_string(), cancellation.clone());
        Ok(cancellation)
    }

    pub(crate) fn cancel(&self, request_id: &str) -> bool {
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        let active = state.active.get(request_id).cloned();
        if let Some(cancellation) = active {
            cancellation.cancel();
            return true;
        }
        if state.completed.contains(request_id) || state.pending.len() >= MAX_PENDING_REQUEST_IDS {
            return false;
        }
        state.pending.insert(request_id.to_string())
    }

    fn unregister(&self, request_id: &str, cancellation: &Arc<TaskCancellation>) {
        if let Ok(mut state) = self.state.lock() {
            if state
                .active
                .get(request_id)
                .is_some_and(|current| Arc::ptr_eq(current, cancellation))
            {
                state.active.remove(request_id);
            }
            state.pending.remove(request_id);
            if state.completed.insert(request_id.to_string()) {
                state.completed_order.push_back(request_id.to_string());
            }
            while state.completed_order.len() > MAX_COMPLETED_REQUEST_IDS {
                if let Some(expired) = state.completed_order.pop_front() {
                    state.completed.remove(&expired);
                }
            }
        }
    }

    pub(crate) fn track<'a>(
        &'a self,
        request_id: &'a str,
    ) -> Result<RegisteredTask<'a>, CommandError> {
        Ok(RegisteredTask {
            registry: self,
            request_id,
            token: self.register(request_id)?,
        })
    }
}

pub(crate) async fn cancellable<T>(
    cancellation: &TaskCancellation,
    future: impl Future<Output = T>,
) -> Result<T, CommandError> {
    tokio::select! {
        biased;
        _ = cancellation.cancelled() => Err(CommandError::new("cancelled", "请求已取消。")),
        value = future => Ok(value),
    }
}

pub(crate) struct RegisteredTask<'a> {
    registry: &'a TaskCancellationRegistry,
    request_id: &'a str,
    token: Arc<TaskCancellation>,
}

impl RegisteredTask<'_> {
    pub(crate) fn token(&self) -> &TaskCancellation {
        &self.token
    }
}

impl Drop for RegisteredTask<'_> {
    fn drop(&mut self) {
        self.registry.unregister(self.request_id, &self.token);
    }
}

pub(crate) struct SharedMemoryBudget {
    permits: Arc<Semaphore>,
}

impl SharedMemoryBudget {
    pub(crate) fn new(max_bytes: usize) -> Self {
        Self {
            permits: Arc::new(Semaphore::new(max_bytes)),
        }
    }

    pub(crate) async fn acquire(&self, bytes: usize) -> Result<OwnedSemaphorePermit, ()> {
        let bytes = u32::try_from(bytes.max(1)).map_err(|_| ())?;
        self.permits
            .clone()
            .acquire_many_owned(bytes)
            .await
            .map_err(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_registry_handles_early_and_late_cancel_messages() {
        let registry = TaskCancellationRegistry::default();
        assert!(registry.cancel("request-1"));
        let task = registry.track("request-1").unwrap();
        assert!(task.token().is_cancelled());
        drop(task);
        assert!(!registry.cancel("request-1"));
    }

    #[test]
    fn cancellation_registry_resolves_register_race() {
        for _ in 0..100 {
            let registry = Arc::new(TaskCancellationRegistry::default());
            let barrier = Arc::new(std::sync::Barrier::new(3));
            let completed = Arc::new(std::sync::Barrier::new(3));
            let (registered_tx, registered_rx) = std::sync::mpsc::channel();
            let register_registry = registry.clone();
            let register_barrier = barrier.clone();
            let register_completed = completed.clone();
            let register = std::thread::spawn(move || {
                register_barrier.wait();
                let task = register_registry.track("racing-request").unwrap();
                registered_tx.send(()).unwrap();
                register_completed.wait();
                assert!(task.token().is_cancelled());
            });
            let cancel_registry = registry.clone();
            let cancel_barrier = barrier.clone();
            let cancel_completed = completed.clone();
            let cancel = std::thread::spawn(move || {
                cancel_barrier.wait();
                let result = cancel_registry.cancel("racing-request");
                cancel_completed.wait();
                result
            });
            barrier.wait();
            registered_rx.recv().unwrap();
            completed.wait();
            assert!(cancel.join().unwrap());
            register.join().unwrap();
        }
    }

    #[test]
    fn registration_is_released_when_its_owner_is_dropped() {
        let registry = TaskCancellationRegistry::default();
        {
            let request = registry.track("dropped").unwrap();
            assert!(registry.track("dropped").is_err());
            assert!(registry.cancel("dropped"));
            assert!(request.token().is_cancelled());
        }
        assert!(!registry.cancel("dropped"));
        assert!(!registry.track("dropped").unwrap().token().is_cancelled());
    }
}
