import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from server import GymSyncHandler  # noqa: E402

# Vercel Python Serverless Function entrypoint (http.server.BaseHTTPRequestHandler subclass)
handler = GymSyncHandler
