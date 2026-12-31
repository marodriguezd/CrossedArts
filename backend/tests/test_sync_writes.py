"""V6a «Fusión de escrituras»: las escrituras personales que un
dispositivo encola (hoy, la marca de reproducción de V5b) se funden
en el anfitrión por `POST /api/v1/sync/writes`.

Decisiones que se pinean aquí:
- Gana la marca más reciente POR ACTIVO, según el reloj del
  dispositivo: posterior aplica; anterior o empatada se supersede.
- La fila guardada conserva la marca de tiempo DEL DISPOSITIVO como
  su `updated_at`: la siguiente fusión compara contra la marca que
  ganó, no contra el momento en que el servidor la aplicó.
- `is_watched` sigue la regla del endpoint de progreso (90 %) y
  nunca se desmarca con una marca más corta posterior.
- Un activo desconocido es un veredicto (`unknown_asset`), no un
  error, y un kind desconocido es `rejected`: el lote no aborta y
  los veredictos llegan en el orden de las escrituras.
- La fusión nunca crea activos ni toca el catálogo.
"""
import uuid
from datetime import datetime

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.models.activity import MediaProgress
from backend.app.models.resource import Course, MediaAsset

T_OLD = "2026-01-01T08:00:00+00:00"
T_WIN = "2026-06-01T12:00:00+00:00"
T_OLDER = "2026-05-01T12:00:00+00:00"


def _make_asset(db: Session, course: Course) -> MediaAsset:
    asset = MediaAsset(
        id=uuid.uuid4(),
        resource_id=course.id,
        media_type="video",
        file_path=f"curso/{uuid.uuid4()}.mp4",
        file_name="tema.mp4",
        file_size=100,
        mime_type="video/mp4",
    )
    db.add(asset)
    db.commit()
    return asset


def _seed_progress(db: Session, asset: MediaAsset, *, position: float, updated_at: str):
    row = MediaProgress(
        id=uuid.uuid4(),
        media_asset_id=asset.id,
        last_position=position,
        duration=100.0,
        is_watched=False,
        updated_at=datetime.fromisoformat(updated_at),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    assert row.updated_at == datetime.fromisoformat(updated_at).replace(tzinfo=None)
    return row


def _write(asset_id, updated_at, *, position=40.0, duration=100.0, kind="progress"):
    return {
        "kind": kind,
        "media_asset_id": str(asset_id),
        "position": position,
        "duration": duration,
        "updated_at": updated_at,
        "device_name": "iPad de Clara",
    }


def _post(client: TestClient, writes):
    response = client.post("/api/v1/sync/writes", json={"writes": writes})
    assert response.status_code == 200, response.text
    return response.json()["results"]


def _progress_of(db: Session, asset: MediaAsset) -> MediaProgress:
    return db.scalars(
        select(MediaProgress).where(MediaProgress.media_asset_id == asset.id)
    ).one()


# ---------------------------------------------------------------------------
# Última marca gana, con la marca del dispositivo como reloj guardado
# ---------------------------------------------------------------------------

def test_newer_write_applies_and_keeps_the_device_timestamp(
    client: TestClient, db: Session, sample_course: Course
):
    asset = _make_asset(db, sample_course)
    _seed_progress(db, asset, position=10.0, updated_at=T_OLD)

    (result,) = _post(client, [_write(asset.id, T_WIN, position=40.0)])

    assert result["verdict"] == "applied"
    assert result["media_asset_id"] == str(asset.id)
    row = _progress_of(db, asset)
    assert row.last_position == 40.0
    assert row.duration == 100.0
    # La marca guardada es la del dispositivo, no la del servidor.
    assert row.updated_at == datetime(2026, 6, 1, 12, 0, 0)


def test_older_and_tied_writes_are_superseded(
    client: TestClient, db: Session, sample_course: Course
):
    asset = _make_asset(db, sample_course)
    _seed_progress(db, asset, position=40.0, updated_at=T_WIN)

    results = _post(
        client,
        [
            _write(asset.id, T_OLDER, position=99.0),
            _write(asset.id, T_WIN, position=98.0),
        ],
    )

    assert [r["verdict"] for r in results] == ["superseded", "superseded"]
    row = _progress_of(db, asset)
    assert row.last_position == 40.0
    assert row.updated_at == datetime(2026, 6, 1, 12, 0, 0)


def test_write_creates_the_row_when_none_exists(
    client: TestClient, db: Session, sample_course: Course
):
    asset = _make_asset(db, sample_course)

    (result,) = _post(client, [_write(asset.id, T_WIN, position=25.0)])

    assert result["verdict"] == "applied"
    row = _progress_of(db, asset)
    assert row.last_position == 25.0
    assert row.is_watched is False


# ---------------------------------------------------------------------------
# is_watched: la regla del endpoint de progreso, sin desmarcar nunca
# ---------------------------------------------------------------------------

def test_watched_threshold_matches_the_progress_endpoint(
    client: TestClient, db: Session, sample_course: Course
):
    asset = _make_asset(db, sample_course)
    _post(client, [_write(asset.id, T_WIN, position=95.0)])
    assert _progress_of(db, asset).is_watched is True

    # Una marca posterior más corta aplica la posición pero no desmarca.
    (result,) = _post(
        client, [_write(asset.id, "2026-07-01T12:00:00+00:00", position=10.0)]
    )
    assert result["verdict"] == "applied"
    row = _progress_of(db, asset)
    assert row.last_position == 10.0
    assert row.is_watched is True


# ---------------------------------------------------------------------------
# Veredictos por escritura: el lote no aborta y el catálogo no se toca
# ---------------------------------------------------------------------------

def test_mixed_batch_answers_each_verdict_in_order(
    client: TestClient, db: Session, sample_course: Course
):
    asset = _make_asset(db, sample_course)
    ghost = uuid.uuid4()

    results = _post(
        client,
        [
            _write(asset.id, T_WIN, kind="note"),
            _write(ghost, T_WIN),
            _write(asset.id, T_WIN, position=33.0),
        ],
    )

    assert [r["verdict"] for r in results] == [
        "rejected",
        "unknown_asset",
        "applied",
    ]
    assert results[1]["media_asset_id"] == str(ghost)
    # La escritura válida del lote se aplicó pese a las dos anteriores.
    assert _progress_of(db, asset).last_position == 33.0
    # Y la fusión no creó el activo fantasma ni tocó el catálogo.
    assert db.get(MediaAsset, ghost) is None
    assert len(db.scalars(select(MediaAsset)).all()) == 1
    assert len(db.scalars(select(Course)).all()) == 1
