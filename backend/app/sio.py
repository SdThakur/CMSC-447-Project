"""
sio.py — Shared python-socketio AsyncServer instance.

Mounted as an ASGI sub-app in main.py so the React frontend's
socket.io-client connects to the same port as the REST API.
"""
import json
import uuid
from decimal import Decimal
from datetime import date, datetime
import socketio


class SafeJSONEncoder(json.JSONEncoder):
    def default(self, o):
        if isinstance(o, Decimal):
            return float(o)
        if isinstance(o, (datetime, date)):
            return o.isoformat()
        if isinstance(o, uuid.UUID):
            return str(o)
        return super().default(o)


class SafeJSON:
    @staticmethod
    def dumps(*args, **kwargs):
        kwargs.setdefault("cls", SafeJSONEncoder)
        return json.dumps(*args, **kwargs)

    @staticmethod
    def loads(*args, **kwargs):
        return json.loads(*args, **kwargs)


class _SigningAsyncServer(socketio.AsyncServer):
    """Broadcasts go through the same file-link signing as REST responses."""

    async def emit(self, event, data=None, *args, **kwargs):
        from .services.file_signing import sign_urls_in_obj

        return await super().emit(event, sign_urls_in_obj(data) if data is not None else data, *args, **kwargs)


STAFF_ROOM = "staff"  # admins and owners: system-wide live feeds such as audit:log


# Use the AsyncServer so we can emit from async route handlers
sio = _SigningAsyncServer(
    async_mode="asgi",
    cors_allowed_origins="*",
    logger=False,
    engineio_logger=False,
    json=SafeJSON,
)


@sio.event
async def connect(sid, environ, auth=None):
    """Require the same bearer token as the REST API; reject the connection otherwise."""
    from fastapi import HTTPException
    from .auth import authenticate_token

    token = auth.get("token") if isinstance(auth, dict) else None
    try:
        user = authenticate_token(token)
    except HTTPException:
        raise socketio.exceptions.ConnectionRefusedError("unauthorized")
    await sio.save_session(sid, {"user": user})
    if user.get("role") in ("admin", "owner") and not user.get("is_demo"):
        await sio.enter_room(sid, STAFF_ROOM)


@sio.event
async def disconnect(sid):
    pass


async def _join(sid, project_id):
    from .permissions import can_user_access_project

    try:
        session = await sio.get_session(sid)
    except KeyError:
        return
    user = (session or {}).get("user")
    if not user or not project_id or not can_user_access_project(user, str(project_id)):
        return
    await sio.enter_room(sid, f"project:{project_id}")


@sio.event
async def join_project(sid, project_id):
    """Client sends 'join:project' to subscribe to project-scoped broadcasts."""
    await _join(sid, project_id)


@sio.event
async def leave_project(sid, project_id):
    await sio.leave_room(sid, f"project:{project_id}")


# socket.io-client sends event names with colons, so register those variants too.

@sio.on("join:project")
async def _join_project(sid, data):
    await _join(sid, data)


@sio.on("leave:project")
async def _leave_project(sid, data):
    await sio.leave_room(sid, f"project:{data}")
