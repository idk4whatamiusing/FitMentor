use std::sync::Mutex;
use tauri::State;

#[derive(Default)]
struct Session(Mutex<Option<String>>);

#[tauri::command]
fn get_session_token(session: State<'_, Session>) -> Result<Option<String>, String> {
    session
        .0
        .lock()
        .map(|token| token.clone())
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn set_session_token(session: State<'_, Session>, token: Option<String>) -> Result<(), String> {
    *session.0.lock().map_err(|error| error.to_string())? = token;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Session::default())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_session_token,
            set_session_token
        ])
        .run(tauri::generate_context!())
        .expect("error while running FitMentor");
}
