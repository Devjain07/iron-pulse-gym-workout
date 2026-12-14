import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from server import GymSyncHandler, app  # noqa: E402


class handler(GymSyncHandler):
    """Vercel BaseHTTPRequestHandler fallback (WSGI `app` above handles Vercel CLI 68+)."""
    pass
