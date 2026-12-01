from datetime import date, datetime, timedelta
from functools import wraps

import jwt
from flask import request, jsonify, g, current_app, make_response

from ..extensions import db
from ..models import User, FamilyMember, EventParticipant, Family

COOKIE_NAME = "gc_token"


def issue_token(user):
    """A signed session for `user`. It carries their session_version, so bumping that
    (new password, admin reset, "sign out of other devices", removal from the clan)
    ends every session issued before."""
    payload = {
        "sub": str(user.id),
        "sv": user.session_version or 0,
        "exp": datetime.utcnow() + timedelta(days=current_app.config["JWT_DAYS"]),
        "iat": datetime.utcnow(),
    }
    return jwt.encode(payload, current_app.config["JWT_SECRET"], algorithm="HS256")


def set_auth_cookie(resp, token):
    resp.set_cookie(
        COOKIE_NAME, token,
        httponly=True,
        secure=not current_app.debug,
        samesite="Lax",
        max_age=current_app.config["JWT_DAYS"] * 86400,
    )
    return resp


def clear_auth_cookie(resp):
    resp.delete_cookie(COOKIE_NAME)
    return resp


def _current_user():
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return None
    try:
        payload = jwt.decode(token, current_app.config["JWT_SECRET"], algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    try:
        user = db.session.get(User, int(payload["sub"]))
    except (KeyError, TypeError, ValueError):
        return None
    if not user or payload.get("sv", 0) != (user.session_version or 0):
        return None
    return user


def is_signed_in():
    """True for a request carrying a valid, active session cookie. Shared by /auth/me and
    the "/" landing route, which only shows its server-rendered sign-in form to visitors
    who DON'T already have a session - see landing() in app/__init__.py for why."""
    user = _current_user()
    return bool(user and user.is_active)


def require_auth(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        user = _current_user()
        if not user or not user.is_active:
            return jsonify({"error": "Please sign in first."}), 401
        g.user = user
        return fn(*args, **kwargs)
    return wrapper


def get_membership(family_id, user_id):
    return FamilyMember.query.filter_by(family_id=family_id, user_id=user_id).first()


def require_family_member(family_id):
    """Multi-tenant guard: 403 unless g.user belongs to this family."""
    m = get_membership(family_id, g.user.id)
    if not m:
        return None, (jsonify({"error": "You are not part of this family."}), 403)
    return m, None


def require_family_admin(family_id):
    m, err = require_family_member(family_id)
    if err:
        return None, err
    if m.role != "admin":
        return None, (jsonify({"error": "Only the family organizer can do this."}), 403)
    return m, None


def archived_error(ev):
    """An archived (completed) event is view-only: everything can still be
    read, nothing can be changed. Returns the response to send, or None."""
    if ev.status == "completed":
        return jsonify({"error": "This event is archived, so it's view-only."}), 400
    return None


def require_event_access(ev):
    """Multi-tenant guard for anything inside an event: 403 unless g.user is in this
    family AND is joining this event (clan admins can open every event). People who
    aren't joining an event don't see it, or the people and wishlists in it."""
    m, err = require_family_member(ev.family_id)
    if err:
        return None, err
    joining = EventParticipant.query.filter_by(
        event_id=ev.id, user_id=g.user.id, is_participating=True).first()
    if m.role != "admin" and not joining:
        return None, (jsonify({"error": "You're not part of this event."}), 403)
    if hidden_from(ev, m):
        return None, (jsonify({"error": "Your clan admin has put away past events."}), 403)
    return m, None


def event_is_over(ev):
    return ev.status == "completed" or ev.event_date < date.today()


def hidden_from(ev, member):
    """True when the clan admin turned off "members see past events" and this one is over.
    Clan admins always see every event."""
    if member.role == "admin" or not event_is_over(ev):
        return False
    return not Family.query.get(ev.family_id).show_past_events
