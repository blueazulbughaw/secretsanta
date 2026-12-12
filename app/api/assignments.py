from datetime import datetime, timezone, timedelta

from flask import Blueprint, jsonify, g

from ..extensions import db
from ..models import Event, Assignment, EventParticipant, User, Message, FamilyMember
from ..middleware.auth import (require_auth, require_family_member, require_family_admin, require_event_access,
                               archived_error)
from ..services.matching_service import generate_assignments, MatchingError

bp = Blueprint("assignments", __name__)


@bp.post("/events/<int:event_id>/assignments/generate")
@require_auth
def generate(event_id):
    ev = Event.query.get_or_404(event_id)
    _, err = require_family_admin(ev.family_id)
    if err:
        return err
    try:
        count, repeated = generate_assignments(ev)
    except MatchingError as e:
        return jsonify({"error": str(e)}), 400
    return jsonify({"ok": True, "matched": count, "repeated": repeated})


@bp.get("/events/<int:event_id>/assignments/mine")
@require_auth
def mine(event_id):
    ev = Event.query.get_or_404(event_id)
    _, err = require_event_access(ev)
    if err:
        return err
    a = Assignment.query.filter_by(event_id=ev.id, giver_id=g.user.id).first()
    if not a:
        drawn = Assignment.query.filter_by(event_id=ev.id).first() is not None
        return jsonify({"assigned": False,
                        "message": "You weren't in the name draw for this event." if drawn
                        else "Names haven't been drawn yet."})
    if _live_pending(ev):
        # Live draw still counting down: nobody gets a name before the shared moment.
        return jsonify({"assigned": True, "revealed": False, "waiting": True,
                        "giftee_display_name": None, "giftee_user_id": None,
                        "reveal_at": _ms(ev.reveal_at), "server_now": _ms(datetime.utcnow())})
    receiver = User.query.get(a.receiver_id)
    display = receiver.display_name or receiver.full_name
    if ev.use_codenames:
        p = EventParticipant.query.filter_by(event_id=ev.id, user_id=a.receiver_id).first()
        if p and p.codename:
            display = p.codename
    # `revealed` says whether they've watched the countdown reveal yet (until then the app
    # shows a "Reveal My Giftee" button in place of the name - see POST .../mine/reveal).
    return jsonify({"assigned": True, "revealed": a.revealed_at is not None,
                    "giftee_display_name": display,
                    "giftee_user_id": a.receiver_id,
                    "budget_amount": float(ev.budget_amount) if ev.budget_amount else None,
                    "budget_currency": ev.budget_currency})


@bp.post("/events/<int:event_id>/assignments/mine/reveal")
@require_auth
def mark_revealed(event_id):
    """The countdown reveal has played: from now on the name shows everywhere, and it
    counts toward the clan admin's "X of Y have peeked"."""
    ev = Event.query.get_or_404(event_id)
    _, err = require_event_access(ev)
    if err:
        return err
    err = archived_error(ev)
    if err:
        return err
    a = Assignment.query.filter_by(event_id=ev.id, giver_id=g.user.id).first()
    if not a:
        return jsonify({"error": "Names haven't been drawn yet, or you're not in this event."}), 404
    if _live_pending(ev):
        return jsonify({"error": "Not yet - everyone's names show at the same time."}), 409
    if not a.revealed_at:
        a.revealed_at = datetime.utcnow()
        db.session.commit()
    return jsonify({"ok": True})


@bp.delete("/events/<int:event_id>/assignments")
@require_auth
def reroll(event_id):
    ev = Event.query.get_or_404(event_id)
    _, err = require_family_admin(ev.family_id)
    if err:
        return err
    if ev.status == "completed":
        return jsonify({"error": "This event is finished and can't be re-drawn."}), 400
    Assignment.query.filter_by(event_id=ev.id).delete()
    # Messages belong to the old pairs. Kept, a re-draw that happens to pair two people
    # the other way round would show each the other's old thread - giving away who their
    # Secret Santa was.
    Message.query.filter_by(event_id=ev.id).delete()
    ev.status = "open"
    ev.matched_at = None
    ev.reveal_at = None
    db.session.commit()
    return jsonify({"ok": True})


@bp.get("/events/<int:event_id>/assignments/status")
@require_auth
def status(event_id):
    """Admin progress view: counts only — never who drew whom."""
    ev = Event.query.get_or_404(event_id)
    _, err = require_family_admin(ev.family_id)
    if err:
        return err
    total = Assignment.query.filter_by(event_id=ev.id).count()
    revealed = Assignment.query.filter(
        Assignment.event_id == ev.id, Assignment.revealed_at.isnot(None)).count()
    return jsonify({"matched": total, "revealed": revealed, "status": ev.status})


def _ms(dt):
    """A naive UTC datetime as epoch milliseconds (what the phones count down to)."""
    return int(dt.replace(tzinfo=timezone.utc).timestamp() * 1000)


def _live_pending(ev):
    return bool(ev.live_draw and ev.reveal_at and datetime.utcnow() < ev.reveal_at)


@bp.get("/live-draw")
@require_auth
def live_draw():
    """Polled by every open app: `draws` are live draws whose countdown is running (or just
    ended and this person hasn't seen their giftee yet) - the phone shows the shared
    countdown to `reveal_at`, timed with `server_now`. `watching` is true while one of
    their live-draw events still waits for names, so the phone polls quickly."""
    now = datetime.utcnow()
    clan_ids = [m.family_id for m in FamilyMember.query.filter_by(user_id=g.user.id).all()]
    events = Event.query.filter(Event.family_id.in_(clan_ids), Event.live_draw.is_(True),
                                Event.status.in_(("open", "matched"))).all() if clan_ids else []
    draws, watching = [], False
    for ev in events:
        joining = EventParticipant.query.filter_by(event_id=ev.id, user_id=g.user.id,
                                                   is_participating=True).first()
        if not joining:
            continue
        if ev.status == "open":
            watching = watching or ev.event_date >= now.date() - timedelta(days=1)
            continue
        if not ev.reveal_at or now > ev.reveal_at + timedelta(minutes=10):
            continue
        a = Assignment.query.filter_by(event_id=ev.id, giver_id=g.user.id).first()
        if a and not a.revealed_at:
            draws.append({"event_id": ev.id, "event_name": ev.name, "reveal_at": _ms(ev.reveal_at)})
    return jsonify({"server_now": _ms(now), "watching": watching or bool(draws), "draws": draws})
