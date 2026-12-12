"""Connection to the DWH Postgres (URI comes from the DWH_SQLALCHEMY_URI env var)."""
import os

import sqlalchemy as sa

_engine: sa.engine.Engine | None = None


def get_engine() -> sa.engine.Engine:
    global _engine
    if _engine is None:
        _engine = sa.create_engine(os.environ["DWH_SQLALCHEMY_URI"], pool_pre_ping=True)
    return _engine
