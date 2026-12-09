import httpx
import pytest


def test_health_check(client):
    """Health endpoint must return healthy status."""
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"
    assert data["service"] == "CrossedArts API"


def test_lifespan_startup_shutdown():
    """Ensure the FastAPI lifespan context starts and shuts down correctly."""
    from fastapi.testclient import TestClient
    from backend.app.main import app
    
    with TestClient(app) as client:
        response = client.get("/api/health")
        assert response.status_code == 200


@pytest.mark.asyncio
async def test_async_client_lifecycle():
    """AsyncClient must support create and close lifecycle."""
    # `trust_env=False`: this test is about the client lifecycle, not about
    # proxy handling, and a `no_proxy` with bracketed IPv6 literals (as in
    # some sandboxes) makes httpx 0.29.0 raise `InvalidURL` at construction.
    client = httpx.AsyncClient(timeout=60.0, trust_env=False)
    assert not client.is_closed
    await client.aclose()
    assert client.is_closed


def test_sync_client_lifecycle():
    """Sync Client must support create and close lifecycle."""
    # Same as above: proxy env vars are irrelevant to this test.
    client = httpx.Client(timeout=60.0, trust_env=False)
    assert not client.is_closed
    client.close()
    assert client.is_closed


def test_lifespan_http_clients_ignore_proxy_env(monkeypatch):
    """Lifespan HTTP clients must be built with `trust_env=False`.

    B-ENV (audit 2026-12-09): httpx 0.29.0 misparses a `no_proxy` holding
    bracketed IPv6 literals (e.g. `[::1]`) and raises
    `InvalidURL: Invalid port: ':1]'` while building a client with the
    default `trust_env=True`. The lifespan builds both shared clients, so
    on such a machine the backend could not start at all. With
    `trust_env=False` the poisoned environment is ignored and startup
    succeeds.
    """
    from fastapi.testclient import TestClient
    import backend.app.main as main_module

    monkeypatch.setenv("SKIP_MIGRATION_VALIDATION", "1")
    monkeypatch.setenv(
        "no_proxy",
        "localhost,127.0.0.1,::1,[::1],198.19.0.1,[fd8b:4f84:7d32:99::1]",
    )
    monkeypatch.setenv(
        "NO_PROXY",
        "localhost,127.0.0.1,::1,[::1],198.19.0.1,[fd8b:4f84:7d32:99::1]",
    )
    with TestClient(main_module.app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        assert main_module.app.state.http_client._trust_env is False
        assert main_module.app.state.http_client_sync._trust_env is False


def test_startup_migration_mode(monkeypatch, tmp_path):
    """Verify that lifespan respects AUTO_CREATE_TABLES setting without throwing.

    A-1: AUTO_CREATE_TABLES=1 runs `Base.metadata.create_all` on the module's
    engine. To keep this test off the user's real database, the `main`
    module's engine is swapped for a temp one.
    """
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from backend.app.core.database import Base
    import backend.app.main as main_module

    isolated_engine = create_engine(f"sqlite:///{tmp_path / 'lifespan_isolated.db'}")
    monkeypatch.setattr(main_module, "engine", isolated_engine)

    monkeypatch.setenv("AUTO_CREATE_TABLES", "0")
    monkeypatch.setenv("SKIP_MIGRATION_VALIDATION", "1")
    with TestClient(main_module.app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200

    monkeypatch.setenv("AUTO_CREATE_TABLES", "1")
    with TestClient(main_module.app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
    # Las tablas se crearon en el engine aislado, no en la base real.
    from sqlalchemy import inspect
    assert "learning_resource" in inspect(isolated_engine).get_table_names()
    isolated_engine.dispose()
    _ = Base  # Keep the patch-context import referenced.
