import os
import re
import uuid
import httpx
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from backend.app.core.database import engine, Base
from backend.app.core.settings import settings
from backend.app.core.logging import get_logger
from backend.app.core.network_security import (
    RateLimiter,
    is_loopback_host,
    is_token_valid,
    network_auth_required,
    requires_network_token,
    resolve_reload,
    validate_network_exposure,
)
from backend.app.api.router import api_router
# Import models so SQLAlchemy registers them in Base.metadata.
import backend.app.models  # noqa: F401

logger = get_logger("main")

# `is_loopback_host` lives in core.network_security (one list, imported here).


def resolve_binding(host: str, allow_network_access: bool) -> tuple[str, str | None]:
    """Resolve the server listen interface."""
    normalized = (host or "127.0.0.1").strip()
    if is_loopback_host(normalized) or allow_network_access:
        return normalized, None
    return normalized, (
        f"Se pidió enlazar CrossedArts en '{normalized}', accesible desde la red. En local "
        "la API no pide credenciales, pero exponerla exige autorización explícita: define "
        "ALLOW_NETWORK_ACCESS=true y un API_TOKEN de al menos 16 caracteres (todas las "
        "rutas /api/* lo exigirán). Vuelve a HOST=127.0.0.1 si no es lo que quieres."
    )


@asynccontextmanager
async def lifespan(app: FastAPI):
    # In production apply migrations via Alembic (PYTHONPATH=. alembic -c backend/alembic.ini upgrade head).
    # Auto-creation is only enabled explicitly in dev/test via AUTO_CREATE_TABLES=1.
    auto_create = os.getenv("AUTO_CREATE_TABLES", "0").lower() in ("1", "true", "yes")
    if auto_create:
        Base.metadata.create_all(bind=engine)
        logger.info("Base de datos SQLite inicializada (modo AUTO_CREATE_TABLES).")
    elif os.getenv("SKIP_MIGRATION_VALIDATION", "0").lower() not in ("1", "true", "yes"):
        # Migration-state validation: fail early on an unapplied database or a
        # schema that does not match the history. Read-only; it never repairs
        # anything on its own.
        from backend.app.core.migrations import validate_migration_state

        report = validate_migration_state(engine)
        if report.is_valid:
            logger.info(report.message)
        else:
            logger.error("Estado de migraciones inválido (%s): %s", report.status, report.message)
            raise RuntimeError(
                "CrossedArts no puede arrancar: el estado de migraciones de la base de "
                f"datos no es válido ({report.status}). {report.message}"
            )
    else:
        logger.info("Inicio en modo migración Alembic (validación desactivada por entorno).")

    # Initialize shared HTTP client pool (async for LLM calls)
    # `trust_env=False`: the clients must not inherit proxy settings from the
    # environment. httpx 0.29.0 misparses a `no_proxy` holding bracketed IPv6
    # literals (e.g. `[::1]`) and raises `InvalidURL: Invalid port: ':1]'`
    # while building the client, so the backend could not start at all on
    # such a machine. The backend only calls explicitly configured LLM /
    # embedding endpoints, so it has no use for env proxies; a deployment
    # that needs an outbound proxy must pass one explicitly (`proxy=`),
    # not rely on the environment.
    limits = httpx.Limits(max_keepalive_connections=20, max_connections=100)
    app.state.http_client = httpx.AsyncClient(limits=limits, timeout=60.0, trust_env=False)

    sync_limits = httpx.Limits(max_keepalive_connections=10, max_connections=50)
    app.state.http_client_sync = httpx.Client(limits=sync_limits, timeout=60.0, trust_env=False)

    from backend.app.services.llm import LLMService
    from backend.app.services.embedding import EmbeddingService
    LLMService.initialize_from_env(client=app.state.http_client)
    EmbeddingService.initialize_from_env(client=app.state.http_client_sync)
    logger.info("Proveedor de LLM inicializado: %s", LLMService.get_provider_name())
    logger.info("Proveedor de Embedding inicializado: %s", EmbeddingService.get_model_name())

    # Library watcher (V1 foundations): whatever lands in the library
    # root gets catalogued on its own. Defensive on purpose: a watcher
    # failure must never block startup.
    from backend.app.services.library_watcher import library_watcher

    try:
        library_watcher.start()
    except Exception as e:
        logger.error("No se pudo iniciar el vigilante de biblioteca: %s", e)

    yield

    try:
        library_watcher.stop()
    except Exception as e:
        logger.error("Error deteniendo el vigilante de biblioteca: %s", e)
    await app.state.http_client.aclose()
    app.state.http_client_sync.close()


app = FastAPI(
    title="CrossedArts API",
    description="Self-hosted local-first Learning Operating System",
    version="1.0.1",
    lifespan=lifespan
)

# NETWORK MODE GUARD.
#
# The API serves local study data and, in loopback, deliberately needs no
# credentials. Every other case is unsafe, so a `/api/*` request needs the
# configured Bearer token and stays inside a basic per-client rate limit. The
# static shell and the documentation stay public (they hold no user data, and a
# browser cannot send an `Authorization` header on a navigation).
#
# The decision reads the CONNECTING client address, not the configured host: a
# server started outside `__main__` (e.g. `uvicorn backend.app.main:app --host
# 0.0.0.0`) keeps the loopback default in settings, so trusting settings alone
# left the API open. The configured network mode is still sufficient on its own,
# which keeps a local reverse proxy protected even when it connects from
# 127.0.0.1.
#
# Since V3 the master token is not the only credential: a named device token
# (`services/device_tokens`, issued/revoked from loopback only under
# `/api/v1/devices`) also opens the API from the LAN. Only its SHA-256 is
# stored, and a presented device token that fails answers 401 in the unified
# error format instead of the master path's 403.
_rate_limiter = RateLimiter(max_requests=settings.network_rate_limit_per_minute, window_seconds=60.0)


_DEVICE_TOKEN_MESSAGES = {
    "DEVICE_TOKEN_INVALID": "El token de dispositivo no es válido para esta API.",
    "DEVICE_TOKEN_REVOKED": "El token de este dispositivo fue revocado en el anfitrión.",
}


def _device_token_gate(authorization: str) -> tuple[str, JSONResponse | None]:
    """Judge a Bearer value as a device token (V3), for the network guard.

    Returns `("valid", None)` when the presented device token checks
    out (its last use is stamped), `("rejected", response)` with a 401
    in the API's unified error format when a device token was
    presented and failed, and `("not-a-device-token", None)` when the
    value is not a device credential at all — the caller then falls
    back to the master token's established answer, untouched.
    """
    from backend.app.core.network_security import extract_bearer_token
    from backend.app.services import device_tokens as device_tokens_service

    presented = extract_bearer_token(authorization)
    if not device_tokens_service.is_device_token(presented):
        return "not-a-device-token", None

    code = "DEVICE_TOKEN_INVALID"
    try:
        # Function-local import, resolved at call time like every
        # background session in this codebase: tests patch SessionLocal.
        from backend.app.core.database import SessionLocal

        session = SessionLocal()
        try:
            row, failure = device_tokens_service.check_device_token(session, presented or "")
        finally:
            session.close()
        if row is not None:
            return "valid", None
        code = failure or code
    except Exception as e:
        # Fail closed: a device credential that cannot be checked does not pass.
        logger.error("No se pudo verificar el token de dispositivo: %s", e)

    return "rejected", JSONResponse(
        status_code=401,
        content={
            "detail": {
                "error": {
                    "code": code,
                    # A future service code without its own message
                    # still answers the generic invalid-token 401,
                    # never a KeyError (500) inside the guard.
                    "message": _DEVICE_TOKEN_MESSAGES.get(
                        code, _DEVICE_TOKEN_MESSAGES["DEVICE_TOKEN_INVALID"]
                    ),
                }
            }
        },
        headers={"WWW-Authenticate": "Bearer"},
    )


# PLAYBACK TICKETS (V5a).
#
# A `<video>` element cannot send the Bearer, so the stream URL carries
# a ticket instead: HMAC-signed, bound to ONE asset and ONE ladder
# rung, valid five minutes (`services/playback_tickets`, minted by the
# guarded `POST /api/v1/media/{id}/ticket`). The guard judges it here
# because the guard is where credentials are judged: a valid ticket
# lets ONLY that exact stream through; an invalid or expired one
# answers 401 in the unified error format. A ticket buys nothing on
# any other route — the pattern below matches the stream path alone.
_STREAM_PATH_PATTERN = re.compile(r"^/api/v1/media/([0-9a-fA-F-]{36})/stream$")

_PLAYBACK_TICKET_MESSAGES = {
    "PLAYBACK_TICKET_INVALID": "El vale de reproducción no es válido para este activo.",
    "PLAYBACK_TICKET_EXPIRED": "El vale de reproducción ha caducado: pide uno nuevo al anfitrión.",
}


def _playback_ticket_gate(request: Request) -> tuple[str, JSONResponse | None]:
    """Judge a `?ticket=` on a media stream request (V5a).

    Returns `("not-a-ticket", None)` when the request carries no
    ticket for the stream route — the caller falls through to the
    Bearer path — `("valid", None)` when the ticket opens exactly
    this stream, and `("rejected", response)` with a 401 in the
    unified error format when a ticket was presented and failed.
    """
    if request.method != "GET":
        return "not-a-ticket", None
    ticket = request.query_params.get("ticket")
    if ticket is None:
        return "not-a-ticket", None
    match = _STREAM_PATH_PATTERN.match(request.url.path)
    if match is None:
        return "not-a-ticket", None
    from backend.app.services import playback_tickets

    try:
        asset_id = uuid.UUID(match.group(1))
    except ValueError:
        return "rejected", _playback_ticket_rejection("PLAYBACK_TICKET_INVALID")
    code = playback_tickets.verify_ticket(
        ticket, asset_id, request.query_params.get("via", "serve")
    )
    if code is None:
        return "valid", None
    return "rejected", _playback_ticket_rejection(code)


def _playback_ticket_rejection(code: str) -> JSONResponse:
    return JSONResponse(
        status_code=401,
        content={
            "detail": {
                "error": {
                    "code": code,
                    "message": _PLAYBACK_TICKET_MESSAGES.get(
                        code, _PLAYBACK_TICKET_MESSAGES["PLAYBACK_TICKET_INVALID"]
                    ),
                }
            }
        },
        headers={"WWW-Authenticate": "Bearer"},
    )


@app.middleware("http")
async def network_mode_guard(request: Request, call_next):
    # Evaluated per request (not at import time) so the guard always reflects the
    # live configuration instead of whatever was set when the module loaded.
    if request.method == "OPTIONS" or not requires_network_token(request.url.path):
        return await call_next(request)

    client_key = request.client.host if request.client else "desconocido"
    if not network_auth_required(client_key, settings.host, settings.allow_network_access):
        return await call_next(request)

    if not _rate_limiter.check(client_key):
        retry_after = _rate_limiter.retry_after_seconds(client_key)
        return JSONResponse(
            status_code=429,
            content={"detail": "Demasiadas peticiones: espera antes de reintentar."},
            headers={"Retry-After": str(retry_after)},
        )

    # A playback ticket (V5a) is a credential of its own, scoped to one
    # stream: judge it before the Bearer, which a <video> element
    # cannot send. No ticket (or a ticket off the stream route) falls
    # through to the Bearer path untouched.
    ticket_verdict, ticket_rejection = _playback_ticket_gate(request)
    if ticket_verdict == "valid":
        return await call_next(request)
    if ticket_verdict == "rejected":
        return ticket_rejection

    authorization = request.headers.get("authorization")
    if not authorization:
        return JSONResponse(
            status_code=401,
            content={"detail": "Falta el token Bearer para usar la API fuera de loopback."},
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not is_token_valid(authorization, settings.api_token):
        # The master API_TOKEN is not the only credential any more: a
        # device token (V3) also opens the API from the LAN, under its
        # own name and revocable. Its failures answer 401 in the
        # unified error format; any other wrong Bearer keeps the
        # master token's established 403.
        verdict, rejection = _device_token_gate(authorization)
        if verdict == "valid":
            return await call_next(request)
        if verdict == "rejected":
            return rejection
        return JSONResponse(
            status_code=403,
            content={"detail": "Token Bearer no válido para la API fuera de loopback."},
            headers={"WWW-Authenticate": "Bearer"},
        )

    return await call_next(request)


# CORS setup.
#
# It used to be allow_origins=["*"] with allow_credentials=True, an overly broad
# combination browsers reject for credentialed requests. CrossedArts is
# local-first: only the real local origins running the frontend are allowed
# (Vite on 5173 and the backend itself on its configured port). The list is
# configurable via CORS_ORIGINS (comma-separated) for concrete deployments.
#
# Registered AFTER the guard on purpose: Starlette applies middleware in reverse
# registration order, so the last one added is the OUTERMOST. CORS therefore sees
# the guard's short-circuit responses and decorates the 401/403/429 too; added
# first, the browser got a CORS error instead of the real status and the UI
# could not tell "falta el token" from a network failure.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "X-Requested-With"],
)


app.include_router(api_router)

@app.get("/api/health")
def health_check():
    return {"status": "healthy", "service": "CrossedArts API"}

settings.ensure_dirs()
static_dir = settings.static_dir
if static_dir.exists():
    from fastapi.staticfiles import StaticFiles
    app.mount("/static", StaticFiles(directory=str(static_dir)), name="static")

# Montar frontend compilado (dist) si existe
frontend_dist = settings.static_dir.parent / "frontend" / "dist"
if frontend_dist.exists() and (frontend_dist / "index.html").exists():
    from fastapi.staticfiles import StaticFiles
    app.mount("/", StaticFiles(directory=str(frontend_dist), html=True), name="frontend")
else:
    @app.get("/")
    def root():
        return {
            "name": "CrossedArts API",
            "version": "1.0.1",
            "description": "Learning Operating System API (Backend)",
            "docs": "/docs",
            "health": "/api/health"
        }

if __name__ == "__main__":
    import uvicorn

    host, refusal = resolve_binding(settings.host, settings.allow_network_access)
    if refusal:
        logger.error(refusal)
        raise SystemExit(1)

    # Network exposure without a token used to start an unauthenticated API.
    exposure_refusal = validate_network_exposure(host, settings.allow_network_access, settings.api_token)
    if exposure_refusal:
        logger.error(exposure_refusal)
        raise SystemExit(1)

    if not is_loopback_host(host):
        logger.warning(
            "MODO RED ACTIVADO: la API escucha en %s:%s y exige Authorization: Bearer <API_TOKEN> "
            "en cada petición, con un límite de %s peticiones por minuto y cliente. Si usas "
            "Ollama define OLLAMA_ORIGINS con tu origen exacto (p. ej. http://localhost:5173) "
            "en lugar de \"*\".",
            host,
            settings.port,
            settings.network_rate_limit_per_minute,
        )

    # `reload` is a development convenience: it rewrites code while serving and is
    # forced off whenever the API is reachable from the network.
    reload_enabled = resolve_reload(settings.uvicorn_reload, host, settings.allow_network_access)
    uvicorn.run("backend.app.main:app", host=host, port=settings.port, reload=reload_enabled)
