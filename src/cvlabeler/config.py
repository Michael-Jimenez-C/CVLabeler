import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[2]
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{BASE_DIR / 'cvlabeler.db'}")
SESSION_SECRET = os.getenv("SESSION_SECRET", "cvlabeler-local-development-secret")
SECURE_COOKIES = os.getenv("SECURE_COOKIES", "false").lower() == "true"
AUTO_SEED = os.getenv("AUTO_SEED", "true").lower() == "true"
S3_ENDPOINT_URL = os.getenv("S3_ENDPOINT_URL", "http://localhost:9000")
S3_ACCESS_KEY = os.getenv("S3_ACCESS_KEY", "cvlabeler")
S3_SECRET_KEY = os.getenv("S3_SECRET_KEY", "cvlabeler-secret")
S3_BUCKET = os.getenv("S3_BUCKET", "cvlabeler")
FRONTEND_DIST = Path(os.getenv("FRONTEND_DIST", BASE_DIR / "frontend" / "dist"))
