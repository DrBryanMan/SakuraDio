"""WebSocket endpoint for real-time radio state synchronization, user presence, requests, and voting."""

from __future__ import annotations

import logging
from uuid import uuid4

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from backend.services.radio import radio_engine
from backend.services.security import extract_session, get_client_ip, validate_client_id

logger = logging.getLogger(__name__)
router = APIRouter(tags=["websocket"])


@router.websocket("/ws")
async def radio_websocket(ws: WebSocket) -> None:
    await ws.accept()
    raw_cid = ws.query_params.get("clientId")
    client_id = validate_client_id(raw_cid) or f"cli_{uuid4().hex[:16]}"
    client_ip = get_client_ip(ws)

    sess_payload, _ = extract_session(ws)
    user_id = str(sess_payload["uid"]) if sess_payload and sess_payload.get("uid") else None
    is_admin = bool(sess_payload and sess_payload.get("role") == "admin")
    raw_nick = ws.query_params.get("nick")

    try:
        await radio_engine.register_ws(
            ws,
            client_id=client_id,
            client_ip=client_ip,
            user_id=user_id,
            is_admin=is_admin,
            nick=raw_nick,
        )
        while True:
            data = await ws.receive_json()
            if isinstance(data, dict):
                await radio_engine.handle_ws_message(ws, data)
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.debug("WS connection closed with exception for %s: %s", client_id, exc)
    finally:
        await radio_engine.unregister_ws(ws)
