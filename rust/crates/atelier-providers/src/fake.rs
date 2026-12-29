//! Deterministic fake provider for contract tests and Porte 5 soak.

use crate::traits::{
    Provider, ProviderCaps, ReviewError, ReviewRequest, ReviewResponse, SendRequest, SendResult,
    SteerOutcome, SteerRequest,
};
use async_trait::async_trait;
use serde_json::json;
use std::time::Duration;

/// Emits a fixed sequence: text chunks + done. Honours cancel.
pub struct FakeProvider {
    id: String,
    delay_ms: u64,
    structured_review: bool,
    review_text: String,
    review_error: Option<String>,
    /// Durée simulée d'une relecture : sert à montrer qu'elle ne retient ni
    /// la fin du tour ni le tour suivant.
    review_delay_ms: u64,
    /// Demandes de relecture reçues, dans l'ordre.
    review_log: std::sync::Arc<std::sync::Mutex<Vec<ReviewRequest>>>,
    /// Événements émis en plus pendant un tour (une édition de fichier…).
    turn_events: Vec<serde_json::Value>,
    catalogue: Option<(u64, std::sync::Arc<std::sync::atomic::AtomicUsize>)>,
}

impl FakeProvider {
    pub fn new(id: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            delay_ms: 5,
            structured_review: false,
            review_text: String::new(),
            review_error: None,
            review_delay_ms: 0,
            review_log: std::sync::Arc::default(),
            turn_events: Vec::new(),
            catalogue:None,
        }
    }

    pub fn with_delay(mut self, ms: u64) -> Self {
        self.delay_ms = ms;
        self
    }

    pub fn with_catalogue(mut self, delay_ms: u64, calls: std::sync::Arc<std::sync::atomic::AtomicUsize>) -> Self {
        self.catalogue = Some((delay_ms,calls));
        self
    }

    pub fn with_review_json(mut self, text: impl Into<String>) -> Self {
        self.structured_review = true;
        self.review_text = text.into();
        self
    }

    /// Chaque relecture échoue, avec ce message.
    pub fn with_review_error(mut self, message: impl Into<String>) -> Self {
        self.structured_review = true;
        self.review_error = Some(message.into());
        self
    }

    pub fn with_review_delay(mut self, ms: u64) -> Self {
        self.review_delay_ms = ms;
        self
    }

    /// Ajoute un événement que chaque tour émettra avant son texte final.
    pub fn with_turn_event(mut self, event: serde_json::Value) -> Self {
        self.turn_events.push(event);
        self
    }

    /// Journal partagé des demandes de relecture : à prendre avant de
    /// confier le fournisseur au registre.
    pub fn review_log(&self) -> std::sync::Arc<std::sync::Mutex<Vec<ReviewRequest>>> {
        std::sync::Arc::clone(&self.review_log)
    }
}

#[async_trait]
impl Provider for FakeProvider {
    fn id(&self) -> &str {
        &self.id
    }
    fn label(&self) -> &str {
        "Fake"
    }
    fn caps(&self) -> ProviderCaps {
        ProviderCaps {
            resume: false,
            steering: true,
            queue: true,
            goals: false,
            tools: false,
        }
    }
    fn models(&self) -> Vec<String> {
        vec!["fake-1".into()]
    }
    fn default_model(&self) -> String {
        "fake-1".into()
    }
    fn efforts(&self) -> Vec<String> {
        vec!["low".into(), "medium".into(), "high".into()]
    }

    async fn dynamic_models(&self) -> Option<serde_json::Value> {
        let (delay, calls) = self.catalogue.as_ref()?;
        calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(*delay)).await;
        Some(json!({"models":["discovered-model"],"defaultModel":"discovered-model"}))
    }

    async fn steer(&self, _req: &SteerRequest) -> SteerOutcome {
        SteerOutcome::Taken
    }

    async fn send(&self, req: SendRequest) -> SendResult {
        let chunks = ["Hello ", "from ", "fake ", "provider."];
        for chunk in chunks {
            if (req.is_cancelled)() {
                (req.on_event)(json!({"kind":"error","message":"interrupted"}));
                return SendResult {
                    session_id: req.session_id,
                    ok: false,
                    error: Some("interrupted".into()),
                };
            }
            (req.on_event)(json!({"kind":"delta","text": chunk}));
            tokio::time::sleep(Duration::from_millis(self.delay_ms)).await;
        }
        for event in &self.turn_events {
            (req.on_event)(event.clone());
        }
        (req.on_event)(json!({"kind":"text","text":"Hello from fake provider."}));
        (req.on_event)(json!({"kind":"usage","input":10,"output":20}));
        SendResult {
            session_id: Some(format!("fake-ses-{}", req.thread_id)),
            ok: true,
            error: None,
        }
    }

    async fn interrupt(&self, _thread_id: &str) -> bool {
        true
    }

    fn structured_review(&self) -> bool {
        self.structured_review
    }

    async fn review(&self, req: ReviewRequest) -> Result<ReviewResponse, ReviewError> {
        if !self.structured_review {
            return Err(ReviewError::Unsupported);
        }
        self.review_log
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(req);
        if self.review_delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(self.review_delay_ms)).await;
        }
        match &self.review_error {
            Some(message) => Err(ReviewError::Provider(message.clone())),
            None => Ok(ReviewResponse { text: self.review_text.clone() }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[tokio::test]
    async fn fake_emits_text_and_done_path() {
        let p = FakeProvider::new("fake").with_delay(0);
        let events = Arc::new(Mutex::new(Vec::new()));
        let e2 = Arc::clone(&events);
        let req = SendRequest {
            additional_directories: Vec::new(),
            thread_id: "t".into(),
            turn_id: "turn".into(),
            prompt: "hi".into(),
            inputs: None,
            project_root: "/tmp".into(),
            session_id: None,
            model: None,
            effort: None,
            fast_mode: false,
            permission_mode: None,
            on_event: Arc::new(move |v| e2.lock().unwrap().push(v)),
            on_session_opened: None,
            on_interaction: None,
            is_cancelled: Arc::new(|| false),
            consigne: None,
            goal: None,
            atelier_mcp: None,
            ..Default::default()
        };
        let r = p.send(req).await;
        assert!(r.ok);
        let ev = events.lock().unwrap();
        assert!(ev.iter().any(|e| e["kind"] == "text"));
        assert!(ev.iter().any(|e| e["kind"] == "delta"));
    }
}
