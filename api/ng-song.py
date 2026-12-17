from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
import json
import re
import requests
from bs4 import BeautifulSoup


def send_json(handler, status, payload):
    body = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
    handler.send_header("Access-Control-Allow-Headers", "Content-Type")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


class handler(BaseHTTPRequestHandler):
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        params = parse_qs(urlparse(self.path).query)
        song_id = (params.get("id") or [""])[0].strip()

        if not re.fullmatch(r"[0-9]{1,12}", song_id):
            send_json(self, 400, {
                "ok": False,
                "error": "invalid_song_id",
                "message": "Provide a numeric Newgrounds audio ID using ?id=892764."
            })
            return

        page_url = f"https://www.newgrounds.com/audio/listen/{song_id}"

        try:
            response = requests.get(
                page_url,
                headers={
                    "User-Agent": "Mozilla/5.0 (compatible; GeometryDashWebport/1.0)",
                    "Accept": "text/html,application/xhtml+xml"
                },
                timeout=15
            )
        except requests.RequestException as exc:
            send_json(self, 502, {
                "ok": False,
                "error": "newgrounds_request_failed",
                "message": str(exc)
            })
            return

        if response.status_code == 403:
            send_json(self, 502, {
                "ok": False,
                "error": "newgrounds_forbidden",
                "upstream_status": 403,
                "message": "Newgrounds denied this server request. This endpoint does not bypass that restriction."
            })
            return

        if response.status_code != 200:
            send_json(self, 502, {
                "ok": False,
                "error": "newgrounds_http_error",
                "upstream_status": response.status_code
            })
            return

        html = response.text
        soup = BeautifulSoup(html, "html.parser")
        title_tag = soup.find("meta", {"property": "og:title"})
        title = title_tag.get("content", "") if title_tag else ""

        match = re.search(r'"url"\\s*:\\s*"(https?:\\\\?/\\\\?/audio\\.ng[^"]*)"', html)

        if not match:
            send_json(self, 502, {
                "ok": False,
                "error": "audio_url_not_found",
                "message": "The page loaded, but its embedded audio URL format was not recognized.",
                "title": title
            })
            return

        audio_url = match.group(1).replace("\\/", "/").replace("\\u0026", "&")
        parsed = urlparse(audio_url)
        if parsed.scheme != "https" or not (parsed.hostname or "").endswith("ngfiles.com"):
            send_json(self, 502, {
                "ok": False,
                "error": "unexpected_audio_host",
                "message": "The extracted URL was not on Newgrounds' audio CDN."
            })
            return

        send_json(self, 200, {
            "ok": True,
            "id": song_id,
            "title": title,
            "download_url": audio_url
        })

    def log_message(self, format, *args):
        # Keep routine requests out of the function logs.
        return
