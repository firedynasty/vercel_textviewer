#!/usr/bin/env python3
"""Serve a folder viewer, explicit Markdown saves, and local Activity Island chat."""

import argparse
import fcntl
import hashlib
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, quote, unquote, urlsplit
from urllib.request import ProxyHandler, Request, build_opener
from chat import CHAT_LIMIT, SAVE_LIMIT, activity_connection, activity_providers, save_markdown, validate_chat
from practice import MARKER as PRACTICE_MARKER, example_practice, generate_practice

REPO = Path(__file__).resolve().parent.parent
NOTE_LIMIT = 256 * 1024
TYPES = {
    **dict.fromkeys(('.txt', '.md', '.markdown', '.docx'), 'note'),
    '.pdf': 'pdf',
    **dict.fromkeys(('.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.bmp', '.svg'), 'image'),
    **dict.fromkeys(('.mp4', '.webm', '.mov', '.m4v', '.ogv'), 'video'),
    **dict.fromkeys(('.mp3', '.m4a', '.wav', '.aac', '.flac', '.ogg', '.opus'), 'audio'),
}
# Python's MIME table misses several audio formats; browsers need the right type to stream them.
for _extension, _mime in {'.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.aac': 'audio/aac',
                          '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg'}.items():
    mimetypes.add_type(_mime, _extension)
IGNORED = {'node_modules', '__pycache__'}
EDITOR_APP = 'CotEditor'
EDITABLE = ('.txt', '.md', '.markdown')
CHAT_PAGES = (
    'tutor', 'teacher', 'topic_teacher', 'literature_teacher',
    'economic_teacher', 'spiritual_teacher', 'quiz-chat',
)


def visible(relative):
    return all(not part.startswith('.') and part not in IGNORED for part in relative.parts)


def content_path(folder, relative):
    """Reject traversal, hidden files, unsupported files, and symlinks."""
    path = Path(relative)
    if path.is_absolute() or '..' in path.parts or not visible(path) or path.suffix.lower() not in TYPES:
        raise PermissionError('File is outside the feed.')
    candidate = folder / path
    current = folder
    for part in path.parts:
        current = current / part
        if current.is_symlink():
            raise PermissionError('Symlinks are excluded from the feed.')
    resolved = candidate.resolve(strict=True)
    if not resolved.is_relative_to(folder) or resolved.suffix.lower() not in TYPES:
        raise PermissionError('File is outside the feed.')
    if not resolved.is_file():
        raise FileNotFoundError(relative)
    return resolved


def rename_content(folder, relative, name):
    """Rename a file inside the feed, keeping its folder, type, and any existing file."""
    if not isinstance(relative, str) or not relative:
        raise ValueError('Choose a file to rename.')
    source = content_path(folder, relative)
    if not isinstance(name, str):
        raise ValueError('Choose a new filename.')
    target = name.strip()
    if not target:
        raise ValueError('Choose a new filename.')
    if '/' in target or '\\' in target:
        raise ValueError('Choose a filename without folders.')
    if target.startswith('.'):
        raise ValueError('Choose a filename that does not start with a dot.')
    if any(ord(character) < 32 or ord(character) == 127 for character in target):
        raise ValueError('Choose a filename without control characters.')
    if not Path(target).suffix:
        target += source.suffix
    if len(target.encode('utf-8')) > 220:
        raise ValueError('Choose a shorter filename.')
    if Path(target).suffix.lower() != source.suffix.lower():
        raise ValueError(f'Keep the {source.suffix} extension so the feed can read this file.')
    if target == source.name:
        return str(source.relative_to(folder))
    directory = os.open(source.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if target.lower() == source.name.lower():
            # A case-only change cannot use link() on a case-insensitive filesystem.
            os.rename(source.name, target, src_dir_fd=directory, dst_dir_fd=directory)
        else:
            # link() then unlink() never replaces an existing file, unlike rename().
            try:
                os.link(source.name, target, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
            except FileExistsError:
                raise ValueError('A file with that name is already in this folder.')
            try:
                os.unlink(source.name, dir_fd=directory)
            except BaseException:
                os.unlink(target, dir_fd=directory)
                raise
    finally:
        os.close(directory)
    return str((source.parent / target).relative_to(folder))


def open_in_desktop_app(folder, relative, editor=False):
    """Hand a file in the feed to the desktop app that owns it, the way Finder does.

    With editor=True a plain-text note opens in EDITOR_APP instead (a new tab when it is already open)."""
    if not isinstance(relative, str) or not relative:
        raise ValueError('Choose a file to open.')
    path = content_path(folder, relative)
    if editor:
        if path.suffix.lower() not in EDITABLE:
            raise ValueError(f'Only .txt and .md notes open in {EDITOR_APP}.')
        if sys.platform != 'darwin':
            raise ValueError(f'{EDITOR_APP} is only available on macOS.')
        command = ['/usr/bin/open', '-a', EDITOR_APP, '--', str(path)]
        result = subprocess.run(command, capture_output=True, text=True, timeout=20)
        if result.returncode != 0:
            raise ValueError((result.stderr.strip().splitlines() or [f'Could not open {EDITOR_APP}.'])[-1][:300])
        return str(path.relative_to(folder))
    if os.name == 'nt':
        os.startfile(str(path))
        return str(path.relative_to(folder))
    if sys.platform == 'darwin':
        command = ['/usr/bin/open', str(path)]
    elif sys.platform.startswith('linux'):
        command = ['xdg-open', str(path)]
    else:
        raise ValueError('This system has no command for opening files in a desktop app.')
    # The path is absolute, resolved, and inside the feed, so no shell or option parsing is involved.
    result = subprocess.run(command, capture_output=True, text=True, timeout=20)
    if result.returncode != 0:
        raise ValueError((result.stderr.strip().splitlines() or ['No desktop app is set up to open this file.'])[-1][:300])
    return str(path.relative_to(folder))


def open_chat_page(page):
    """Open one of the supported Vercel chat pages through the neighbouring checkout's launcher."""
    if page not in CHAT_PAGES:
        raise ValueError('Choose a supported chat page.')
    script = REPO.parent / 'vercel_flashcards' / 'tools' / 'open_vercel.py'
    if not script.is_file():
        raise ValueError(f'Chat page launcher not found: {script}')
    result = subprocess.run([sys.executable, str(script), page],
                            cwd=str(script.parent.parent), capture_output=True, text=True, timeout=20)
    if result.returncode != 0:
        message = (result.stderr or '').strip().splitlines()
        raise ValueError((message or [f'Could not open {page}.'])[-1][:300])
    return page


class Feed:
    def __init__(self, folder, base):
        self.folder, self.base = folder.resolve(), base
        self.notes = {}
        self.lock = threading.Lock()

    def snapshot(self, recursive=False):
        with self.lock:
            items, notes = [], {}
            if not self.folder.is_dir():
                raise FileNotFoundError('The folder is no longer available.')
            for directory, subdirs, files in os.walk(self.folder, followlinks=False):
                parent = Path(directory)
                subdirs[:] = [name for name in subdirs if visible(Path(name)) and not (parent / name).is_symlink()] if recursive else []
                for name in files:
                    kind = TYPES.get(Path(name).suffix.lower())
                    if not kind or not visible(Path(name)):
                        continue
                    relative = (parent / name).relative_to(self.folder).as_posix()
                    try:
                        path = content_path(self.folder, relative)
                        stat = path.stat()
                        version = f'{stat.st_mtime_ns}:{stat.st_size}'
                        # Creation time exists on macOS/BSD filesystems; elsewhere fall back to modified.
                        birthtime = getattr(stat, 'st_birthtime', None)
                        item = {
                            'path': relative, 'name': name, 'type': kind,
                            'modified': stat.st_mtime_ns / 1_000_000,
                            'created': (birthtime or stat.st_mtime) * 1000,
                            'size': stat.st_size,
                            'url': f'{self.base}/files/{quote(relative)}?v={version}',
                        }
                        # DOCX archives are extracted by the browser's existing parser.
                        if kind == 'note' and path.suffix.lower() != '.docx':
                            cached = self.notes.get(relative)
                            if cached and cached[0] == version:
                                text = cached[1]
                            else:
                                with path.open('rb') as source:
                                    text = source.read(NOTE_LIMIT).decode('utf-8-sig', errors='replace')
                            notes[relative] = (version, text)
                            item.update(text=text, truncated=stat.st_size > NOTE_LIMIT)
                            item['chat'] = text.startswith('<!-- textviewer-chat:v1\n')
                            item['worksheet'] = text.startswith(PRACTICE_MARKER)
                        items.append(item)
                    except FileNotFoundError:
                        continue  # Editors can replace a file while scanning.
                    except PermissionError:
                        continue
                    except OSError:
                        continue
            self.notes = notes
            return {'folder': str(self.folder), 'items': sorted(items, key=lambda item: (-item['modified'], item['path']))}


def fingerprint(snapshot):
    """Short digest of the folder and every file's path, size, and mtime; any save, rename, or delete changes it."""
    digest = hashlib.sha256(snapshot['folder'].encode())
    for item in snapshot['items']:
        digest.update(f"\0{item['path']}\0{item['size']}\0{item['modified']}".encode())
    return digest.hexdigest()[:32]


def byte_range(header, size):
    if not header:
        return 0, size - 1, False
    match = re.fullmatch(r'bytes=(\d*)-(\d*)', header)
    if not match or not any(match.groups()) or size == 0:
        raise ValueError('Unsatisfiable range')
    first, last = match.groups()
    if not first:
        length = int(last)
        if length <= 0:
            raise ValueError('Unsatisfiable range')
        start, end = max(0, size - length), size - 1
    else:
        start = int(first)
        end = min(int(last), size - 1) if last else size - 1
    if start >= size or start > end:
        raise ValueError('Unsatisfiable range')
    return start, end, True


class Handler(BaseHTTPRequestHandler):
    server_version = 'FolderFeed/1.0'

    def log_message(self, *_args):
        pass  # Keep tokens and filenames out of access logs.

    def end_headers(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def reply(self, status, data, mime='application/json; charset=utf-8'):
        body = json.dumps(data).encode() if not isinstance(data, bytes) else data
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def check_host(self):
        allowed = {f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}'}
        if self.headers.get('Host') not in allowed:
            raise PermissionError('Open the URL printed by the launcher.')
        origin = self.headers.get('Origin')
        if origin and origin not in {f'http://{host}' for host in allowed}:
            raise PermissionError('Cross-origin requests are not allowed.')
        if self.headers.get('Sec-Fetch-Site') == 'cross-site':
            raise PermissionError('Cross-site requests are not allowed.')

    def route(self):
        self.check_host()
        route = urlsplit(self.path)
        parts = route.path.split('/')
        if len(parts) < 4 or parts[1] != '_feed' or not hmac.compare_digest(parts[2], self.server.token):
            raise PermissionError('Open the URL printed by the launcher.')
        return '/' + '/'.join(parts[3:]), parse_qs(route.query)

    def send_file(self, path, content=False):
        with path.open('rb') as source:
            size = os.fstat(source.fileno()).st_size
            try:
                start, end, partial = byte_range(self.headers.get('Range'), size)
            except ValueError:
                self.send_response(416)
                self.send_header('Content-Range', f'bytes */{size}')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            self.send_response(206 if partial else 200)
            mime = mimetypes.guess_type(path.name)[0] or 'application/octet-stream'
            if content and TYPES.get(path.suffix.lower()) == 'note' and path.suffix.lower() != '.docx':
                mime = 'text/plain; charset=utf-8'
            self.send_header('Content-Type', mime)
            self.send_header('Accept-Ranges', 'bytes')
            self.send_header('Content-Length', str(max(0, end - start + 1)))
            if partial:
                self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
            if content and path.suffix.lower() != '.pdf':
                # SVGs opened directly cannot execute scripts in the viewer origin.
                # PDFs use Chrome's native viewer, which needs its own page policy.
                self.send_header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'")
            self.end_headers()
            if self.command == 'HEAD':
                return
            source.seek(start)
            remaining = end - start + 1
            while remaining > 0:
                chunk = source.read(min(256 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            self.check_host()
            request_path = unquote(urlsplit(self.path).path)
            # React's compiled assets use root-relative URLs; they contain no folder data.
            if request_path.startswith('/static/') or request_path in ('/favicon.ico', '/manifest.json', '/logo192.png', '/logo512.png'):
                path = (self.server.build / request_path.lstrip('/')).resolve()
                if not path.is_relative_to(self.server.build):
                    raise PermissionError('Invalid asset path.')
                return self.send_file(path)
            route, query = self.route()
            if route == '/':
                config = json.dumps({'base': self.server.base}).replace('<', '\\u003c')
                html = (self.server.build / 'index.html').read_text()
                html = html.replace('</head>', f'<script>window.__LOCAL_FEED__={config};</script></head>')
                return self.reply(200, html.encode(), 'text/html; charset=utf-8')
            if route == '/api/ping':
                return self.reply(200, {'folder': str(self.server.feed.folder), 'pid': os.getpid(), 'version': 6})
            if route == '/api/feed':
                snapshot = self.server.feed.snapshot(query.get('recursive') == ['1'])
                snapshot['fingerprint'] = fingerprint(snapshot)
                # The 2-second poll sends back the last fingerprint; skip resending every note when nothing changed.
                if query.get('since') == [snapshot['fingerprint']]:
                    return self.reply(200, {'unchanged': True, 'fingerprint': snapshot['fingerprint']})
                return self.reply(200, snapshot)
            if route == '/api/chat/providers':
                try:
                    return self.reply(200, activity_providers(self.server.chat_url))
                except (OSError, ValueError, http.client.HTTPException):
                    return self.reply(503, {'error': f'Activity Island is unavailable. Start it at {self.server.chat_url}, then click Reconnect.'})
            if route == '/api/practice/example':
                return self.reply(200, example_practice())
            if route in ('/api/chat/load', '/api/practice/load'):
                path = content_path(self.server.feed.folder, query.get('path', [''])[0])
                if path.suffix.lower() != '.md':
                    raise ValueError('Choose a saved Markdown conversation.')
                with path.open('rb') as source:
                    data = source.read(SAVE_LIMIT + 1)
                if len(data) > SAVE_LIMIT:
                    raise ValueError('This conversation is too large to reopen (maximum 2 MiB).')
                if route == '/api/practice/load' and not data.startswith(PRACTICE_MARKER.encode()):
                    raise ValueError('Choose a saved practice worksheet.')
                return self.reply(200, {'text': data.decode('utf-8-sig')})
            if route.startswith('/files/'):
                path = content_path(self.server.feed.folder, unquote(route[len('/files/'):]))
                return self.send_file(path, content=True)
            self.reply(404, {'error': 'Not found'})
        except PermissionError as problem:
            self.reply(403, {'error': str(problem)})
        except (ValueError, UnicodeError) as problem:
            self.reply(400, {'error': str(problem)})
        except (FileNotFoundError, NotADirectoryError):
            self.reply(404, {'error': 'The file or folder is no longer available.'})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except OSError:
            self.reply(503, {'error': 'The file or folder could not be read.'})

    def do_POST(self):
        try:
            route, _query = self.route()
            if route == '/api/notes':
                data = self.read_json(SAVE_LIMIT * 2)
                if not isinstance(data, dict):
                    raise ValueError('Expected a note object.')
                name = save_markdown(self.server.feed.folder, data.get('filename'), data.get('text'))
                return self.reply(201, {'path': name})
            if route == '/api/open':
                data = self.read_json(64 * 1024)
                if not isinstance(data, dict):
                    raise ValueError('Expected a file object.')
                return self.reply(200, {'path': open_in_desktop_app(self.server.feed.folder, data.get('path'), data.get('editor') is True)})
            if route == '/api/rename':
                data = self.read_json(64 * 1024)
                if not isinstance(data, dict):
                    raise ValueError('Expected a rename object.')
                return self.reply(200, {'path': rename_content(self.server.feed.folder, data.get('path'), data.get('name'))})
            if route == '/api/chat-page':
                data = self.read_json(64 * 1024)
                if not isinstance(data, dict):
                    raise ValueError('Expected a chat page object.')
                return self.reply(200, {'page': open_chat_page(data.get('page'))})
            if route == '/api/chat/ask':
                payload = validate_chat(self.read_json(CHAT_LIMIT))
                providers = activity_providers(self.server.chat_url)
                if providers.get('contextChat') != 1:
                    return self.reply(409, {'error': 'Restart Activity Island to load the folder-chat update, then click Reconnect.'})
                return self.proxy_chat(payload)
            if route == '/api/practice/generate':
                data = self.read_json(CHAT_LIMIT)
                try:
                    result = generate_practice(self.server.chat_url, data)
                except (OSError, http.client.HTTPException):
                    return self.reply(503, {'error': 'Could not generate practice. Check Activity Island and the selected AI provider, then retry.'})
                return self.reply(200, result)
            if route != '/api/stop':
                return self.reply(404, {'error': 'Not found'})
            self.reply(200, {'stopped': True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
        except PermissionError as problem:
            self.reply(403, {'error': str(problem)})
        except (ValueError, UnicodeError) as problem:
            self.reply(400, {'error': str(problem)})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (FileNotFoundError, NotADirectoryError):
            self.reply(404, {'error': 'The file or folder is no longer available.'})
        except (OSError, http.client.HTTPException):
            self.reply(503, {'error': 'Could not reach Activity Island or write the note. Check the connection and folder permissions.'})

    def read_json(self, limit):
        if self.headers.get_content_type() != 'application/json':
            raise ValueError('Send application/json.')
        length = int(self.headers.get('Content-Length', '0'))
        if not 0 < length <= limit or self.headers.get('Transfer-Encoding'):
            raise ValueError('The request is empty or too large.')
        self.connection.settimeout(15)
        body = self.rfile.read(length)
        if len(body) != length:
            raise ValueError('The request was interrupted.')
        return json.loads(body)

    def proxy_chat(self, payload):
        connection = activity_connection(self.server.chat_url)
        try:
            connection.request('POST', '/ask', body=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
            response = connection.getresponse()
            if response.status != 200:
                return self.reply(response.status, {'error': response.read(4096).decode('utf-8', errors='replace')})
            self.send_response(200)
            self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
            self.end_headers()
            try:
                while True:
                    chunk = response.read1(8192)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except (OSError, http.client.HTTPException):
                self.wfile.write(b'\n{"error":"Chat connection interrupted. Retry your question."}\n')
        finally:
            connection.close()


def make_server(folder, build, port=0, token=None, chat_url='http://127.0.0.1:8787'):
    activity_connection(chat_url).close()  # Validate before binding a port.
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    server.daemon_threads = True
    server.token = token or secrets.token_urlsafe(32)
    server.base = f'/_feed/{server.token}'
    server.feed = Feed(folder, server.base)
    server.build = build.resolve()
    server.chat_url = chat_url
    return server


def request(state, endpoint='ping', method='GET'):
    url = state['url'].rstrip('/') + '/api/' + endpoint
    opener = build_opener(ProxyHandler({}))
    with opener.open(Request(url, method=method), timeout=2) as response:
        return json.load(response)


def running(path, folder):
    try:
        state = json.loads(path.read_text())
        ping = request(state)
        if ping['folder'] == str(folder):
            return {**state, 'version': ping.get('version', 1)}
    except (OSError, ValueError, KeyError):
        pass
    return None


def serve(args, folder, state_path, on_ready=None):
    server = make_server(folder, args.build_dir, args.port, chat_url=args.chat_url)
    state = {'url': f'http://127.0.0.1:{server.server_port}{server.base}/', 'pid': os.getpid(), 'folder': str(folder)}
    temporary = state_path.with_suffix(f'.{os.getpid()}.tmp')
    temporary.write_text(json.dumps(state))
    temporary.chmod(0o600)
    temporary.replace(state_path)
    if on_ready:
        on_ready()
    if args.foreground:
        print(state['url'], flush=True)
    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        try:
            if json.loads(state_path.read_text()).get('pid') == os.getpid():
                state_path.unlink()
        except (OSError, ValueError):
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', nargs='?', default='.', type=Path)
    parser.add_argument('--stop', action='store_true', help='stop only this folder server')
    parser.add_argument('--status', action='store_true')
    parser.add_argument('--no-open', action='store_true', help='print the URL without opening Chrome')
    parser.add_argument('--foreground', action='store_true', help='stay in the terminal; Ctrl-C stops serving')
    parser.add_argument('--port', type=int, default=0, help='0 chooses a free port (default)')
    parser.add_argument('--chat-url', default=os.environ.get('TEXTVIEWER_CHAT_URL', 'http://127.0.0.1:8787'), help='local Activity Island address')
    parser.add_argument('--build-dir', type=Path, default=REPO / 'dist' / 'local-feed')
    parser.add_argument('--state-dir', type=Path, default=Path(os.environ.get('TEXTVIEWER_FEED_STATE_DIR', Path.home() / '.cache' / 'textviewer-feed')))
    parser.add_argument('--_serve', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error('port must be between 0 and 65535')
    folder = args.folder.expanduser().resolve()
    args.build_dir = args.build_dir.expanduser().resolve()
    args.state_dir = args.state_dir.expanduser().resolve()
    args.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    key = hashlib.sha256(str(folder).encode()).hexdigest()[:24]
    state_path = args.state_dir / f'{key}.json'
    if args._serve:
        serve(args, folder, state_path)
        return
    with (args.state_dir / f'{key}.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = running(state_path, folder)
        if args.stop:
            if state:
                request(state, 'stop', 'POST')
                # Wait for this process's state to clear before releasing the launch lock.
                for _ in range(50):
                    if not state_path.exists():
                        break
                    time.sleep(0.1)
            print('Folder feed stopped.' if state else 'No feed is running for this folder.')
            return
        if args.status:
            print(state['url'] if state else 'No feed is running for this folder.')
            return
        if state and state.get('version', 1) < 6:
            request(state, 'stop', 'POST')
            for _ in range(50):
                if not state_path.exists():
                    break
                time.sleep(0.1)
            if state_path.exists():
                raise SystemExit('The older folder server is still stopping. Run the Quick Action again.')
            state = None
        if not folder.is_dir():
            parser.error(f'not a directory: {folder}')
        if not (args.build_dir / 'index.html').is_file():
            parser.error('Build the viewer first: npm run build:feed')
        if args.foreground and not state:
            serve(args, folder, state_path, lambda: fcntl.flock(lock, fcntl.LOCK_UN))
            return
        if not state:
            command = [sys.executable, str(Path(__file__).resolve()), str(folder), '--_serve', '--port', str(args.port), '--build-dir', str(args.build_dir), '--state-dir', str(args.state_dir), '--chat-url', args.chat_url]
            with (args.state_dir / f'{key}.log').open('ab') as log:
                process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True, close_fds=True)
            for _ in range(100):
                state = running(state_path, folder)
                if state or process.poll() is not None:
                    break
                time.sleep(0.05)
            if not state:
                if process.poll() is None:
                    process.terminate()
                raise SystemExit(f'Could not start the feed. See {args.state_dir / (key + ".log")}')
    print(state['url'])
    if not args.no_open:
        if sys.platform == 'darwin':
            result = subprocess.run(['open', '-a', 'Google Chrome', state['url']], check=False, capture_output=True)
            if result.returncode:
                subprocess.run(['open', state['url']], check=False)
        else:
            import webbrowser
            webbrowser.open(state['url'])


if __name__ == '__main__':
    main()
