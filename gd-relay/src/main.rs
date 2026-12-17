//! gd-relay: lets the Geometry Dash web port reach GD's servers from your own machine.
//!
//! Browsers can't call boomlings.com directly (no CORS), and the shared relays the web port uses are blocked by GD's
//! Cloudflare. This relay runs on a normal connection (your PC or a small server) and forwards the page's requests:
//!
//!     GET|POST /?url=<encoded https URL>
//!
//! Only Geometry Dash hosts (boomlings, GD's CDNs, Newgrounds audio) and Google Drive (for a zip of your own game
//! files) are forwarded, so it is not an open proxy.
//! Newgrounds' download page refuses non-browser clients, so `newgrounds.com/audio/download/<id>` is resolved to the
//! song's real file through GD's own song server first.
//!
//! Usage: gd-relay [--listen 127.0.0.1:8790]
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::Duration;

const MAX_BODY: u64 = 64 << 20; // request bodies only

fn main() {
    let mut listen = "127.0.0.1:8790".to_string();
    let args: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--listen" if i + 1 < args.len() => {
                listen = args[i + 1].clone();
                i += 1;
            }
            "-h" | "--help" => {
                println!("gd-relay [--listen ADDR:PORT]   (default 127.0.0.1:8790)");
                return;
            }
            other => {
                eprintln!("unknown argument {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }
    let server = TcpListener::bind(&listen).unwrap_or_else(|e| {
        eprintln!("cannot listen on {listen}: {e}");
        std::process::exit(1);
    });
    println!("gd-relay listening on http://{listen}");
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(60)))
        .build()
        .into();
    for conn in server.incoming() {
        let Ok(conn) = conn else { continue };
        let agent = agent.clone();
        std::thread::spawn(move || {
            let _ = conn.set_read_timeout(Some(Duration::from_secs(30)));
            if let Err(e) = handle(conn, &agent) {
                eprintln!("[relay] {e}");
            }
        });
    }
}

struct Request {
    method: String,
    target: String,
    content_type: Option<String>,
    body: Vec<u8>,
}

fn read_request(conn: &TcpStream) -> std::io::Result<Option<Request>> {
    let mut rd = BufReader::new(conn);
    let mut line = String::new();
    if rd.read_line(&mut line)? == 0 {
        return Ok(None);
    }
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("").to_string();
    let (mut len, mut content_type) = (0u64, None);
    loop {
        let mut h = String::new();
        if rd.read_line(&mut h)? == 0 || h == "\r\n" || h == "\n" {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            let v = v.trim();
            match k.trim().to_ascii_lowercase().as_str() {
                "content-length" => len = v.parse().unwrap_or(0),
                "content-type" => content_type = Some(v.to_string()),
                _ => {}
            }
        }
    }
    if len > MAX_BODY {
        return Ok(None);
    }
    let mut body = vec![0; len as usize];
    rd.read_exact(&mut body)?;
    Ok(Some(Request { method, target, content_type, body }))
}

fn cors() -> &'static str {
    // Access-Control-Allow-Private-Network lets an https site (GitHub Pages) call a relay on localhost / your LAN
    "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
     Access-Control-Allow-Headers: *\r\nAccess-Control-Expose-Headers: *\r\nAccess-Control-Allow-Private-Network: true\r\n\
     Access-Control-Max-Age: 86400\r\n"
}

fn reply(conn: &mut TcpStream, status: u16, ctype: &str, body: &[u8]) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {}\r\n{}Content-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        if status < 400 { "OK" } else { "Error" },
        cors(),
        body.len()
    );
    conn.write_all(head.as_bytes())?;
    conn.write_all(body)?;
    conn.flush()
}

fn handle(mut conn: TcpStream, agent: &ureq::Agent) -> std::io::Result<()> {
    let Some(req) = read_request(&conn)? else { return Ok(()) };
    if req.method == "OPTIONS" {
        return reply(&mut conn, 204, "text/plain", b"");
    }
    let Some(url) = req.target.split_once("url=").map(|(_, u)| url_decode(u.split('&').next().unwrap_or(u))) else {
        return reply(&mut conn, 200, "text/plain", b"gd-relay is running. Use /?url=<encoded URL>.\n");
    };
    if !allowed(&url) {
        eprintln!("[relay] refused {url}");
        return reply(&mut conn, 403, "text/plain", b"gd-relay only forwards Geometry Dash servers\n");
    }
    let post = req.method == "POST";
    eprintln!("[relay] {} {}", req.method, url.split('?').next().unwrap_or(&url));
    let res = match (post, newgrounds_song_id(&url)) {
        (true, _) => {
            let ct = req.content_type.as_deref().unwrap_or("application/x-www-form-urlencoded");
            agent.post(&url).header("Content-Type", ct).header("User-Agent", "").send(&req.body[..])
        }
        (false, Some(id)) => {
            // newgrounds.com/audio/download refuses non-browsers, so it is never fetched; the song's own links are
            let mut last = Err(ureq::Error::ConnectionFailed);
            for u in song_urls(agent, &id) {
                let r = agent.get(&u).header("User-Agent", "").call();
                let ok = matches!(&r, Ok(resp) if resp.status().is_success());
                last = r;
                if ok {
                    break;
                }
            }
            last
        }
        (false, None) => agent.get(&url).header("User-Agent", "").call(),
    };
    match res {
        Ok(r) => {
            // streamed, so a big file (a zip of the game's files from Google Drive) never sits in memory
            let status = r.status().as_u16();
            let header = |n: &str| r.headers().get(n).and_then(|v| v.to_str().ok()).map(str::to_string);
            let ctype = header("content-type").unwrap_or_else(|| "application/octet-stream".into());
            let len = header("content-length");
            let mut head = format!("HTTP/1.1 {status} {}\r\n{}Content-Type: {ctype}\r\nConnection: close\r\n", if status < 400 { "OK" } else { "Error" }, cors());
            if let Some(l) = len {
                head += &format!("Content-Length: {l}\r\n");
            }
            head += "\r\n";
            conn.write_all(head.as_bytes())?;
            let mut body = r.into_body().into_reader();
            std::io::copy(&mut body, &mut conn)?;
            conn.flush()
        }
        Err(e) => reply(&mut conn, 502, "text/plain", format!("upstream error: {e}\n").as_bytes()),
    }
}

fn host_of(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let host = rest.split(['/', '?', '#']).next()?;
    Some(host.split(':').next()?.to_ascii_lowercase())
}

fn allowed(url: &str) -> bool {
    let Some(h) = host_of(url) else { return false };
    let under = |d: &str| h == d || h.ends_with(&format!(".{d}"));
    under("boomlings.com")
        || under("robtopgames.org")
        || under("ngfiles.com")
        || under("newgrounds.com")
        || h == "geometrydashfiles.b-cdn.net"
        || h == "geometrydashcontent.b-cdn.net"
        // Google Drive, for loading a zip of your own game files from a link (Drive doesn't allow browsers to)
        || h == "drive.google.com"
        || h == "drive.usercontent.google.com"
        || h.ends_with(".googleusercontent.com")
}

fn url_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut k = 0;
    while k < b.len() {
        if b[k] == b'%' && k + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[k + 1..k + 3], 16) {
                out.push(v);
                k += 3;
                continue;
            }
        }
        out.push(if b[k] == b'+' { b' ' } else { b[k] });
        k += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// `newgrounds.com/audio/download/<id>` refuses non-browser clients (403); returns the song id for that route
fn newgrounds_song_id(u: &str) -> Option<String> {
    for pre in ["https://www.newgrounds.com/audio/download/", "http://www.newgrounds.com/audio/download/", "https://newgrounds.com/audio/download/"] {
        if let Some(rest) = u.strip_prefix(pre) {
            let id: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if !id.is_empty() {
                return Some(id);
            }
        }
    }
    None
}

/// a song link is only fetched if it is https, has no credentials or port, and is on a song host
fn song_url_allowed(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') || authority.contains(':') {
        return false;
    }
    let h = authority.to_ascii_lowercase();
    let under = |d: &str| h == d || h.ends_with(&format!(".{d}"));
    under("ngfiles.com")
        || under("newgrounds.com")
        || h == "geometrydashfiles.b-cdn.net"
        || h == "geometrydashcontent.b-cdn.net"
}

/// links to try for a song: the one GD's song server gives (field 10), a link rebuilt from the title, GD's CDN mirror
fn song_urls(agent: &ureq::Agent, id: &str) -> Vec<String> {
    let mut out = Vec::new();
    let body = format!("songID={id}&secret=Wmfd2893gb7");
    if let Ok(mut r) = agent
        .post("https://www.boomlings.com/database/getGJSongInfo.php")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("User-Agent", "")
        .send(body.as_bytes())
    {
        if let Ok(text) = r.body_mut().read_to_string() {
            let parts: Vec<&str> = text.split("~|~").collect();
            let mut name = String::new();
            for kv in parts.chunks(2) {
                if kv.len() == 2 && kv[0] == "10" && !kv[1].is_empty() {
                    let link = url_decode(kv[1]);
                    if song_url_allowed(&link) {
                        out.push(link);
                    } else {
                        eprintln!("[relay] song {id}: link from song info is not on a song host, skipped");
                    }
                }
                if kv.len() == 2 && kv[0] == "2" {
                    name = kv[1].to_string();
                }
            }
            if out.is_empty() {
                if let (Ok(n), false) = (id.parse::<u64>(), name.is_empty()) {
                    if n >= 469_775 {
                        let clean: String = name
                            .replace(' ', "-")
                            .replace('&', "amp")
                            .replace('<', "lt")
                            .replace('>', "gt")
                            .replace('"', "quot")
                            .chars()
                            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                            .take(26)
                            .collect();
                        if !clean.is_empty() {
                            out.push(format!("https://audio.ngfiles.com/{}/{n}_{clean}.mp3", n - n % 1000));
                        }
                    }
                }
            }
        }
    }
    let mirror = format!("https://geometrydashcontent.b-cdn.net/songs/{id}.mp3");
    if !out.contains(&mirror) {
        out.push(mirror);
    }
    out
}
