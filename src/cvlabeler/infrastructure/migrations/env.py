"""Entorno de Alembic: usa el engine y los modelos de la aplicación, tanto desde la app como desde la CLI."""

from alembic import context
from cvlabeler.infrastructure.database import Base, engine
from sqlalchemy import text

# Clave arbitraria y estable: serializa las migraciones si arrancan varias instancias a la vez.
MIGRATION_LOCK_ID = 7_283_194_410


def run_offline() -> None:
    context.configure(url=engine.url, target_metadata=Base.metadata, literal_binds=True, dialect_opts={"paramstyle": "named"})
    with context.begin_transaction():
        context.run_migrations()


def run_online() -> None:
    with engine.connect() as connection:
        context.configure(connection=connection, target_metadata=Base.metadata)
        with context.begin_transaction():
            connection.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": MIGRATION_LOCK_ID})
            context.run_migrations()


if context.is_offline_mode():
    run_offline()
else:
    run_online()
