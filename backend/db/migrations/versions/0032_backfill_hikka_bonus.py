"""Backfill missing Hikka login petal bonuses and index reward_ledger history."""
import sqlalchemy as sa
from alembic import op

revision = "0032_backfill_hikka_bonus"
down_revision = "0031_track_reviews"
branch_labels = depends_on = None


def upgrade():
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    indexes = {idx["name"] for idx in inspector.get_indexes("reward_ledger")}
    if "ix_reward_ledger_user_created" not in indexes:
        op.create_index(
            "ix_reward_ledger_user_created",
            "reward_ledger",
            ["user_id", "created_at", "id"],
        )

    # Normalize pre-0029 hikka_bonus ledger rows that had NULL operation so future grants stay idempotent.
    bind.execute(
        sa.text(
            """
            UPDATE reward_ledger
            SET operation = 'hikka:' || user_id
            WHERE id IN (
                SELECT MIN(id)
                FROM reward_ledger
                WHERE kind = 'hikka_bonus'
                GROUP BY user_id
            )
              AND operation IS NULL
              AND NOT EXISTS (
                  SELECT 1 FROM reward_ledger rl2
                  WHERE rl2.operation = 'hikka:' || reward_ledger.user_id
              )
            """
        )
    )

    # Ensure users who already have a hikka_bonus ledger entry also have hikka_bonus_granted_at populated.
    bind.execute(
        sa.text(
            """
            UPDATE users
            SET hikka_bonus_granted_at = (
                SELECT MIN(rl.created_at)
                FROM reward_ledger rl
                WHERE rl.user_id = users.id AND rl.kind = 'hikka_bonus'
            )
            WHERE hikka_bonus_granted_at IS NULL
              AND EXISTS (
                  SELECT 1 FROM reward_ledger rl
                  WHERE rl.user_id = users.id AND rl.kind = 'hikka_bonus'
              )
            """
        )
    )

    # Backfill the initial +10 Hikka login bonus for existing Hikka users who never received it.
    missing_rows = bind.execute(
        sa.text(
            """
            SELECT u.id, u.created_at
            FROM users u
            WHERE u.hikka_reference IS NOT NULL
              AND u.hikka_bonus_granted_at IS NULL
              AND NOT EXISTS (
                  SELECT 1 FROM reward_ledger rl
                  WHERE rl.user_id = u.id
                    AND (rl.kind = 'hikka_bonus' OR rl.operation = 'hikka:' || u.id)
              )
            """
        )
    ).fetchall()

    for user_id, created_at in missing_rows:
        bind.execute(
            sa.text(
                """
                INSERT INTO reward_ledger (user_id, kind, operation, blossom_delta, note, created_at)
                VALUES (:uid, 'hikka_bonus', :op, 10, :note, :created_at)
                """
            ),
            {
                "uid": user_id,
                "op": f"hikka:{user_id}",
                "note": "Бонус за вхід через Hikka",
                "created_at": created_at,
            },
        )
        bind.execute(
            sa.text(
                """
                UPDATE users
                SET blossom_balance = blossom_balance + 10,
                    hikka_bonus_granted_at = :created_at
                WHERE id = :uid
                """
            ),
            {"uid": user_id, "created_at": created_at},
        )


def downgrade():
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    indexes = {idx["name"] for idx in inspector.get_indexes("reward_ledger")}
    if "ix_reward_ledger_user_created" in indexes:
        op.drop_index("ix_reward_ledger_user_created", table_name="reward_ledger")
