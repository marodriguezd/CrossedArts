"""V5a — Escalera de emisión: servir tal cual → remux → transcodificar.

Contrato verificado aquí:
- La sonda (ffprobe) extrae contenedor y códecs, cachea por estado
  del fichero y, cuando ffprobe no está o el archivo no se deja leer,
  devuelve «no disponible» con motivo — nunca lanza.
- La matriz de recomendación es determinista: nativo de navegador se
  sirve; códecs nativos en contenedor ajeno se remuxan (al MP4 o al
  WebM que los admite); el resto se transcodifica. Sin sonda, solo
  servir — el comportamiento histórico.
- Los peldaños por tubo comparten un tope de 2 activos y
  transcodificar tiene el suyo de 1 (decisión 8: el coste que se
  raciona es la CPU del anfitrión; servir es sendfile y no consume
  hueco). Al tope, el stream responde 429 STREAM_BUSY ANTES de
  arrancar ffmpeg, y cada hueco se libera al terminar el tubo.
- El vale de reproducción es un HMAC ligado a UN activo y UN peldaño
  por 5 minutos: abre ese stream y nada más de la API. Caducado,
  manipulado, de otro activo o de otro peldaño → 401 con el formato
  unificado. Su secreto vive bajo el data dir con permisos 0600.
- Servir sin `via` es exactamente el comportamiento de siempre
  (FileResponse con Range), intacto.
"""
import io
import json
import shutil
import stat
import subprocess
import time
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

import backend.app.main as main_module
from backend.app.core import network_security as ns
from backend.app.core.database import get_db
from backend.app.core.settings import CrossedArtsSettings, settings
from backend.app.main import app
from backend.app.models.resource import MediaAsset
from backend.app.services import media_probe, playback_tickets, stream_ladder
from backend.app.services.media_probe import MediaProbe

LAN_ADDRESS = ("192.168.99.20", 40000)
LOOPBACK_ADDRESS = ("127.0.0.1", 40001)

FFMPEG = shutil.which("ffmpeg")
FFPROBE = shutil.which("ffprobe")
requires_ffmpeg = pytest.mark.skipif(
    FFMPEG is None or FFPROBE is None,
    reason="ffmpeg/ffprobe no están en este entorno",
)


@pytest.fixture(name="api")
def api_fixture(db: Session, monkeypatch):
    """Loopback and LAN test clients over the same isolated test DB."""
    monkeypatch.setattr(settings, "host", "127.0.0.1")
    monkeypatch.setattr(settings, "allow_network_access", False)
    monkeypatch.setattr(settings, "api_token", "")
    monkeypatch.setattr(
        main_module, "_rate_limiter", ns.RateLimiter(max_requests=1000, window_seconds=60)
    )

    def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    loopback = TestClient(app, client=LOOPBACK_ADDRESS)
    lan = TestClient(app, client=LAN_ADDRESS)
    yield loopback, lan
    app.dependency_overrides.clear()


@pytest.fixture(name="media_dir")
def media_dir_fixture(tmp_path: Path, monkeypatch) -> Path:
    """A throwaway data dir (safe-path root) holding the media files.

    Patching `data_dir` also decides where the playback-ticket secret
    lands, so the secret contract is measured on the throwaway dir,
    never on the real one.
    """
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    monkeypatch.setattr(
        CrossedArtsSettings, "data_dir", property(lambda self: data_dir)
    )
    monkeypatch.setattr(playback_tickets, "_cached_secret", None)
    media = data_dir / "media"
    media.mkdir()
    return media


def _make_asset(
    db: Session,
    sample_course,
    media_dir: Path,
    *,
    name: str = "clip.mp4",
    content: bytes = b"dummy media content",
    media_type: str = "video",
    mime_type: str = "video/mp4",
) -> MediaAsset:
    file = media_dir / f"{uuid.uuid4().hex[:8]}_{name}"
    file.write_bytes(content)
    asset = MediaAsset(
        id=uuid.uuid4(),
        resource_id=sample_course.id,
        media_type=media_type,
        file_path=str(file),
        file_name=name,
        file_size=len(content),
        mime_type=mime_type,
    )
    db.add(asset)
    db.commit()
    return asset


# ---------------------------------------------------------------------------
# Sonda: parseo, caché y ausencia honesta
# ---------------------------------------------------------------------------

def _ffprobe_payload(format_name: str, streams: list[dict]) -> dict:
    # ffprobe's real key is `format_name` (a canned payload with the
    # plausible-but-wrong `name` once let the parse bug through).
    return {"format": {"format_name": format_name, "duration": "12.5"}, "streams": streams}


def test_probe_parses_an_mp4_with_h264_and_aac():
    probe = media_probe.parse_ffprobe_json(
        _ffprobe_payload(
            "mov,mp4,m4a,3gp,3g2,mj2",
            [
                {"codec_type": "video", "codec_name": "h264", "duration": "12.5"},
                {"codec_type": "audio", "codec_name": "aac"},
            ],
        )
    )
    assert probe.container == "mp4"
    assert probe.video_codec == "h264"
    assert probe.audio_codec == "aac"
    assert probe.duration_seconds == 12.5


def test_probe_parses_a_matroska_with_vp9_and_opus():
    probe = media_probe.parse_ffprobe_json(
        _ffprobe_payload(
            "matroska,webm",
            [
                {"codec_type": "video", "codec_name": "vp9"},
                {"codec_type": "audio", "codec_name": "opus"},
            ],
        )
    )
    assert probe.container == "matroska"
    assert probe.video_codec == "vp9"
    assert probe.audio_codec == "opus"


def test_probe_ignores_attached_pictures_in_audio_files():
    probe = media_probe.parse_ffprobe_json(
        _ffprobe_payload(
            "mp3",
            [
                {"codec_type": "audio", "codec_name": "mp3"},
                {
                    "codec_type": "video",
                    "codec_name": "mjpeg",
                    "disposition": {"attached_pic": 1},
                },
            ],
        )
    )
    assert probe.video_codec is None
    assert probe.audio_codec == "mp3"


def test_probe_media_runs_ffprobe_once_and_caches(tmp_path: Path, monkeypatch):
    target = tmp_path / "clip.mkv"
    target.write_bytes(b"not really a matroska")
    payload = _ffprobe_payload(
        "matroska,webm", [{"codec_type": "video", "codec_name": "h264"}]
    )
    calls = []

    def fake_run(*args, **kwargs):
        calls.append(args)
        return subprocess.CompletedProcess(
            args=args[0], returncode=0, stdout=json.dumps(payload).encode()
        )

    monkeypatch.setattr(media_probe.subprocess, "run", fake_run)
    monkeypatch.setattr(media_probe, "ffprobe_binary", lambda: "/fake/ffprobe")

    probe, reason = media_probe.probe_media(target)
    assert reason is None
    assert probe is not None and probe.video_codec == "h264"
    probe2, _ = media_probe.probe_media(target)
    assert probe2 == probe
    assert len(calls) == 1  # la segunda lectura sale de la caché


def test_probe_media_without_ffprobe_is_unavailable_with_a_reason(
    tmp_path: Path, monkeypatch
):
    target = tmp_path / "clip.mkv"
    target.write_bytes(b"data")
    monkeypatch.setattr(media_probe, "ffprobe_binary", lambda: None)
    probe, reason = media_probe.probe_media(target)
    assert probe is None
    assert reason is not None and "ffprobe" in reason


def test_probe_media_with_an_unreadable_file_is_unavailable(
    tmp_path: Path, monkeypatch
):
    target = tmp_path / "clip.mkv"
    target.write_bytes(b"data")

    def failing_run(*args, **kwargs):
        return subprocess.CompletedProcess(args=args[0], returncode=1, stdout=b"")

    monkeypatch.setattr(media_probe.subprocess, "run", failing_run)
    monkeypatch.setattr(media_probe, "ffprobe_binary", lambda: "/fake/ffprobe")
    probe, reason = media_probe.probe_media(target)
    assert probe is None
    assert reason is not None


# ---------------------------------------------------------------------------
# Matriz de recomendación
# ---------------------------------------------------------------------------

def _probe(container: str, video: str | None, audio: str | None) -> MediaProbe:
    return MediaProbe(
        container=container, video_codec=video, audio_codec=audio, duration_seconds=60.0
    )


def _by_via(rungs) -> dict:
    return {rung.via: rung for rung in rungs}


@pytest.mark.parametrize(
    "probe",
    [
        _probe("mp4", "h264", "aac"),
        _probe("mp4", "av1", "aac"),
        _probe("m4v", "h264", None),
        _probe("webm", "vp9", "opus"),
        _probe("webm", "av1", None),
        _probe("mp3", None, "mp3"),
        _probe("ogg", None, "vorbis"),
    ],
)
def test_matrix_serves_browser_native_pairs(probe):
    rungs = _by_via(media_probe.plan_rungs(probe, ffmpeg_ok=True))
    assert rungs["serve"].available and rungs["serve"].recommended
    assert not rungs["remux"].recommended and not rungs["transcode"].recommended


@pytest.mark.parametrize(
    "probe,target",
    [
        (_probe("matroska", "h264", "aac"), "mp4"),
        (_probe("mov", "h264", "aac"), "mp4"),
        (_probe("avi", "h264", "mp3"), "mp4"),
        (_probe("matroska", "vp9", "opus"), "webm"),
        (_probe("matroska", None, "opus"), "webm"),
    ],
)
def test_matrix_remuxes_native_codecs_in_foreign_containers(probe, target):
    rungs = _by_via(media_probe.plan_rungs(probe, ffmpeg_ok=True))
    assert rungs["remux"].available and rungs["remux"].recommended
    assert rungs["remux"].target_container == target
    assert not rungs["serve"].recommended


@pytest.mark.parametrize(
    "probe",
    [
        _probe("avi", "mpeg4", "mp3"),       # códec de vídeo ajeno
        _probe("mp4", "hevc", "aac"),        # HEVC no es nativo de navegador
        _probe("matroska", "h264", "dts"),   # el audio no se puede copiar
        _probe("flac", None, "flac"),        # audio sin soporte nativo
        _probe("matroska", "mpeg2video", "ac3"),
    ],
)
def test_matrix_transcodes_everything_else(probe):
    rungs = _by_via(media_probe.plan_rungs(probe, ffmpeg_ok=True))
    assert not rungs["remux"].available
    assert rungs["transcode"].available and rungs["transcode"].recommended
    assert rungs["transcode"].target_container == "mp4"


def test_matrix_without_ffmpeg_falls_back_to_serve():
    rungs = _by_via(
        media_probe.plan_rungs(_probe("matroska", "h264", "aac"), ffmpeg_ok=False)
    )
    assert rungs["serve"].recommended
    assert not rungs["remux"].available and not rungs["transcode"].available


def test_matrix_without_a_probe_is_serve_only():
    rungs = _by_via(media_probe.plan_rungs(None, ffmpeg_ok=True))
    assert rungs["serve"].available and rungs["serve"].recommended
    assert not rungs["remux"].available and not rungs["transcode"].available


# ---------------------------------------------------------------------------
# Plan de reproducción por API
# ---------------------------------------------------------------------------

def test_playback_plan_for_an_unreadable_file_is_serve_only(api, db, sample_course, media_dir):
    loopback, _ = api
    asset = _make_asset(db, sample_course, media_dir, content=b"not a real video")
    response = loopback.get(f"/api/v1/media/{asset.id}/playback")
    assert response.status_code == 200
    plan = response.json()
    assert plan["asset"]["id"] == str(asset.id)
    assert plan["probe"] is None
    assert plan["probe_unavailable_reason"]
    rungs = {rung["via"]: rung for rung in plan["rungs"]}
    assert rungs["serve"] == {"via": "serve", "available": True, "recommended": True}
    assert rungs["remux"]["available"] is False
    assert rungs["transcode"]["available"] is False
    assert plan["active_streams"] == {"piped": 0, "transcodes": 0}


def test_playback_plan_for_a_missing_asset_is_404(api):
    loopback, _ = api
    response = loopback.get(f"/api/v1/media/{uuid.uuid4()}/playback")
    assert response.status_code == 404
    assert response.json()["detail"]["error"]["code"] == "MEDIA_NOT_FOUND"


# ---------------------------------------------------------------------------
# Concurrencia: topes, 429 y liberación (tubos falsos)
# ---------------------------------------------------------------------------

class _FakeProc:
    """An ffmpeg stand-in: a BytesIO for stdout and a recorded death."""

    def __init__(self, payload: bytes = b"pipe-bytes"):
        self.stdout = io.BytesIO(payload)
        self.terminated = False

    def poll(self):
        return None if not self.terminated else 0

    def terminate(self):
        self.terminated = True

    def kill(self):
        self.terminated = True

    def wait(self, timeout=None):
        return 0


@pytest.fixture(name="fake_pipes")
def fake_pipes_fixture(monkeypatch):
    """A probed MKV and a fake ffmpeg, so pipes run without real binaries."""
    probe = _probe("matroska", "h264", "aac")
    monkeypatch.setattr(media_probe, "probe_media", lambda path: (probe, None))
    monkeypatch.setattr(media_probe, "ffmpeg_binary", lambda: "/fake/ffmpeg")
    monkeypatch.setattr(media_probe, "ffmpeg_available", lambda: True)
    procs: list[_FakeProc] = []

    def fake_start(binary, source, via, rung, probed):
        proc = _FakeProc()
        procs.append(proc)
        return proc

    monkeypatch.setattr(stream_ladder, "start_pipe", fake_start)
    yield procs
    # Ningún hueco puede sobrevivir a la batería.
    assert stream_ladder.stream_slots.snapshot() == {"piped": 0, "transcodes": 0}


def test_piped_stream_flows_and_releases_its_slot(api, db, sample_course, media_dir, fake_pipes):
    loopback, _ = api
    asset = _make_asset(db, sample_course, media_dir, name="clip.mkv", mime_type="video/x-matroska")
    response = loopback.get(f"/api/v1/media/{asset.id}/stream?via=remux")
    assert response.status_code == 200
    assert response.content == b"pipe-bytes"
    assert response.headers["content-type"].startswith("video/mp4")
    assert stream_ladder.stream_slots.snapshot() == {"piped": 0, "transcodes": 0}


def test_a_third_pipe_is_refused_429_but_serve_still_flows(
    api, db, sample_course, media_dir, fake_pipes
):
    loopback, _ = api
    asset = _make_asset(db, sample_course, media_dir, name="clip.mkv", mime_type="video/x-matroska")
    slots = stream_ladder.stream_slots
    assert slots.acquire("remux") and slots.acquire("transcode")
    try:
        busy = loopback.get(f"/api/v1/media/{asset.id}/stream?via=remux")
        assert busy.status_code == 429
        assert busy.json()["detail"]["error"]["code"] == "STREAM_BUSY"

        served = loopback.get(f"/api/v1/media/{asset.id}/stream")
        assert served.status_code == 200
        assert served.content == b"dummy media content"
    finally:
        slots.release("remux")
        slots.release("transcode")


def test_a_second_transcode_is_refused_but_a_remux_still_fits(
    api, db, sample_course, media_dir, fake_pipes
):
    loopback, _ = api
    asset = _make_asset(db, sample_course, media_dir, name="clip.mkv", mime_type="video/x-matroska")
    slots = stream_ladder.stream_slots
    assert slots.acquire("transcode")
    try:
        busy = loopback.get(f"/api/v1/media/{asset.id}/stream?via=transcode")
        assert busy.status_code == 429
        assert busy.json()["detail"]["error"]["code"] == "STREAM_BUSY"

        remux = loopback.get(f"/api/v1/media/{asset.id}/stream?via=remux")
        assert remux.status_code == 200
    finally:
        slots.release("transcode")


def test_a_failed_ffmpeg_start_releases_the_slot(
    api, db, sample_course, media_dir, fake_pipes, monkeypatch
):
    loopback, _ = api
    asset = _make_asset(db, sample_course, media_dir, name="clip.mkv", mime_type="video/x-matroska")

    def broken_start(*args, **kwargs):
        raise OSError("no such binary")

    monkeypatch.setattr(stream_ladder, "start_pipe", broken_start)
    response = loopback.get(f"/api/v1/media/{asset.id}/stream?via=remux")
    assert response.status_code == 500
    assert response.json()["detail"]["error"]["code"] == "STREAM_START_FAILED"
    assert stream_ladder.stream_slots.snapshot() == {"piped": 0, "transcodes": 0}


def test_pipe_stream_reaps_the_process_and_frees_the_slot():
    slots = stream_ladder.StreamSlots()
    assert slots.acquire("remux")
    proc = _FakeProc(b"abc")
    chunks = list(stream_ladder.pipe_stream(proc, "remux", slots))
    assert b"".join(chunks) == b"abc"
    assert proc.terminated  # el finally mata el proceso y libera el hueco
    assert slots.snapshot() == {"piped": 0, "transcodes": 0}


def test_an_unknown_via_is_a_400(api, db, sample_course, media_dir):
    loopback, _ = api
    asset = _make_asset(db, sample_course, media_dir)
    response = loopback.get(f"/api/v1/media/{asset.id}/stream?via=teleport")
    assert response.status_code == 400
    assert response.json()["detail"]["error"]["code"] == "INVALID_STREAM_VIA"


# ---------------------------------------------------------------------------
# Vale de reproducción: servicio y secreto
# ---------------------------------------------------------------------------

def test_ticket_roundtrip_and_scope(media_dir):
    asset_id = uuid.uuid4()
    ticket, expires_at = playback_tickets.mint_ticket(asset_id, "remux")
    assert playback_tickets.verify_ticket(ticket, asset_id, "remux") is None
    # Otro activo u otro peldaño: el vale no abre nada más.
    assert (
        playback_tickets.verify_ticket(ticket, uuid.uuid4(), "remux")
        == playback_tickets.CODE_INVALID
    )
    assert (
        playback_tickets.verify_ticket(ticket, asset_id, "serve")
        == playback_tickets.CODE_INVALID
    )
    assert expires_at.timestamp() > time.time()


def test_ticket_expiry_and_tampering(media_dir):
    asset_id = uuid.uuid4()
    expired, _ = playback_tickets.mint_ticket(
        asset_id, "serve", now=time.time() - playback_tickets.TICKET_TTL_SECONDS - 10
    )
    assert (
        playback_tickets.verify_ticket(expired, asset_id, "serve")
        == playback_tickets.CODE_EXPIRED
    )
    fresh, _ = playback_tickets.mint_ticket(asset_id, "serve")
    payload, signature = fresh.split(".", 1)
    tampered = f"{payload}.{'A' if signature[0] != 'A' else 'B'}{signature[1:]}"
    assert (
        playback_tickets.verify_ticket(tampered, asset_id, "serve")
        == playback_tickets.CODE_INVALID
    )
    assert playback_tickets.verify_ticket("garbage", asset_id, "serve") == (
        playback_tickets.CODE_INVALID
    )


def test_ticket_secret_is_persisted_0600_and_reused(media_dir):
    playback_tickets.mint_ticket(uuid.uuid4(), "serve")
    secret_file = media_dir.parent / ".playback-ticket-secret"
    assert secret_file.exists()
    assert stat.S_IMODE(secret_file.stat().st_mode) == 0o600
    first = secret_file.read_bytes()
    assert len(bytes.fromhex(first.decode())) == 32
    playback_tickets.mint_ticket(uuid.uuid4(), "serve")
    assert secret_file.read_bytes() == first  # el secreto no rota al acuñar


# ---------------------------------------------------------------------------
# Vale de reproducción: HTTP y el guard
# ---------------------------------------------------------------------------

def _mint(loopback: TestClient, asset_id, via: str = "serve") -> dict:
    response = loopback.post(f"/api/v1/media/{asset_id}/ticket", json={"via": via})
    assert response.status_code == 200, response.text
    return response.json()


def test_ticket_opens_the_stream_from_the_lan(api, db, sample_course, media_dir):
    loopback, lan = api
    asset = _make_asset(db, sample_course, media_dir, content=b"LAN-PLAYABLE")
    minted = _mint(loopback, asset.id)
    assert minted["url"].startswith(f"/api/v1/media/{asset.id}/stream?via=serve&ticket=")
    assert minted["expires_at"]

    response = lan.get(minted["url"])
    assert response.status_code == 200
    assert response.content == b"LAN-PLAYABLE"


def test_lan_stream_without_a_ticket_still_needs_the_bearer(api, db, sample_course, media_dir):
    _, lan = api
    asset = _make_asset(db, sample_course, media_dir)
    response = lan.get(f"/api/v1/media/{asset.id}/stream")
    assert response.status_code == 401


def test_ticket_for_another_asset_or_rung_is_a_unified_401(api, db, sample_course, media_dir):
    loopback, lan = api
    asset = _make_asset(db, sample_course, media_dir, name="a.mp4")
    other = _make_asset(db, sample_course, media_dir, name="b.mp4")
    ticket = _mint(loopback, asset.id)["url"].split("ticket=", 1)[1]

    wrong_asset = lan.get(f"/api/v1/media/{other.id}/stream?via=serve&ticket={ticket}")
    assert wrong_asset.status_code == 401
    assert wrong_asset.json()["detail"]["error"]["code"] == "PLAYBACK_TICKET_INVALID"

    wrong_rung = lan.get(f"/api/v1/media/{asset.id}/stream?via=remux&ticket={ticket}")
    assert wrong_rung.status_code == 401
    assert wrong_rung.json()["detail"]["error"]["code"] == "PLAYBACK_TICKET_INVALID"


def test_an_expired_ticket_is_a_unified_401(api, db, sample_course, media_dir):
    _, lan = api
    asset = _make_asset(db, sample_course, media_dir)
    expired, _ = playback_tickets.mint_ticket(
        asset.id, "serve", now=time.time() - playback_tickets.TICKET_TTL_SECONDS - 10
    )
    response = lan.get(f"/api/v1/media/{asset.id}/stream?via=serve&ticket={expired}")
    assert response.status_code == 401
    assert response.json()["detail"]["error"]["code"] == "PLAYBACK_TICKET_EXPIRED"


def test_a_ticket_buys_nothing_off_the_stream_route(api, db, sample_course, media_dir):
    loopback, lan = api
    asset = _make_asset(db, sample_course, media_dir)
    ticket = _mint(loopback, asset.id)["url"].split("ticket=", 1)[1]
    response = lan.get(f"/api/v1/media/{asset.id}?ticket={ticket}")
    assert response.status_code == 401  # el guard sigue pidiendo el Bearer


def test_ticket_minting_validates_via_and_asset(api, db, sample_course, media_dir):
    loopback, _ = api
    asset = _make_asset(db, sample_course, media_dir)
    bogus = loopback.post(f"/api/v1/media/{asset.id}/ticket", json={"via": "teleport"})
    assert bogus.status_code == 400
    assert bogus.json()["detail"]["error"]["code"] == "INVALID_STREAM_VIA"

    missing = loopback.post(f"/api/v1/media/{uuid.uuid4()}/ticket", json={"via": "serve"})
    assert missing.status_code == 404
    assert missing.json()["detail"]["error"]["code"] == "MEDIA_NOT_FOUND"


def test_ticket_minting_refuses_an_unavailable_rung(api, db, sample_course, media_dir, monkeypatch):
    loopback, _ = api
    asset = _make_asset(db, sample_course, media_dir, name="clip.mkv", mime_type="video/x-matroska")
    probe = _probe("matroska", "h264", "aac")
    monkeypatch.setattr(media_probe, "probe_media", lambda path: (probe, None))
    monkeypatch.setattr(media_probe, "ffmpeg_binary", lambda: None)
    monkeypatch.setattr(media_probe, "ffmpeg_available", lambda: False)
    response = loopback.post(f"/api/v1/media/{asset.id}/ticket", json={"via": "remux"})
    assert response.status_code == 400
    assert response.json()["detail"]["error"]["code"] == "STREAM_VIA_UNAVAILABLE"


# ---------------------------------------------------------------------------
# Extremos reales con ffmpeg (skip honesto si el entorno no lo tiene)
# ---------------------------------------------------------------------------

def _generate_clip(target: Path, video_codec: str, audio_codec: str) -> None:
    command = [
        FFMPEG, "-v", "error", "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=10",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
        "-c:v", video_codec, "-c:a", audio_codec, "-shortest", str(target),
    ]
    completed = subprocess.run(command, capture_output=True, timeout=60)
    if completed.returncode != 0:
        pytest.skip(f"este ffmpeg no genera el fixture: {completed.stderr[:200]!r}")


@requires_ffmpeg
def test_real_remux_of_an_mkv_reaches_the_client_as_mp4(api, db, sample_course, media_dir):
    loopback, _ = api
    source = media_dir / "real.mkv"
    _generate_clip(source, "libx264", "aac")
    asset = _make_asset(
        db, sample_course, media_dir, name="real.mkv", mime_type="video/x-matroska"
    )
    # El activo apunta al clip real generado, no al contenido dummy.
    asset.file_path = str(source)
    asset.file_size = source.stat().st_size
    db.commit()

    plan = loopback.get(f"/api/v1/media/{asset.id}/playback").json()
    assert plan["probe"]["container"] == "matroska"
    assert plan["probe"]["video_codec"] == "h264"
    rungs = {rung["via"]: rung for rung in plan["rungs"]}
    assert rungs["remux"]["recommended"] is True

    response = loopback.get(f"/api/v1/media/{asset.id}/stream?via=remux")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("video/mp4")
    assert response.content[4:8] == b"ftyp"  # MP4 fragmentado, no el MKV


@requires_ffmpeg
def test_real_transcode_of_an_avi_reaches_the_client_as_mp4(api, db, sample_course, media_dir):
    loopback, _ = api
    source = media_dir / "real.avi"
    _generate_clip(source, "mpeg4", "libmp3lame")
    asset = _make_asset(
        db, sample_course, media_dir, name="real.avi", mime_type="video/x-msvideo"
    )
    asset.file_path = str(source)
    asset.file_size = source.stat().st_size
    db.commit()

    plan = loopback.get(f"/api/v1/media/{asset.id}/playback").json()
    rungs = {rung["via"]: rung for rung in plan["rungs"]}
    assert rungs["transcode"]["recommended"] is True

    response = loopback.get(f"/api/v1/media/{asset.id}/stream?via=transcode")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("video/mp4")
    assert response.content[4:8] == b"ftyp"
    assert stream_ladder.stream_slots.snapshot() == {"piped": 0, "transcodes": 0}
