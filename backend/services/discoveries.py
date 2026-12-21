"""Private listener attribution, anonymous results for the requester."""
from sqlalchemy import func, select
from sqlalchemy.dialects.sqlite import insert

from backend.db.models import Discovery, Track, User
from backend.services.notifications import create_notification


async def credit(session, listener, author, item):
    if not author or listener == author:
        return None
    username = await session.scalar(select(User.username).where(User.id == author))
    if not username:
        return None
    created = await session.scalar(insert(Discovery).values(
        listener_id=listener, author_id=author, track_id=item["id"]
    ).on_conflict_do_nothing().returning(Discovery.track_id))
    if not created:
        return None
    item["discoveredVia"] = username
    return await create_notification(session, user_id=author, kind="discovery",
        title="Твоє замовлення допомогло відкрити пісню",
        body=f'Під час етеру «{item["title"]}» додали до обраного.', link=f"/u/{username}")


async def summary(session, uid, favorites):
    via = dict((await session.execute(select(Discovery.track_id, User.username)
               .join(User, User.id == Discovery.author_id).where(Discovery.listener_id == uid))).all())
    for track in favorites:
        if track["id"] in via:
            track["discoveredVia"] = via[track["id"]]
    frequent = (await session.execute(select(User.username, func.count().label("n"))
                .join(Discovery, Discovery.author_id == User.id).where(Discovery.listener_id == uid)
                .group_by(User.id).order_by(func.count().desc(), User.username).limit(1))).first()
    count, people, songs = (await session.execute(select(
        func.count(), func.count(func.distinct(Discovery.listener_id)),
        func.count(func.distinct(Discovery.track_id))).where(Discovery.author_id == uid))).one()
    top = (await session.execute(select(Track.title, func.count().label("n"))
           .join(Discovery, Discovery.track_id == Track.id).where(Discovery.author_id == uid, ~Track.is_banned)
           .group_by(Track.id).order_by(func.count().desc(), Track.title).limit(1))).first()
    return dict(additions=count, people=people, songs=songs, received=len(via),
                topSong=dict(title=top.title, count=top.n) if top else None,
                topAuthor=dict(username=frequent.username, count=frequent.n) if frequent else None)
