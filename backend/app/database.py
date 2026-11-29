from sqlalchemy import create_engine, event
from sqlalchemy.orm import declarative_base, sessionmaker
from .config import DB_PATH

SQLALCHEMY_DATABASE_URL = f"sqlite:///{DB_PATH.as_posix()}"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},
)

@event.listens_for(engine, "connect")
def set_sqlite_pragma(dbapi_connection, connection_record):
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.close()

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

def ensure_migrations():
    """Add new columns to existing SQLite tables if upgrading in-place."""
    alters = [
        ("projects", "prep_status", "TEXT DEFAULT 'Not Started'"),
        ("projects", "colmap_status", "TEXT DEFAULT 'Not Started'"),
        ("projects", "training_config_json", "TEXT DEFAULT '{}'"),
        ("reconstructions", "stages_json", "TEXT DEFAULT '{}'"),
        ("training_runs", "preset", "TEXT DEFAULT 'balanced'"),
        ("training_runs", "resolution", "INTEGER DEFAULT 2"),
        ("training_runs", "elapsed_seconds", "REAL DEFAULT 0.0"),
        ("training_runs", "error_message", "TEXT DEFAULT ''"),
    ]
    with engine.begin() as conn:
        for table, col, col_def in alters:
            rows = conn.exec_driver_sql(f"PRAGMA table_info({table})").fetchall()
            existing = {r[1] for r in rows}
            if existing and col not in existing:
                conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {col} {col_def}")
