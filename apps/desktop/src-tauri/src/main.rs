#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod secrets;
mod sidecar;

use serde_json::{json, Value};
use sidecar::Sidecar;
use tauri::{Manager, State};

fn fail(code: &str, message: impl std::fmt::Display) -> Value {
    json!({ "code": code, "message": message.to_string() })
}

/// The only bridge from the UI to the backend. Passwords are written to the OS
/// credential store here and are never returned to the webview.
fn handle(sidecar: &Sidecar, method: &str, mut params: Value) -> Result<Value, Value> {
    let id = |v: &Value| v.as_str().map(str::to_owned);
    match method {
        "connections.save" => {
            let password = params.as_object_mut().and_then(|p| p.remove("password"));
            let saved = sidecar.call(method, params)?;
            if let (Some(key), Some(Value::String(secret))) = (id(&saved["id"]), password) {
                secrets::set(&key, &secret).map_err(|e| fail("CREDENTIAL_STORE", e))?;
            }
            Ok(saved)
        }
        "connections.open" | "connections.test" => {
            let key = id(&params["id"]).or_else(|| id(&params["profile"]["id"]));
            if params["password"].is_null() {
                if let Some(secret) = key.and_then(|k| secrets::get(&k)) {
                    params["password"] = Value::String(secret);
                }
            }
            sidecar.call(method, params)
        }
        "connections.duplicate" => {
            let source = id(&params["id"]);
            let copy = sidecar.call(method, params)?;
            if let (Some(secret), Some(key)) = (source.and_then(|k| secrets::get(&k)), id(&copy["id"])) {
                secrets::set(&key, &secret).map_err(|e| fail("CREDENTIAL_STORE", e))?;
            }
            Ok(copy)
        }
        "connections.delete" => {
            let key = id(&params["id"]);
            let result = sidecar.call(method, params)?;
            if let Some(k) = key {
                secrets::delete(&k);
            }
            Ok(result)
        }
        _ => sidecar.call(method, params),
    }
}

#[tauri::command]
async fn rpc(sidecar: State<'_, Sidecar>, method: String, params: Value) -> Result<Value, Value> {
    let sidecar = sidecar.inner().clone();
    tauri::async_runtime::spawn_blocking(move || handle(&sidecar, &method, params))
        .await
        .map_err(|e| fail("INTERNAL", e))?
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let resources = app.path().resource_dir()?;
            let data = app.path().app_data_dir()?;
            // Node cannot open Windows verbatim (\\?\) paths.
            let script = dunce::simplified(&resources).join("backend").join("main.cjs");
            app.manage(Sidecar::new(script, data)?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![rpc])
        .run(tauri::generate_context!())
        .expect("failed to start Beehive");
}
