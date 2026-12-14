import uuid
import time
from datetime import datetime, timedelta, date, time
from backend.app.core.utils import utc_now_naive
from sqlalchemy.orm import Session

from backend.app.models.resource import Book
from backend.app.services.session import SessionService

def test_session_lifecycle_and_duration(db: Session):
    book = Book(
        id=uuid.uuid4(),
        title="Libro de Estudio",
        reading_percentage=0.0
    )
    db.add(book)
    db.commit()

    session = SessionService.start_session(db, book.id)
    assert session.ended_at is None
    assert session.duration_minutes == 0

    # Backdate the start to simulate 15 elapsed minutes.
    session.started_at = utc_now_naive() - timedelta(minutes=15)
    db.add(session)
    db.commit()

    SessionService.update_session_heartbeat(db, session.id)
    assert session.duration_minutes == 15

    SessionService.end_session(db, session.id)
    assert session.ended_at is not None
    assert session.duration_minutes >= 15


def test_session_aggregations(db: Session):
    r1_id = uuid.uuid4()
    r2_id = uuid.uuid4()
    
    b1 = Book(id=r1_id, title="Libro A")
    b2 = Book(id=r2_id, title="Libro B")
    db.add_all([b1, b2])
    db.commit()

    # Fixture sessions with different lengths and days. Dates are pinned to noon
    # so the test stays deterministic when CI runs near midnight.
    now = utc_now_naive()
    today = now.date()
    yesterday = today - timedelta(days=1)

    # Las tres sesiones son estudio cerrado (finalized + ended_at): el
    # predicado canónico F1 solo cuenta esas.
    s1 = SessionService.start_session(db, r1_id)
    s1.started_at = datetime.combine(today, time(12, 0))
    s1.ended_at = s1.started_at + timedelta(minutes=20)
    s1.duration_minutes = 20
    s1.finalized = True
    db.add(s1)

    s2 = SessionService.start_session(db, r1_id)
    s2.started_at = datetime.combine(yesterday, time(12, 0))
    s2.ended_at = s2.started_at + timedelta(minutes=30)
    s2.duration_minutes = 30
    s2.finalized = True
    db.add(s2)

    s3 = SessionService.start_session(db, r2_id)
    s3.started_at = datetime.combine(today, time(13, 0))
    s3.ended_at = s3.started_at + timedelta(minutes=10)
    s3.duration_minutes = 10
    s3.finalized = True
    db.add(s3)

    # Una sesión viva/abandonada (duration y ended_at de heartbeat, sin
    # finalizar) NO cuenta como estudio: si contara, los totales de abajo
    # crecerían en 99 y el día de hoy sumaría de más.
    s4 = SessionService.start_session(db, r1_id)
    s4.started_at = datetime.combine(today, time(15, 0))
    s4.ended_at = s4.started_at + timedelta(minutes=99)
    s4.duration_minutes = 99
    db.add(s4)

    db.commit()

    total_time = SessionService.get_total_study_minutes(db)
    assert total_time == (20 + 30 + 10)

    resource_time = SessionService.get_study_minutes_by_resource(db, r1_id)
    assert resource_time == (20 + 30)

    daily_report = SessionService.get_study_minutes_by_day(db)
    assert len(daily_report) == 2  # Two distinct days recorded.
