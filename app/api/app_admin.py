from flask import Blueprint, jsonify, g

from ..extensions import db
from ..models import (User, Family, FamilyMember, Household, Event, EventParticipant, Assignment,
                      EventDish, WishlistItem, Message, Announcement, Notification,
                      PushSubscription, OtpCode, JoinRequest, GiftCardAttempt)
from ..middleware.auth import require_auth
from ..services.photo_service import remove_photo
from ..services.settings_service import phone_login_on, set_flag, PHONE_LOGIN
from ..utils import json_body, parse_bool
from .events import purge_event, _parse_date, EVENT_NAME_MAX
from .families import apply_account_edits, CLAN_NAME_MAX
from ..utils import clean_text
import secrets
from ..utils import hash_password

bp = Blueprint("app_admin", __name__)


def _require_app_admin():
    """The app admin (User.is_app_admin, not a clan role). Returns the response to send, or None."""
    if not g.user.is_app_admin:
        return jsonify({"error": "Only the app admin can do this."}), 403
    return None


def _person(user, membership=None):
    return {
        "user_id": user.id,
        "display_name": user.display_name or user.full_name,
        "username": user.username,
        "household_name": membership.household.name if membership and membership.household else None,
        "role": membership.role if membership else None,
        "is_active": user.is_active,
    }


@bp.get("/app-admin/clans")
@require_auth
def all_clans():
    """The app admin's overview: every clan with its members, who its clan admins are, and
    how many events it has, plus the accounts that aren't in any clan (e.g. left behind
    when a test clan was deleted). It never includes anything about a draw - who drew whom
    stays secret from every admin."""
    err = _require_app_admin()
    if err:
        return err
    clans = []
    for fam in Family.query.order_by(Family.name).all():
        members = FamilyMember.query.filter_by(family_id=fam.id).all()
        people = sorted((_person(m.user, m) for m in members),
                        key=lambda p: (p["role"] != "admin", p["display_name"].lower()))
        clans.append({
            "id": fam.id,
            "name": fam.name,
            "join_code": fam.join_code,
            "skip_households": fam.skip_households,
            "created_at": fam.created_at.isoformat() if fam.created_at else None,
            "event_count": Event.query.filter_by(family_id=fam.id).count(),
            "members": people,
            "waiting": [_person(r.user) for r in JoinRequest.query.filter_by(family_id=fam.id).all()],
        })
    in_a_clan = db.session.query(FamilyMember.user_id)
    no_clan = (User.query.filter(~User.id.in_(in_a_clan), User.is_app_admin.is_(False))
               .order_by(User.full_name).all())
    return jsonify({"clans": clans, "no_clan": [_person(u) for u in no_clan]})


@bp.delete("/app-admin/clans/<int:family_id>")
@require_auth
def delete_clan(family_id):
    """Permanently deletes a clan and everything in it: its events (draws, wishlists and
    photos, messages, dishes), announcements, households and memberships. The people's
    accounts stay; anyone left in no clan shows under "Not in any clan"."""
    err = _require_app_admin()
    if err:
        return err
    fam = Family.query.get_or_404(family_id)
    photos = []
    for ev in Event.query.filter_by(family_id=fam.id).all():
        photos += purge_event(ev)
    for model in (Announcement, FamilyMember, Household, JoinRequest, Notification):
        model.query.filter_by(family_id=fam.id).delete()
    db.session.delete(fam)
    db.session.commit()
    for path in photos:
        remove_photo(path)
    return jsonify({"ok": True})


@bp.delete("/app-admin/users/<int:user_id>")
@require_auth
def delete_user(user_id):
    """Permanently deletes someone's account, from every clan they're in, with their
    wishlists, messages, dishes and profile photo. Refused while it would break something
    still going: a name draw they're in, or a clan they're the only clan admin of."""
    err = _require_app_admin()
    if err:
        return err
    user = User.query.get_or_404(user_id)
    name = user.display_name or user.full_name or user.username
    if user.is_app_admin:
        return jsonify({"error": "The app admin account can't be deleted here."}), 400

    drawn = (Event.query.join(EventParticipant, EventParticipant.event_id == Event.id)
             .filter(EventParticipant.user_id == user.id, EventParticipant.is_participating.is_(True),
                     Event.status == "matched").all())
    if drawn:
        return jsonify({"error": f"{name} is in the name draw for {', '.join(e.name for e in drawn)}. "
                                 "Delete or archive that event (or its whole clan) first."}), 400
    for m in FamilyMember.query.filter_by(user_id=user.id, role="admin").all():
        others = FamilyMember.query.filter(FamilyMember.family_id == m.family_id,
                                           FamilyMember.role == "admin",
                                           FamilyMember.user_id != user.id).count()
        if not others:
            fam = Family.query.get(m.family_id)
            return jsonify({"error": f"{name} is the only clan admin of {fam.name}. Delete that "
                                     "clan first, or make someone else its clan admin."}), 400

    # Things they made that belong to the clan, not to them, are handed to the app admin
    Family.query.filter_by(created_by=user.id).update({"created_by": g.user.id})
    Event.query.filter_by(created_by=user.id).update({"created_by": g.user.id})
    Event.query.filter_by(game_master_id=user.id).update({"game_master_id": None})
    WishlistItem.query.filter_by(purchased_by=user.id).update({"purchased_by": None})

    photos = [p for i in WishlistItem.query.filter_by(user_id=user.id).all() for p in i.photo_paths()]
    photos.append(user.photo_path)
    Message.query.filter((Message.sender_id == user.id) | (Message.recipient_id == user.id)).delete()
    Assignment.query.filter((Assignment.giver_id == user.id)
                            | (Assignment.receiver_id == user.id)).delete()
    for model in (WishlistItem, EventDish, EventParticipant, Notification, PushSubscription,
                  FamilyMember, JoinRequest, GiftCardAttempt):
        model.query.filter_by(user_id=user.id).delete()
    Announcement.query.filter_by(author_id=user.id).delete()
    if user.phone:
        OtpCode.query.filter_by(phone=user.phone).delete()
    db.session.delete(user)
    db.session.commit()
    for path in photos:
        remove_photo(path)
    return jsonify({"ok": True})


@bp.get("/app-admin/settings")
@require_auth
def get_settings():
    err = _require_app_admin()
    if err:
        return err
    return jsonify({"phone_login": phone_login_on()})


@bp.patch("/app-admin/settings")
@require_auth
def update_settings():
    """App-wide switches. phone_login off = nobody can sign in with a texted code (each
    clan admin can also turn it off just for their clan)."""
    err = _require_app_admin()
    if err:
        return err
    data = json_body()
    if "phone_login" in data:
        set_flag(PHONE_LOGIN, parse_bool(data["phone_login"], "Sign in with a texted code"))
    return jsonify({"ok": True, "phone_login": phone_login_on()})


# ---------- All Clans: rename ----------
@bp.patch("/app-admin/clans/<int:family_id>")
@require_auth
def rename_clan(family_id):
    err = _require_app_admin()
    if err:
        return err
    fam = Family.query.get_or_404(family_id)
    name = clean_text(json_body().get("name"), CLAN_NAME_MAX, "Clan name")
    if not name:
        return jsonify({"error": "Please give the clan a name."}), 400
    fam.name = name
    db.session.commit()
    return jsonify({"ok": True, "name": fam.name})


# ---------- All Events ----------
def _event_row(ev, clan_names):
    """What the app admin sees about an event - never who drew whom."""
    return {
        "id": ev.id, "name": ev.name, "family_id": ev.family_id,
        "clan_name": clan_names.get(ev.family_id, "?"),
        "event_date": ev.event_date.isoformat(), "status": ev.status,
        "people": EventParticipant.query.filter_by(event_id=ev.id, is_participating=True).count(),
        "created_at": ev.created_at.isoformat() if ev.created_at else None,
    }


@bp.get("/app-admin/events")
@require_auth
def all_events():
    err = _require_app_admin()
    if err:
        return err
    clan_names = {f.id: f.name for f in Family.query.all()}
    evs = Event.query.order_by(Event.event_date.desc()).all()
    return jsonify([_event_row(e, clan_names) for e in evs])


@bp.patch("/app-admin/events/<int:event_id>")
@require_auth
def edit_event(event_id):
    """Fix an event's name or date (everything else is the clan admin's, on the event page)."""
    err = _require_app_admin()
    if err:
        return err
    ev = Event.query.get_or_404(event_id)
    data = json_body()
    if "name" in data:
        name = clean_text(data.get("name"), EVENT_NAME_MAX, "Event name")
        if not name:
            return jsonify({"error": "Please give the event a name."}), 400
        ev.name = name
    if "event_date" in data:
        ev.event_date = _parse_date(data.get("event_date"))
    db.session.commit()
    return jsonify({"ok": True, "event": _event_row(ev, {f.id: f.name for f in Family.query.all()})})


@bp.delete("/app-admin/events/<int:event_id>")
@require_auth
def delete_event(event_id):
    """Permanently deletes an event and everything in it (draw, wishlists and photos,
    messages, dishes, its announcements and notifications)."""
    err = _require_app_admin()
    if err:
        return err
    ev = Event.query.get_or_404(event_id)
    photos = purge_event(ev)
    db.session.commit()
    for path in photos:
        remove_photo(path)
    return jsonify({"ok": True})


# ---------- All Users ----------
def _user_row(u):
    clans = []
    for m in FamilyMember.query.filter_by(user_id=u.id).all():
        fam = db.session.get(Family, m.family_id)
        if fam:
            clans.append({"name": fam.name, "role": m.role})
    return {
        "id": u.id, "username": u.username, "display_name": u.full_name or "",
        "phone": u.phone or "", "email": u.email or "", "is_app_admin": u.is_app_admin,
        "clans": sorted(clans, key=lambda c: c["name"].lower()),
        "created_at": u.created_at.isoformat() if u.created_at else None,
        "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None,
    }


@bp.get("/app-admin/users")
@require_auth
def all_users():
    err = _require_app_admin()
    if err:
        return err
    users = User.query.order_by(db.func.lower(User.username)).all()
    return jsonify([_user_row(u) for u in users])


@bp.patch("/app-admin/users/<int:user_id>")
@require_auth
def edit_user(user_id):
    """Display name, username, email and phone - the same rules as a clan admin's Members page."""
    err = _require_app_admin()
    if err:
        return err
    user = User.query.get_or_404(user_id)
    err = apply_account_edits(user, json_body())
    if err:
        return err
    db.session.commit()
    return jsonify({"ok": True, "user": _user_row(user)})


@bp.post("/app-admin/users/<int:user_id>/reset-password")
@require_auth
def reset_user_password(user_id):
    """A temporary password they must change on their next sign-in; signs out their devices."""
    err = _require_app_admin()
    if err:
        return err
    user = User.query.get_or_404(user_id)
    if user.is_app_admin:
        return jsonify({"error": "Change the app admin's password on All Clans instead."}), 400
    temp_password = secrets.token_urlsafe(6)
    user.password_hash = hash_password(temp_password)
    user.must_change_password = True
    user.session_version = (user.session_version or 0) + 1
    db.session.commit()
    return jsonify({"ok": True, "temp_password": temp_password})
