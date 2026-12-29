//! Provider engine (plan 033 Portes 5–8).
//!
//! Transport and lifecycle are shared; capabilities stay provider-specific.

pub mod agent_groups;
mod acp_map;
mod acp_rpc;
mod acp_session;
mod acp_tools;
mod antigravity;
mod antigravity_map;
mod api;
mod claude;
mod claude_droits;
mod cli_login;
mod claude_history;
mod claude_parse;
mod claude_permissions;
mod claude_session;
mod codex;
mod codex_approvals;
mod codex_parse;
mod codex_rpc;
mod codex_session;
mod codex_apps;
mod codex_supervision;
mod codex_turn;
mod cut;
mod failure_text;
mod file_change;
#[cfg(all(test, unix))]
mod failure_tests;
#[cfg(all(test, unix))]
mod faux_claude;
mod fake;
#[cfg(test)]
mod faux_programme;
mod images;
mod kimi;
mod kimi_map;
mod opencode;
mod opencode_commands;
mod opencode_parse;
mod opencode_server;
mod opencode_session;
mod opencode_tools;
mod outil_mcp;
mod registry;
mod retry_note;
mod sse;
mod tool_detail;
mod tool_output;
mod traits;
mod turn_idle;

pub use api::{
    load_api_configs, load_api_provider_list, model_id, needs_api_key, provider_models, write_api_configs,
    ApiChatProvider, ApiProviderConfig,
};
pub use antigravity::{
    interaction_spec as antigravity_interaction_spec, AntigravityProvider,
    PERMISSION_METHOD as ANTIGRAVITY_PERMISSION_METHOD,
};
pub use claude::ClaudeProvider;
pub use claude_history::{
    claude_subagent_events, load_claude_subagent_history, open_claude_subagent_history,
};
pub use claude_parse::{parse_line, parse_message, ClaudeStreamState};
pub use claude_permissions::interaction_spec as claude_interaction_spec;
pub use codex::CodexProvider;
pub use codex_approvals::approval_spec as codex_approval_spec;
pub use codex_parse::{command_label, map_turn_notification, TurnMapState};
pub use cut::{identity, Cut, Fork, Resume};
pub use failure_text::{not_installed, plain};
pub use fake::FakeProvider;
pub use images::{
    generate_image, resolve_ark_api_key, resolve_ark_model, DEFAULT_MODEL as IMAGE_DEFAULT_MODEL,
};
pub use kimi::KimiProvider;
pub use kimi_map::map_kimi_session_update;
pub use opencode::OpenCodeProvider;
pub use opencode_parse::{normalize_opencode_message, parse_opencode_jsonl};
pub use registry::{
    api_provider, build_registry, build_registry_except, builtin_catalog, is_builtin_id, provider_status_list,
    retired_agent, ProviderId,
};
pub use tool_output::{bounded_input, readable as readable_output, ToolOutput};
pub use traits::{
    AtelierMcpLaunch, CommitMessageDetails, RestrictionMcp, RestrictionSkills, InteractionFn, PermissionGrants, Provider, ProviderCaps, ReviewError,
    ReviewAccess, ReviewAnnotations, ReviewRequest, ReviewResponse, RewriteOptions,
    SendRequest, SendResult, SessionBindingFn, SlashMessage, SteerOutcome, SteerRequest, REVIEW_ANNOTATIONS_READONLY_ENV,
    REVIEW_ANNOTATIONS_SERVER, REVIEW_ANNOTATION_TOOLS, REVIEW_PROVIDER_TIMEOUT, REVIEW_READ_TOOLS,
};
