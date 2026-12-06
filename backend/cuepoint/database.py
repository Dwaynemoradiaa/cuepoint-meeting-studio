"""Short transactions on SQLite for local work and PostgreSQL for shared deployments."""
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

DATA = Path(os.getenv("CUEPOINT_DATA_DIR", "data")).resolve()
URL = os.getenv("DATABASE_URL", "")
POSTGRES = URL.startswith(("postgres://", "postgresql://"))
_pool = None


class Connection:
    def __init__(self, raw):
        self.raw = raw

    def execute(self, statement, params=()):
        return self.raw.execute(statement.replace("?", "%s") if POSTGRES else statement, params)

    def one(self, statement, params=()):
        row = self.execute(statement, params).fetchone()
        return dict(row) if row is not None else None

    def many(self, statement, params=()):
        return [dict(row) for row in self.execute(statement, params).fetchall()]


@contextmanager
def session(write=False):
    if POSTGRES:
        with _pool.connection() as raw:
            yield Connection(raw)
        return
    DATA.mkdir(exist_ok=True, parents=True)
    raw = sqlite3.connect(DATA / "cuepoint.sqlite", timeout=15)
    raw.row_factory = sqlite3.Row
    try:
        raw.execute("PRAGMA foreign_keys=ON")
        if write:
            raw.execute("BEGIN IMMEDIATE")
        yield Connection(raw)
        raw.commit()
    except Exception:
        raw.rollback()
        raise
    finally:
        raw.close()


def initialize():
    global _pool
    if POSTGRES:
        from psycopg.rows import dict_row
        from psycopg_pool import ConnectionPool
        _pool = ConnectionPool(URL, min_size=1, max_size=int(os.getenv("DB_POOL_SIZE", "8")),
                               kwargs={"row_factory": dict_row, "client_encoding": "UTF8"}, open=True)
    schema = (Path(__file__).resolve().parents[1] / "schema.sql").read_text()
    if POSTGRES:
        schema = schema.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "BIGSERIAL PRIMARY KEY")
    with session() as db:
        if not POSTGRES:
            db.execute("PRAGMA journal_mode=WAL")
        if POSTGRES:
            # Serialize startup migrations when web and worker replicas start together.
            db.execute("SELECT pg_advisory_xact_lock(738764329)")
        for statement in schema.split(";"):
            if statement.strip():
                db.execute(statement)
        if POSTGRES:
            db.execute("CREATE EXTENSION IF NOT EXISTS vector")
            db.execute("""CREATE TABLE IF NOT EXISTS embeddings (
              room TEXT NOT NULL, ref TEXT NOT NULL, chunk INTEGER NOT NULL, content TEXT NOT NULL,
              model TEXT NOT NULL, embedding vector(1536) NOT NULL, PRIMARY KEY(room,ref,chunk,model))""")
            db.execute("CREATE INDEX IF NOT EXISTS embeddings_cosine ON embeddings USING hnsw (embedding vector_cosine_ops)")


def close():
    if _pool:
        _pool.close()
