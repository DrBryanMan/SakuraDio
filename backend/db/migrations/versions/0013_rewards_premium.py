"""Add premium, blossom, referral and promo persistence.

Revision ID: 0013_rewards_premium
Revises: 0012_guest_profiles
"""
from alembic import op
import sqlalchemy as sa

revision = "0013_rewards_premium"
down_revision = "0012_guest_profiles"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    user_cols = {c["name"] for c in insp.get_columns("users")}
    for name, col in (
        ("premium_tier", sa.Column("premium_tier", sa.String(20), nullable=True)),
        ("premium_expires_at", sa.Column("premium_expires_at", sa.DateTime(timezone=True), nullable=True)),
        ("blossom_balance", sa.Column("blossom_balance", sa.Integer(), nullable=False, server_default="0")),
        ("hikka_bonus_granted_at", sa.Column("hikka_bonus_granted_at", sa.DateTime(timezone=True), nullable=True)),
        ("referral_code", sa.Column("referral_code", sa.String(24), nullable=True)),
        ("referred_by_user_id", sa.Column("referred_by_user_id", sa.String(36), nullable=True)),
        ("referral_rewarded_at", sa.Column("referral_rewarded_at", sa.DateTime(timezone=True), nullable=True)),
    ):
        if name not in user_cols:
            op.add_column("users", col)
    indexes = {i["name"] for i in insp.get_indexes("users")}
    for name, cols, unique in (("ix_users_premium_expires_at", ["premium_expires_at"], False), ("ix_users_referral_code", ["referral_code"], True), ("ix_users_referred_by_user_id", ["referred_by_user_id"], False)):
        if name not in indexes:
            op.create_index(name, "users", cols, unique=unique)
    qcols = {c["name"] for c in insp.get_columns("queue_votes")}
    if "weight" not in qcols:
        op.add_column("queue_votes", sa.Column("weight", sa.Integer(), nullable=False, server_default="1"))
    if "is_blossom" not in qcols:
        op.add_column("queue_votes", sa.Column("is_blossom", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table("reward_ledger", sa.Column("id", sa.Integer(), primary_key=True), sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False), sa.Column("kind", sa.String(40), nullable=False), sa.Column("blossom_delta", sa.Integer(), nullable=False, server_default="0"), sa.Column("premium_tier", sa.String(20)), sa.Column("premium_days", sa.Integer()), sa.Column("note", sa.String(240)), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))
    op.create_index("ix_reward_ledger_user_id", "reward_ledger", ["user_id"])
    op.create_table("promo_campaigns", sa.Column("id", sa.String(36), primary_key=True), sa.Column("code", sa.String(48), nullable=False, unique=True), sa.Column("title", sa.String(100), nullable=False), sa.Column("blossom_amount", sa.Integer(), nullable=False, server_default="0"), sa.Column("premium_tier", sa.String(20)), sa.Column("premium_days", sa.Integer(), nullable=False, server_default="0"), sa.Column("max_redemptions", sa.Integer()), sa.Column("starts_at", sa.DateTime(timezone=True)), sa.Column("ends_at", sa.DateTime(timezone=True)), sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))
    op.create_table("promo_redemptions", sa.Column("promo_id", sa.String(36), sa.ForeignKey("promo_campaigns.id", ondelete="CASCADE"), primary_key=True), sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True), sa.Column("redeemed_at", sa.DateTime(timezone=True), nullable=False))


def downgrade() -> None:
    op.drop_table("promo_redemptions")
    op.drop_table("promo_campaigns")
    op.drop_table("reward_ledger")
