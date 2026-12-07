use crate::commands::{self, AppState, CreateAlbumInput, UpdateSpreadItemInput};
use crate::db::PhotoFilter;
use crate::error::AppError;
use crate::layout::SpreadRecord;
use crate::protocol::handle_media_request_readonly;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::UdpSocket;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;

const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncEvent {
    pub kind: String, // "library" | "photos" | "album" | "spreads" | "library_switched"
    pub album_id: Option<i64>,
    pub source: String, // "host" | "client"
}

#[derive(Debug, Clone, Serialize)]
pub struct LanServerStatus {
    pub running: bool,
    pub url: Option<String>,
    pub local_url: Option<String>,
    pub port: Option<u16>,
    pub pin: Option<String>,
    pub connected_clients: usize,
}

struct RunningServer {
    url: String,
    local_url: String,
    port: u16,
    pin: String,
    shutdown: Arc<AtomicBool>,
}

pub struct LanServerManager {
    running: RwLock<Option<RunningServer>>,
    tx: broadcast::Sender<SyncEvent>,
    connected_clients: Arc<AtomicUsize>,
}

impl LanServerManager {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(128);
        Self {
            running: RwLock::new(None),
            tx,
            connected_clients: Arc::new(AtomicUsize::new(0)),
        }
    }

    pub fn status(&self) -> LanServerStatus {
        let clients = self.connected_clients.load(Ordering::Relaxed);
        if let Ok(guard) = self.running.read() {
            if let Some(ref srv) = *guard {
                return LanServerStatus {
                    running: true,
                    url: Some(srv.url.clone()),
                    local_url: Some(srv.local_url.clone()),
                    port: Some(srv.port),
                    pin: Some(srv.pin.clone()),
                    connected_clients: clients,
                };
            }
        }
        LanServerStatus {
            running: false,
            url: None,
            local_url: None,
            port: None,
            pin: None,
            connected_clients: 0,
        }
    }

    pub fn broadcast(&self, kind: &str, album_id: Option<i64>, source: &str) {
        let _ = self.tx.send(SyncEvent {
            kind: kind.to_string(),
            album_id,
            source: source.to_string(),
        });
    }

    pub fn stop(&self, app: &AppHandle) -> LanServerStatus {
        if let Ok(mut guard) = self.running.write() {
            if let Some(srv) = guard.take() {
                srv.shutdown.store(true, Ordering::SeqCst);
            }
        }
        self.connected_clients.store(0, Ordering::Relaxed);
        let st = self.status();
        let _ = app.emit("lan-status-changed", &st);
        st
    }

    pub async fn start(
        &self,
        app: AppHandle,
        preferred_port: Option<u16>,
    ) -> Result<LanServerStatus, AppError> {
        {
            if let Ok(guard) = self.running.read() {
                if guard.is_some() {
                    return Ok(self.status());
                }
            }
        }

        let port = preferred_port.unwrap_or(47821);
        let listener = match TcpListener::bind(("0.0.0.0", port)).await {
            Ok(l) => l,
            Err(_) => TcpListener::bind(("0.0.0.0", 0))
                .await
                .map_err(|e| AppError::Message(format!("Failed to bind LAN server: {}", e)))?,
        };
        let actual_port = listener
            .local_addr()
            .map_err(|e| AppError::Message(e.to_string()))?
            .port();

        let lan_ip = detect_lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
        let pin = generate_pin();
        let url = format!("http://{}:{}", lan_ip, actual_port);
        let local_url = format!("http://127.0.0.1:{}", actual_port);

        let shutdown = Arc::new(AtomicBool::new(false));
        let shutdown_flag = shutdown.clone();

        let ctx = Arc::new(LanContext {
            app: app.clone(),
            pin: pin.clone(),
            tx: self.tx.clone(),
            connected_clients: self.connected_clients.clone(),
            shutdown: shutdown.clone(),
        });

        {
            let mut guard = self
                .running
                .write()
                .map_err(|e| AppError::Message(e.to_string()))?;
            *guard = Some(RunningServer {
                url,
                local_url,
                port: actual_port,
                pin,
                shutdown,
            });
        }

        tauri::async_runtime::spawn(async move {
            loop {
                if shutdown_flag.load(Ordering::SeqCst) {
                    break;
                }
                match tokio::time::timeout(Duration::from_millis(500), listener.accept()).await {
                    Ok(Ok((stream, _addr))) => {
                        let c = ctx.clone();
                        tauri::async_runtime::spawn(async move {
                            handle_connection(stream, c).await;
                        });
                    }
                    Ok(Err(_)) => break,
                    Err(_) => continue,
                }
            }
        });

        let st = self.status();
        let _ = app.emit("lan-status-changed", &st);
        Ok(st)
    }
}

struct LanContext {
    app: AppHandle,
    pin: String,
    tx: broadcast::Sender<SyncEvent>,
    connected_clients: Arc<AtomicUsize>,
    shutdown: Arc<AtomicBool>,
}

fn detect_lan_ip() -> Option<String> {
    // Does not send any packet; asks OS routing table for the primary outbound interface IP.
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    let addr = sock.local_addr().ok()?;
    Some(addr.ip().to_string())
}

fn generate_pin() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let seed = format!("{}:{}:pho-lan", nanos, pid);
    let hash = blake3::hash(seed.as_bytes());
    let b = hash.as_bytes();
    let num = u32::from_le_bytes([b[0], b[1], b[2], b[3]]) % 1_000_000;
    format!("{:06}", num)
}

struct HttpRequest {
    method: String,
    path: String,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut TcpStream) -> Option<HttpRequest> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];

    let header_end = loop {
        if buf.len() > MAX_HEADER_BYTES {
            return None;
        }
        let n = tokio::time::timeout(Duration::from_secs(15), stream.read(&mut tmp))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };

    let header_text = String::from_utf8_lossy(&buf[..header_end - 4]);
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if content_len > MAX_BODY_BYTES {
        return None;
    }

    let mut body = buf[header_end..].to_vec();
    while body.len() < content_len {
        let n = tokio::time::timeout(Duration::from_secs(15), stream.read(&mut tmp))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(content_len);

    let (path, query_str) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q),
        None => (target, ""),
    };
    let mut query = HashMap::new();
    for pair in query_str.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            query.insert(k.to_string(), v.to_string());
        }
    }

    Some(HttpRequest {
        method,
        path,
        query,
        headers,
        body,
    })
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    extra_headers: &[(&str, String)],
    body: &[u8],
) {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Length: {}\r\nConnection: close\r\n",
        status,
        reason,
        body.len()
    );
    for (k, v) in extra_headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes()).await;
    if !body.is_empty() {
        let _ = stream.write_all(body).await;
    }
    let _ = stream.flush().await;
}

async fn write_json(stream: &mut TcpStream, status: u16, reason: &str, val: &Value) {
    let bytes = serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec());
    write_http_response(
        stream,
        status,
        reason,
        &[
            ("Content-Type", "application/json; charset=utf-8".into()),
            ("Cache-Control", "no-store".into()),
        ],
        &bytes,
    )
    .await;
}

fn extract_pin(req: &HttpRequest) -> Option<String> {
    if let Some(v) = req.headers.get("x-pho-pin") {
        return Some(v.trim().to_string());
    }
    if let Some(cookie) = req.headers.get("cookie") {
        for part in cookie.split(';') {
            let trimmed = part.trim();
            if let Some(val) = trimmed.strip_prefix("pho_pin=") {
                return Some(val.trim().to_string());
            }
        }
    }
    if let Some(v) = req.query.get("pin") {
        return Some(v.trim().to_string());
    }
    None
}

fn is_authenticated(ctx: &LanContext, req: &HttpRequest) -> bool {
    extract_pin(req).as_deref() == Some(ctx.pin.as_str())
}

fn pin_cookie_header(pin: &str) -> String {
    format!("pho_pin={}; Path=/; HttpOnly; SameSite=Lax", pin)
}

async fn handle_connection(mut stream: TcpStream, ctx: Arc<LanContext>) {
    let Some(req) = read_http_request(&mut stream).await else {
        return;
    };

    // 1. Auth endpoints
    if req.method == "POST" && req.path == "/api/auth" {
        let pin = serde_json::from_slice::<Value>(&req.body)
            .ok()
            .and_then(|v| v.get("pin").and_then(|p| p.as_str()).map(|s| s.trim().to_string()))
            .unwrap_or_default();
        if pin == ctx.pin {
            let body = serde_json::to_vec(&json!({ "ok": true })).unwrap();
            write_http_response(
                &mut stream,
                200,
                "OK",
                &[
                    ("Content-Type", "application/json; charset=utf-8".into()),
                    ("Set-Cookie", pin_cookie_header(&ctx.pin)),
                ],
                &body,
            )
            .await;
        } else {
            write_json(
                &mut stream,
                401,
                "Unauthorized",
                &json!({ "ok": false, "error": "Invalid PIN" }),
            )
            .await;
        }
        return;
    }

    if req.method == "GET" && req.path == "/api/auth/status" {
        let authed = is_authenticated(&ctx, &req);
        let active_library = ctx
            .app
            .state::<AppState>()
            .active_library
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "default".to_string());
        write_json(
            &mut stream,
            200,
            "OK",
            &json!({
                "authenticated": authed,
                "active_library": active_library,
            }),
        )
        .await;
        return;
    }

    // 2. Live sync Server-Sent Events stream
    if req.method == "GET" && req.path == "/api/events" {
        if !is_authenticated(&ctx, &req) {
            write_json(&mut stream, 401, "Unauthorized", &json!({ "error": "Unauthorized" })).await;
            return;
        }
        handle_sse(stream, ctx).await;
        return;
    }

    // 3. DB-only RPC endpoint: POST /api/<cmd>
    if req.method == "POST" && req.path.starts_with("/api/") {
        if !is_authenticated(&ctx, &req) {
            write_json(&mut stream, 401, "Unauthorized", &json!({ "error": "Unauthorized" })).await;
            return;
        }
        let cmd = req.path.trim_start_matches("/api/").to_string();
        let payload: Value = if req.body.is_empty() {
            json!({})
        } else {
            serde_json::from_slice(&req.body).unwrap_or_else(|_| json!({}))
        };
        let app = ctx.app.clone();
        let cmd_clone = cmd.clone();
        let res = tokio::task::spawn_blocking(move || dispatch_db_command(&app, &cmd_clone, &payload))
            .await;
        match res {
            Ok(Ok((val, sync_evt))) => {
                if let Some((kind, album_id)) = sync_evt {
                    let evt = SyncEvent {
                        kind: kind.to_string(),
                        album_id,
                        source: "client".to_string(),
                    };
                    let _ = ctx.tx.send(evt.clone());
                    let _ = ctx.app.emit("pho-sync", &evt);
                }
                write_json(&mut stream, 200, "OK", &val).await;
            }
            Ok(Err(RpcError::Forbidden(msg))) => {
                write_json(&mut stream, 403, "Forbidden", &json!({ "error": msg })).await;
            }
            Ok(Err(RpcError::App(err))) => {
                write_json(&mut stream, 400, "Bad Request", &json!({ "error": err.to_string() })).await;
            }
            Err(e) => {
                write_json(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    &json!({ "error": e.to_string() }),
                )
                .await;
            }
        }
        return;
    }

    // 4. Read-only media endpoint: GET /media/<kind>/<id>
    if req.method == "GET" && req.path.starts_with("/media/") {
        if !is_authenticated(&ctx, &req) {
            write_http_response(&mut stream, 401, "Unauthorized", &[], b"").await;
            return;
        }
        let uri_path = req.path.trim_start_matches("/media").to_string();
        let app = ctx.app.clone();
        let res = tokio::task::spawn_blocking(move || {
            let state = app.state::<AppState>();
            let Ok(db) = state.current_db() else {
                return None;
            };
            Some(handle_media_request_readonly(
                &uri_path,
                &state.thumbs_dir,
                &state.previews_dir,
                &db,
            ))
        })
        .await;
        match res {
            Ok(Some(resp)) => {
                let code = resp.status().as_u16();
                let body = resp.into_body();
                if code == 200 {
                    write_http_response(
                        &mut stream,
                        200,
                        "OK",
                        &[
                            ("Content-Type", "image/jpeg".into()),
                            ("Cache-Control", "public, max-age=31536000, immutable".into()),
                        ],
                        &body,
                    )
                    .await;
                } else {
                    write_http_response(&mut stream, code, "Not Found", &[], b"").await;
                }
            }
            _ => {
                write_http_response(&mut stream, 500, "Internal Server Error", &[], b"").await;
            }
        }
        return;
    }

    // 5. Index with ?pin= auto-login redirect
    if req.method == "GET" && req.path == "/" {
        if let Some(pin) = req.query.get("pin") {
            if pin.trim() == ctx.pin {
                write_http_response(
                    &mut stream,
                    302,
                    "Found",
                    &[
                        ("Location", "/".into()),
                        ("Set-Cookie", pin_cookie_header(&ctx.pin)),
                    ],
                    b"",
                )
                .await;
                return;
            }
        }
    }

    // 6. Serve bundled frontend UI assets
    if req.method == "GET" {
        let rel = req.path.trim_start_matches('/');
        let target = if rel.is_empty() || rel.contains("..") {
            "index.html"
        } else {
            rel
        };
        serve_static_asset(&mut stream, &ctx.app, target).await;
        return;
    }

    write_http_response(&mut stream, 405, "Method Not Allowed", &[], b"").await;
}

struct ClientGuard {
    counter: Arc<AtomicUsize>,
    app: AppHandle,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::Relaxed);
        let st = self.app.state::<LanServerManager>().status();
        let _ = self.app.emit("lan-status-changed", &st);
    }
}

async fn handle_sse(mut stream: TcpStream, ctx: Arc<LanContext>) {
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n: connected\n\n";
    if stream.write_all(head.as_bytes()).await.is_err() {
        return;
    }
    let _ = stream.flush().await;

    ctx.connected_clients.fetch_add(1, Ordering::Relaxed);
    let _guard = ClientGuard {
        counter: ctx.connected_clients.clone(),
        app: ctx.app.clone(),
    };
    {
        let st = ctx.app.state::<LanServerManager>().status();
        let _ = ctx.app.emit("lan-status-changed", &st);
    }

    let mut rx = ctx.tx.subscribe();

    loop {
        if ctx.shutdown.load(Ordering::SeqCst) {
            break;
        }
        match tokio::time::timeout(Duration::from_secs(15), rx.recv()).await {
            Ok(Ok(sync_evt)) => {
                if let Ok(text) = serde_json::to_string(&sync_evt) {
                    let frame = format!("data: {}\n\n", text);
                    if stream.write_all(frame.as_bytes()).await.is_err() {
                        break;
                    }
                    let _ = stream.flush().await;
                }
            }
            Ok(Err(broadcast::error::RecvError::Lagged(_))) => {
                let frame = "data: {\"kind\":\"library\",\"album_id\":null,\"source\":\"host\"}\n\n";
                if stream.write_all(frame.as_bytes()).await.is_err() {
                    break;
                }
                let _ = stream.flush().await;
            }
            Ok(Err(broadcast::error::RecvError::Closed)) => break,
            Err(_) => {
                if stream.write_all(b": keepalive\n\n").await.is_err() {
                    break;
                }
                let _ = stream.flush().await;
            }
        }
    }
}

fn guess_mime(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "json" => "application/json; charset=utf-8",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn read_frontend_asset(app: &AppHandle, rel_path: &str) -> Option<(Vec<u8>, String)> {
    // 1. Tauri embedded bundle (production builds)
    if let Some(asset) = app.asset_resolver().get(rel_path.to_string()) {
        return Some((asset.bytes, asset.mime_type));
    }

    // 2. Fallback to ../dist on disk (convenient during `pnpm tauri dev`)
    let candidates = [
        PathBuf::from("../dist").join(rel_path),
        PathBuf::from("dist").join(rel_path),
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../dist")
            .join(rel_path),
    ];
    for path in candidates {
        if path.is_file() {
            if let Ok(bytes) = std::fs::read(&path) {
                return Some((bytes, guess_mime(rel_path).to_string()));
            }
        }
    }
    None
}

async fn serve_static_asset(stream: &mut TcpStream, app: &AppHandle, rel_path: &str) {
    let resolved = match read_frontend_asset(app, rel_path) {
        Some(v) => Some((rel_path, v)),
        None if !rel_path.contains('.') => {
            read_frontend_asset(app, "index.html").map(|v| ("index.html", v))
        }
        None => None,
    };

    let Some((actual_path, (bytes, mime))) = resolved else {
        if rel_path == "index.html" {
            let msg = b"Pho frontend dist/ not found. Run `pnpm build` first when testing in dev mode.";
            write_http_response(
                stream,
                503,
                "Service Unavailable",
                &[("Content-Type", "text/plain; charset=utf-8".into())],
                msg,
            )
            .await;
        } else {
            write_http_response(stream, 404, "Not Found", &[], b"").await;
        }
        return;
    };

    if actual_path == "index.html" {
        let html = String::from_utf8_lossy(&bytes);
        let inject = "<script>window.__PHO_REMOTE__=true;</script>";
        let patched = if html.contains("</head>") {
            html.replacen("</head>", &format!("{}</head>", inject), 1)
        } else {
            format!("{}{}", inject, html)
        };
        write_http_response(
            stream,
            200,
            "OK",
            &[
                ("Content-Type", "text/html; charset=utf-8".into()),
                ("Cache-Control", "no-cache".into()),
            ],
            patched.as_bytes(),
        )
        .await;
        return;
    }

    let cache = if actual_path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=300"
    };
    write_http_response(
        stream,
        200,
        "OK",
        &[("Content-Type", mime), ("Cache-Control", cache.into())],
        &bytes,
    )
    .await;
}

fn arg<T: serde::de::DeserializeOwned>(body: &Value, key: &str) -> Result<T, AppError> {
    let val = body
        .get(key)
        .cloned()
        .ok_or_else(|| AppError::Message(format!("Missing argument '{}'", key)))?;
    serde_json::from_value(val)
        .map_err(|e| AppError::Message(format!("Invalid argument '{}': {}", key, e)))
}

fn opt_arg<T: serde::de::DeserializeOwned>(body: &Value, key: &str) -> Result<Option<T>, AppError> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => serde_json::from_value(v.clone())
            .map(Some)
            .map_err(|e| AppError::Message(format!("Invalid argument '{}': {}", key, e))),
    }
}

enum RpcError {
    Forbidden(String),
    App(AppError),
}

impl From<AppError> for RpcError {
    fn from(e: AppError) -> Self {
        RpcError::App(e)
    }
}

fn to_val<T: Serialize>(res: Result<T, AppError>) -> Result<Value, RpcError> {
    let v = res?;
    serde_json::to_value(v).map_err(|e| RpcError::App(AppError::Message(e.to_string())))
}

/// Strictly DB-only allowlist of commands for LAN clients (no disk writes outside SQLite).
fn dispatch_db_command(
    app: &AppHandle,
    cmd: &str,
    body: &Value,
) -> Result<(Value, Option<(&'static str, Option<i64>)>), RpcError> {
    let state = app.state::<AppState>();

    match cmd {
        // --- Read-only ---
        "list_libraries" => Ok((to_val(commands::list_libraries(state))?, None)),
        "get_library_summary" => Ok((to_val(commands::get_library_summary(state))?, None)),
        "query_photos" => {
            let filter: PhotoFilter = arg(body, "filter")?;
            Ok((to_val(commands::query_photos(state, filter))?, None))
        }
        "get_album_spreads" => {
            let album_id: i64 = arg(body, "albumId")?;
            Ok((to_val(commands::get_album_spreads(state, album_id))?, None))
        }
        "get_photo_album_context" => {
            let photo_id: i64 = arg(body, "photoId")?;
            Ok((
                to_val(commands::get_photo_album_context(state, photo_id))?,
                None,
            ))
        }

        // --- Events & Tags (SQLite only) ---
        "recluster_library_events" => {
            let gap_hours: f64 = arg(body, "gapHours")?;
            let v = to_val(commands::recluster_library_events(state, gap_hours))?;
            Ok((v, Some(("library", None))))
        }
        "rename_event" => {
            let event_id: i64 = arg(body, "eventId")?;
            let title: String = arg(body, "title")?;
            let v = to_val(commands::rename_event(state, event_id, title))?;
            Ok((v, Some(("library", None))))
        }
        "create_tag" => {
            let name: String = arg(body, "name")?;
            let color: Option<String> = opt_arg(body, "color")?;
            let v = to_val(commands::create_tag(state, name, color))?;
            Ok((v, Some(("library", None))))
        }
        "delete_tag" => {
            let tag_id: i64 = arg(body, "tagId")?;
            let v = to_val(commands::delete_tag(state, tag_id))?;
            Ok((v, Some(("library", None))))
        }
        "add_tags_to_photos" => {
            let photo_ids: Vec<i64> = arg(body, "photoIds")?;
            let tag_ids: Vec<i64> = arg(body, "tagIds")?;
            let v = to_val(commands::add_tags_to_photos(state, photo_ids, tag_ids))?;
            Ok((v, Some(("photos", None))))
        }
        "remove_tag_from_photos" => {
            let photo_ids: Vec<i64> = arg(body, "photoIds")?;
            let tag_id: i64 = arg(body, "tagId")?;
            let v = to_val(commands::remove_tag_from_photos(state, photo_ids, tag_id))?;
            Ok((v, Some(("photos", None))))
        }

        // --- Albums, Visibility & Ratings (SQLite only) ---
        "create_album" => {
            let input: CreateAlbumInput = arg(body, "input")?;
            let v = to_val(commands::create_album(state, input))?;
            Ok((v, Some(("library", None))))
        }
        "update_album" => {
            let album_id: i64 = arg(body, "albumId")?;
            let input: CreateAlbumInput = arg(body, "input")?;
            let v = to_val(commands::update_album(state, album_id, input))?;
            Ok((v, Some(("album", Some(album_id)))))
        }
        "delete_album" => {
            let album_id: i64 = arg(body, "albumId")?;
            let v = to_val(commands::delete_album(state, album_id))?;
            Ok((v, Some(("library", None))))
        }
        "add_photos_to_album" => {
            let album_id: i64 = arg(body, "albumId")?;
            let photo_ids: Vec<i64> = arg(body, "photoIds")?;
            let sort_by: Option<String> = opt_arg(body, "sortBy")?;
            let v = to_val(commands::add_photos_to_album(
                state, album_id, photo_ids, sort_by,
            ))?;
            Ok((v, Some(("album", Some(album_id)))))
        }
        "remove_photos_from_album" => {
            let album_id: i64 = arg(body, "albumId")?;
            let photo_ids: Vec<i64> = arg(body, "photoIds")?;
            let v = to_val(commands::remove_photos_from_album(
                state, album_id, photo_ids,
            ))?;
            Ok((v, Some(("album", Some(album_id)))))
        }
        "set_photos_hidden" => {
            let photo_ids: Vec<i64> = arg(body, "photoIds")?;
            let hidden: bool = arg(body, "hidden")?;
            let v = to_val(commands::set_photos_hidden(state, photo_ids, hidden))?;
            Ok((v, Some(("photos", None))))
        }
        "set_photo_rating" => {
            let photo_id: i64 = arg(body, "photoId")?;
            let rating: i32 = arg(body, "rating")?;
            let v = to_val(commands::set_photo_rating(state, photo_id, rating))?;
            Ok((v, Some(("photos", None))))
        }

        // --- Spreads & Layouts (SQLite only) ---
        "create_spread" => {
            let album_id: i64 = arg(body, "albumId")?;
            let title: Option<String> = opt_arg(body, "title")?;
            let v = to_val(commands::create_spread(state, album_id, title))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "update_spread" => {
            let spread_id: i64 = arg(body, "spreadId")?;
            let title: Option<String> = opt_arg(body, "title")?;
            let background_color: Option<String> = opt_arg(body, "backgroundColor")?;
            let v = to_val(commands::update_spread(
                state,
                spread_id,
                title,
                background_color,
            ))?;
            Ok((v, Some(("spreads", None))))
        }
        "delete_spread" => {
            let album_id: i64 = arg(body, "albumId")?;
            let spread_id: i64 = arg(body, "spreadId")?;
            let v = to_val(commands::delete_spread(state, album_id, spread_id))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "reorder_spreads" => {
            let album_id: i64 = arg(body, "albumId")?;
            let spread_ids: Vec<i64> = arg(body, "spreadIds")?;
            let v = to_val(commands::reorder_spreads(state, album_id, spread_ids))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "apply_page_template" => {
            let album_id: i64 = arg(body, "albumId")?;
            let spread_id: i64 = arg(body, "spreadId")?;
            let side: String = arg(body, "side")?;
            let template: String = arg(body, "template")?;
            let v = to_val(commands::apply_page_template(
                state, album_id, spread_id, side, template,
            ))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "place_photo_on_spread" => {
            let album_id: i64 = arg(body, "albumId")?;
            let spread_id: i64 = arg(body, "spreadId")?;
            let photo_id: i64 = arg(body, "photoId")?;
            let side: String = arg(body, "side")?;
            let x_mm: Option<f64> = opt_arg(body, "xMm")?;
            let y_mm: Option<f64> = opt_arg(body, "yMm")?;
            let v = to_val(commands::place_photo_on_spread(
                state, album_id, spread_id, photo_id, side, x_mm, y_mm,
            ))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "update_spread_item" => {
            let album_id: i64 = arg(body, "albumId")?;
            let item_id: i64 = arg(body, "itemId")?;
            let input: UpdateSpreadItemInput = arg(body, "input")?;
            let v = to_val(commands::update_spread_item(
                state, album_id, item_id, input,
            ))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "swap_spread_items" => {
            let album_id: i64 = arg(body, "albumId")?;
            let item_a_id: i64 = arg(body, "itemAId")?;
            let item_b_id: i64 = arg(body, "itemBId")?;
            let v = to_val(commands::swap_spread_items(
                state, album_id, item_a_id, item_b_id,
            ))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "remove_spread_item" => {
            let album_id: i64 = arg(body, "albumId")?;
            let item_id: i64 = arg(body, "itemId")?;
            let v = to_val(commands::remove_spread_item(state, album_id, item_id))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "auto_layout_album" => {
            let album_id: i64 = arg(body, "albumId")?;
            let strategy: String = arg(body, "strategy")?;
            let max_per_page: usize = arg(body, "maxPerPage")?;
            let layout_mode: Option<String> = opt_arg(body, "layoutMode")?;
            let v = to_val(commands::auto_layout_album(
                state,
                album_id,
                strategy,
                max_per_page,
                layout_mode,
            ))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "rebalance_album_spreads" => {
            let album_id: i64 = arg(body, "albumId")?;
            let max_per_page: usize = arg(body, "maxPerPage")?;
            let layout_mode: String = arg(body, "layoutMode")?;
            let include_unplaced: bool = arg(body, "includeUnplaced")?;
            let v = to_val(commands::rebalance_album_spreads(
                state,
                album_id,
                max_per_page,
                layout_mode,
                include_unplaced,
            ))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "move_spread_item" => {
            let album_id: i64 = arg(body, "albumId")?;
            let item_id: i64 = arg(body, "itemId")?;
            let target_spread_id: i64 = arg(body, "targetSpreadId")?;
            let target_side: String = arg(body, "targetSide")?;
            let mode: String = arg(body, "mode")?;
            let v = to_val(commands::move_spread_item(
                state,
                album_id,
                item_id,
                target_spread_id,
                target_side,
                mode,
            ))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }
        "restore_album_spreads" => {
            let album_id: i64 = arg(body, "albumId")?;
            let spreads: Vec<SpreadRecord> = arg(body, "spreads")?;
            let v = to_val(commands::restore_album_spreads(state, album_id, spreads))?;
            Ok((v, Some(("spreads", Some(album_id)))))
        }

        // --- Anything else (disk writes, folder scanning, exports, library switching) ---
        _ => Err(RpcError::Forbidden(format!(
            "Command '{}' is host-only and not permitted from LAN clients.",
            cmd
        ))),
    }
}
