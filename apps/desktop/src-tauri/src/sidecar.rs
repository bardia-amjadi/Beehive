//! Owns the bundled Node.js backend and matches its responses to requests.
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};

use serde_json::{json, Value};

type Waiting = Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>;

struct Process {
    child: Child,
    stdin: ChildStdin,
    waiting: Waiting,
}

#[derive(Clone)]
pub struct Sidecar {
    script: PathBuf,
    data: PathBuf,
    process: Arc<Mutex<Option<Process>>>,
    next: Arc<AtomicU64>,
}

fn spawn(script: &PathBuf, data: &PathBuf) -> std::io::Result<Process> {
    // Tauri places the sidecar binary next to the application executable.
    let node = std::env::current_exe()?.with_file_name(if cfg!(windows) { "beehive-node.exe" } else { "beehive-node" });
    let mut command = Command::new(node);
    command
        .arg("--disable-warning=ExperimentalWarning")
        .arg(script)
        .env("BEEHIVE_DATA_DIR", data)
        .env_remove("BEEHIVE_PROVIDERS_DIR")
        .env_remove("NODE_OPTIONS")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn()?;
    let stdin = child.stdin.take().expect("piped");
    let stdout = child.stdout.take().expect("piped");
    let waiting: Waiting = Default::default();
    let pending = waiting.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(sender) = message["id"].as_u64().and_then(|id| pending.lock().unwrap().remove(&id)) {
                let _ = sender.send(message);
            }
        }
        // Backend exited: dropping the senders wakes every caller with an error.
        pending.lock().unwrap().clear();
    });
    Ok(Process { child, stdin, waiting })
}

impl Sidecar {
    pub fn new(script: PathBuf, data: PathBuf) -> std::io::Result<Self> {
        let process = spawn(&script, &data)?;
        Ok(Self { script, data, process: Arc::new(Mutex::new(Some(process))), next: Arc::default() })
    }

    pub fn call(&self, method: &str, params: Value) -> Result<Value, Value> {
        let lost = |detail: &str| json!({ "code": "BACKEND_UNAVAILABLE", "message": format!("The backend stopped: {detail}. Reconnect and try again.") });
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (sender, receiver) = mpsc::channel();
        {
            let mut slot = self.process.lock().unwrap();
            // Restart a backend that has exited.
            if slot.as_mut().is_some_and(|p| !matches!(p.child.try_wait(), Ok(None))) {
                *slot = None;
            }
            if slot.is_none() {
                *slot = Some(spawn(&self.script, &self.data).map_err(|e| lost(&e.to_string()))?);
            }
            let process = slot.as_mut().expect("just started");
            process.waiting.lock().unwrap().insert(id, sender);
            let line = format!("{}\n", json!({ "id": id, "method": method, "params": params }));
            if let Err(e) = process.stdin.write_all(line.as_bytes()) {
                *slot = None;
                return Err(lost(&e.to_string()));
            }
        }
        let mut reply = receiver.recv().map_err(|_| lost("process exited"))?;
        match reply.get_mut("error") {
            Some(error) => Err(error.take()),
            None => Ok(reply["result"].take()),
        }
    }
}
