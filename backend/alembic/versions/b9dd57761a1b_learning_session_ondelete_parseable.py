"""learning_session FK actions become visible to SQLAlchemy reflection again

Root cause (found while the CI backend job failed with the same 3 tests on
every PR of 9 Dec 2026, while the suite passed locally 459/459):

The schema was already correct. SQLite itself enforces `ON DELETE SET NULL`
on both `learning_session` anchors — `PRAGMA foreign_key_list` reports
`SET NULL` on a migrated database. What was broken was the *text* of the
stored DDL: revision `c1d2e3f4a5b6` rebuilds the table with the
`ON DELETE` clause on its own line:

    FOREIGN KEY(resource_id) REFERENCES learning_resource (id)
        ON DELETE SET NULL,

SQLAlchemy 2.0.35 (the version pinned in `backend/requirements.lock`, the one
CI installs) reflects foreign keys by parsing that stored DDL with a regex
that only accepts `ON DELETE ...` immediately after the closing parenthesis
(spaces, no newline). A newline makes the clause invisible to the parser, so
`inspector.get_foreign_keys("learning_session")` reports `ondelete` as empty
while `create_all()` — which emits the clause on a single line — reports
`SET NULL`. Newer SQLAlchemy (2.1.x, what a local install from
`requirements.txt` resolves) parses the multi-line form, which is why the
same suite passed locally and failed in CI.

This revision fixes the stored DDL, in two halves that both matter:

1. The `ON DELETE` clauses in `c1d2e3f4a5b6` are joined onto the
   `REFERENCES ...` line (whitespace only — same columns, same CHECKs, same
   FK actions; SQLite's own `PRAGMA foreign_key_list` output is unchanged).
   That edit alone is not enough for databases that already applied the old
   text: their `sqlite_master` keeps the multi-line DDL until some migration
   rebuilds the table. It is also unavoidable: the downgrade of `c1d2e3f4a5b6`
   is the last writer on the downgrade path back to `c58e1d7b3a22`, so no new
   migration on its own can fix the roundtrip test.

2. This new revision rebuilds `learning_session` with the fixed single-line
   DDL, so every database already at head converges on upgrade. Upgrade keeps
   the head contract (`ON DELETE SET NULL` on both anchors, no
   anchor-requiring CHECK, declared scope preserved) and downgrade restores
   the previous contract (`ON DELETE CASCADE`, anchor CHECK back, unlinked
   resource sessions re-derived to `global` before the CHECK exists) — the
   same rules `c1d2e3f4a5b6` implements, only with parseable DDL.

No row is deleted or rewritten in meaning, and no domain rule changes: the
only difference between the old and the new stored DDL is whitespace.

Revision ID: b9dd57761a1b
Revises: e3f4a5b6c7d8
Create Date: 2026-12-09 16:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b9dd57761a1b'
down_revision: Union[str, Sequence[str], None] = 'e3f4a5b6c7d8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_DERIVED_SCOPE = """
    CASE
        WHEN lesson_id IS NOT NULL THEN 'lesson'
        WHEN resource_id IS NOT NULL THEN 'resource'
        ELSE 'global'
    END
"""

#: Same rule as c1d2e3f4a5b6: keep the declared scope when the surviving
#: CHECKs allow it. An unlinked `resource` (resource_id NULL) is kept on
#: purpose: it is the state the deletion leaves behind.
_PRESERVED_SCOPE = f"""
    CASE
        WHEN scope IN ('lesson', 'resource', 'global')
         AND NOT (scope = 'global' AND (lesson_id IS NOT NULL OR resource_id IS NOT NULL))
        THEN scope
        ELSE {_DERIVED_SCOPE}
    END
"""

#: Same rule as c1d2e3f4a5b6's downgrade: the restored anchor-requiring CHECK
#: cannot represent an unlinked resource session, so re-derive it (never
#: delete the row) before the constraint exists.
_DOWNGRADE_SCOPE = f"""
    CASE
        WHEN scope IN ('lesson', 'resource', 'global')
         AND NOT (scope = 'global' AND (lesson_id IS NOT NULL OR resource_id IS NOT NULL))
         AND NOT (scope = 'resource' AND resource_id IS NULL)
        THEN scope
        ELSE {_DERIVED_SCOPE}
    END
"""


def _create_session_table(
    conn,
    table_name: str,
    *,
    resource_ondelete: str,
    lesson_ondelete: str,
    anchor_check: bool,
    finalized_expr: str,
    scope_expr: str,
) -> None:
    """Create `table_name` with the head column set and the given rules.

    The FOREIGN KEY clauses are deliberately on a single line: SQLAlchemy
    2.0.35 (pinned in requirements.lock) only parses `ON DELETE` from the
    stored DDL when it follows the closing parenthesis on the same line.
    A newline here makes the action invisible to reflection even though
    SQLite enforces it — that is the bug this revision fixes.
    """
    extra_check = (
        ",\n                CONSTRAINT ck_learning_session_resource_scope "
        "CHECK (scope <> 'resource' OR resource_id IS NOT NULL)"
        if anchor_check
        else ""
    )
    conn.execute(sa.text(f"""
        CREATE TABLE {table_name} (
            id GUID NOT NULL,
            resource_id GUID,
            lesson_id GUID,
            scope VARCHAR(10) NOT NULL DEFAULT 'global',
            mode VARCHAR(20) NOT NULL,
            started_at DATETIME NOT NULL,
            ended_at DATETIME,
            finalized BOOLEAN NOT NULL DEFAULT 0,
            duration_minutes INTEGER NOT NULL,
            inactive_seconds INTEGER NOT NULL,
            PRIMARY KEY (id),
            CONSTRAINT ck_learning_session_scope_values
                CHECK (scope IN ('global', 'resource', 'lesson')),
            CONSTRAINT ck_learning_session_scope
                CHECK (scope <> 'global' OR (resource_id IS NULL AND lesson_id IS NULL)){extra_check},
            FOREIGN KEY(resource_id) REFERENCES learning_resource (id) ON DELETE {resource_ondelete},
            FOREIGN KEY(lesson_id) REFERENCES lesson (id) ON DELETE {lesson_ondelete}
        )
    """))
    conn.execute(sa.text(f"""
        INSERT INTO {table_name}
            (id, resource_id, lesson_id, scope, mode, started_at, ended_at,
             finalized, duration_minutes, inactive_seconds)
        SELECT id, resource_id, lesson_id, {scope_expr},
               COALESCE(mode, 'flashcards'),
               COALESCE(started_at, CURRENT_TIMESTAMP),
               ended_at,
               COALESCE({finalized_expr}, 0),
               COALESCE(duration_minutes, 0),
               COALESCE(inactive_seconds, 0)
        FROM learning_session
    """))


def _recreate_session_indexes(conn) -> None:
    for index_name, column in (
        ("ix_learning_session_started_at", "started_at"),
        ("ix_learning_session_ended_at", "ended_at"),
        ("ix_learning_session_resource_id", "resource_id"),
        ("ix_learning_session_lesson_id", "lesson_id"),
    ):
        conn.execute(
            sa.text(
                f"CREATE INDEX IF NOT EXISTS {index_name} "
                f"ON learning_session ({column})"
            )
        )


def upgrade() -> None:
    """Rewrite the stored DDL so the SET NULL actions are visible to reflection.

    No rule changes: the anchors already unlink with `ON DELETE SET NULL`
    and the declared scope is preserved verbatim. Only the text of the
    stored DDL changes (single-line FOREIGN KEY clauses).
    """
    conn = op.get_bind()
    dialect = conn.dialect.name
    inspector = sa.inspect(conn)
    columns = {column["name"] for column in inspector.get_columns("learning_session")}

    if dialect == "sqlite":
        finalized_expr = "finalized" if "finalized" in columns else "0"
        scope_expr = _PRESERVED_SCOPE if "scope" in columns else _DERIVED_SCOPE

        conn.execute(sa.text("PRAGMA foreign_keys = OFF;"))
        try:
            _create_session_table(
                conn,
                "learning_session_ondelete_parseable",
                resource_ondelete="SET NULL",
                lesson_ondelete="SET NULL",
                anchor_check=False,
                finalized_expr=finalized_expr,
                scope_expr=scope_expr,
            )
            conn.execute(sa.text("DROP TABLE learning_session;"))
            conn.execute(
                sa.text(
                    "ALTER TABLE learning_session_ondelete_parseable "
                    "RENAME TO learning_session;"
                )
            )
            _recreate_session_indexes(conn)
        finally:
            conn.execute(sa.text("PRAGMA foreign_keys = ON;"))
        return

    foreign_keys = inspector.get_foreign_keys("learning_session")
    with op.batch_alter_table("learning_session") as batch_op:
        for foreign_key in foreign_keys:
            name = foreign_key.get("name")
            if name:
                batch_op.drop_constraint(name, type_="foreignkey")
        batch_op.create_foreign_key(
            "fk_learning_session_resource",
            "learning_resource",
            ["resource_id"],
            ["id"],
            ondelete="SET NULL",
        )
        batch_op.create_foreign_key(
            "fk_learning_session_lesson",
            "lesson",
            ["lesson_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    """Restore the previous contract: anchors CASCADE and `resource` needs one.

    Mirrors the downgrade of c1d2e3f4a5b6 (including re-deriving unlinked
    resource sessions to `global` before the anchor CHECK exists), only with
    single-line FOREIGN KEY clauses so the CASCADE actions stay visible to
    SQLAlchemy 2.0.35 reflection.
    """
    conn = op.get_bind()
    dialect = conn.dialect.name
    inspector = sa.inspect(conn)
    columns = {column["name"] for column in inspector.get_columns("learning_session")}

    if dialect == "sqlite":
        finalized_expr = "finalized" if "finalized" in columns else "0"
        scope_expr = _DOWNGRADE_SCOPE if "scope" in columns else _DERIVED_SCOPE

        conn.execute(sa.text("PRAGMA foreign_keys = OFF;"))
        try:
            _create_session_table(
                conn,
                "learning_session_downgraded",
                resource_ondelete="CASCADE",
                lesson_ondelete="CASCADE",
                anchor_check=True,
                finalized_expr=finalized_expr,
                scope_expr=scope_expr,
            )
            conn.execute(sa.text("DROP TABLE learning_session;"))
            conn.execute(
                sa.text(
                    "ALTER TABLE learning_session_downgraded RENAME TO learning_session;"
                )
            )
            _recreate_session_indexes(conn)
        finally:
            conn.execute(sa.text("PRAGMA foreign_keys = ON;"))
        return

    foreign_keys = inspector.get_foreign_keys("learning_session")
    with op.batch_alter_table("learning_session") as batch_op:
        for foreign_key in foreign_keys:
            name = foreign_key.get("name")
            if name:
                batch_op.drop_constraint(name, type_="foreignkey")
        batch_op.create_foreign_key(
            "fk_learning_session_resource",
            "learning_resource",
            ["resource_id"],
            ["id"],
            ondelete="CASCADE",
        )
        batch_op.create_foreign_key(
            "fk_learning_session_lesson",
            "lesson",
            ["lesson_id"],
            ["id"],
            ondelete="CASCADE",
        )
    conn.execute(sa.text(f"UPDATE learning_session SET scope = {_DOWNGRADE_SCOPE}"))
    op.create_check_constraint(
        "ck_learning_session_resource_scope",
        "learning_session",
        "scope <> 'resource' OR resource_id IS NOT NULL",
    )
