use crate::{
    device_sync::{Invitation, Scope, SyncService},
    main_window,
    workspaces::{Workspaces, run, run_checked},
};
use serde_json::{Value, json};
use std::sync::Arc;
use tauri::State;

fn active_workspace_id(
    sessions: &repeaty_workspace::sessions::Sessions,
    token: &str,
) -> Result<String, String> {
    match sessions.active_identity() {
        Some((workspace_id, active_token)) if active_token == token => Ok(workspace_id.to_owned()),
        _ => Err("sync-workspace-changed".into()),
    }
}

#[tauri::command]
pub async fn device_sync_request(
    window: tauri::WebviewWindow,
    state: State<'_, Workspaces>,
    service: State<'_, Arc<SyncService>>,
    token: String,
    method: String,
    payload: Value,
) -> Result<Value, String> {
    main_window(&window)?;
    let check = token.clone();
    let host = service.inner().clone();
    let (workspace_id, journal, transport) = run_checked(&state, move |s| {
        let journal = s
            .sync_request(&check, "journal/status", Value::Null)
            .map_err(|e| e.0.to_owned())?;
        let workspace_id = active_workspace_id(s, &check)?;
        if let Some(group) = journal["groupId"].as_str() {
            host.activate(Scope {
                token: check,
                workspace_id: workspace_id.clone(),
                group_id: group.into(),
            })?;
        } else {
            host.deactivate();
        }
        let transport = host.status()?;
        Ok((workspace_id, journal, transport))
    })
    .await?;

    if method == "status" {
        return Ok(json!({ "transport": transport, "journal": journal }));
    }

    match method.as_str() {
        "start" => {
            let group_id = payload["groupId"]
                .as_str()
                .ok_or("sync-invalid-group")?
                .to_owned();
            let relay_url = payload.get("relayUrl").and_then(Value::as_str);
            let access_token = payload.get("accessToken").and_then(Value::as_str);
            let (validated_url, validated_token) =
                SyncService::validate_start_inputs(&group_id, relay_url, access_token)?;
            let host = service.inner().clone();
            run_checked(&state, move |s| {
                let current = s
                    .sync_request(&token, "journal/status", Value::Null)
                    .map_err(|e| e.0.to_owned())?;
                let workspace_id = active_workspace_id(s, &token)?;
                let was_ungrouped = current["groupId"].is_null();
                s.sync_request(&token, "start", json!({ "groupId": group_id }))
                    .map_err(|e| e.0.to_owned())?;
                match host.start_group(
                    Scope {
                        token: token.clone(),
                        workspace_id,
                        group_id,
                    },
                    validated_url,
                    validated_token,
                ) {
                    Ok(status) => Ok(status),
                    Err(error) => {
                        if was_ungrouped {
                            let _ = s.sync_request(&token, "leave", Value::Null);
                        }
                        Err(error)
                    }
                }
            })
            .await
        }
        "configure" => {
            let relay_url = payload["relayUrl"]
                .as_str()
                .ok_or("sync-invalid-relay-url")?
                .to_owned();
            let access_token = payload
                .get("accessToken")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let clear_access_token = payload["clearAccessToken"].as_bool().unwrap_or(false);
            SyncService::validate_configure_inputs(
                &relay_url,
                access_token.as_deref(),
                clear_access_token,
            )?;
            let host = service.inner().clone();
            run_checked(&state, move |s| {
                let current = s
                    .sync_request(&token, "journal/status", Value::Null)
                    .map_err(|e| e.0.to_owned())?;
                let group_id = current["groupId"]
                    .as_str()
                    .ok_or("sync-not-enabled")?
                    .to_owned();
                let workspace_id = active_workspace_id(s, &token)?;
                host.configure_group(
                    Scope {
                        token,
                        workspace_id,
                        group_id,
                    },
                    &relay_url,
                    access_token.as_deref(),
                    clear_access_token,
                )
            })
            .await
        }
        "check" => {
            let relay_url = payload.get("relayUrl").and_then(Value::as_str);
            let access_token = payload.get("accessToken").and_then(Value::as_str);
            let clear_access_token = payload["clearAccessToken"].as_bool().unwrap_or(false);
            service
                .inner()
                .check_relay(relay_url, access_token, clear_access_token)
                .await
        }
        "join" => {
            let invitation: Invitation = serde_json::from_value(payload["invitation"].clone())
                .map_err(|_| "sync-invalid-invitation")?;
            let clear_pristine_starter = payload["clearPristineStarter"].as_bool().unwrap_or(false);
            let group = SyncService::validate_invitation(invitation)?;
            let group_id = group.group_id.clone();
            let host = service.inner().clone();
            run_checked(&state, move |s| {
                let current = s
                    .sync_request(&token, "journal/status", Value::Null)
                    .map_err(|e| e.0.to_owned())?;
                if !current["groupId"].is_null() {
                    return Err("sync-already-grouped".into());
                }
                let workspace_id = active_workspace_id(s, &token)?;
                s.sync_request(
                    &token,
                    "start",
                    json!({
                        "groupId": group_id,
                        "clearPristineStarter": clear_pristine_starter,
                    }),
                )
                .map_err(|e| e.0.to_owned())?;
                match host.join_group(
                    Scope {
                        token: token.clone(),
                        workspace_id,
                        group_id,
                    },
                    group,
                ) {
                    Ok(status) => Ok(status),
                    Err(error) => {
                        let _ = s.sync_request(&token, "leave", Value::Null);
                        Err(error)
                    }
                }
            })
            .await
        }
        "leave" => {
            let host = service.inner().clone();
            run_checked(&state, move |s| {
                let current = s
                    .sync_request(&token, "journal/status", Value::Null)
                    .map_err(|e| e.0.to_owned())?;
                let workspace_id = active_workspace_id(s, &token)?;
                if let Some(group_id) = current["groupId"].as_str() {
                    let left = s
                        .sync_request(&token, "leave", Value::Null)
                        .map_err(|e| e.0.to_owned())?;
                    host.leave_group(&workspace_id, group_id)?;
                    Ok(left)
                } else {
                    host.deactivate();
                    Ok(current)
                }
            })
            .await
        }
        "invite" | "pause" | "resume" | "cancel" | "diagnostics" | "deactivate" => {
            let host = service.inner().clone();
            run_checked(&state, move |sessions| {
                sessions
                    .sync_request(&token, "journal/status", Value::Null)
                    .map_err(|e| e.0.to_owned())?;
                match method.as_str() {
                    "invite" => serde_json::to_value(host.invite()?)
                        .map_err(|_| "sync-operation-failed".into()),
                    "pause" => host.pause(true),
                    "resume" => host.pause(false),
                    "cancel" => host.cancel(),
                    "diagnostics" => host.diagnostics(),
                    "deactivate" => {
                        host.deactivate();
                        Ok(Value::Null)
                    }
                    _ => Err("sync-invalid-method".into()),
                }
            })
            .await
        }
        "relay/status"
        | "relay/events/push"
        | "relay/events/pull"
        | "relay/objects/list"
        | "relay/objects/init"
        | "relay/objects/write"
        | "relay/objects/read"
        | "relay/objects/finish" => {
            let group_id = journal["groupId"]
                .as_str()
                .ok_or("sync-not-enabled")?
                .to_owned();
            service
                .inner()
                .relay_request(
                    Scope {
                        token,
                        workspace_id,
                        group_id,
                    },
                    &method,
                    payload,
                )
                .await
        }
        "snapshot" | "journal/status" | "journal/list" | "journal/receive" | "objects/info"
        | "objects/read" | "objects/write" | "objects/finish" => {
            run(&state, move |s| s.sync_request(&token, &method, payload)).await
        }
        _ => Err("sync-invalid-method".into()),
    }
}
