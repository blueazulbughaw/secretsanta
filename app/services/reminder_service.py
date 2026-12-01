"""The once-a-day wishlist nudges, run by cron on the live server (`flask send-reminders`,
see ARCHITECTURE.md). For every event with a wishlist deadline that hasn't passed yet:

- each person joining it whose wishlist is still empty gets "please add to your wishlist"
  (bell + phone notification), and
- the clan admins get one note listing who that still is.

Yesterday's copy of each is removed first, so the bell holds one current reminder
instead of a pile of them."""
from datetime import date

from ..extensions import db
from ..models import Event, EventParticipant, FamilyMember, Notification, WishlistItem
from .notification_service import notify_many

MEMBER_TYPE, ADMIN_TYPE = "wishlist_reminder", "wishlist_report"


def _when(deadline, today):
    if deadline == today:
        return "today"
    return f"{deadline:%A, %B} {deadline.day}"


def _clear_old(type_, event_id, user_ids):
    if user_ids:
        Notification.query.filter(Notification.type == type_, Notification.event_id == event_id,
                                  Notification.user_id.in_(user_ids)).delete(synchronize_session=False)


def send_daily_reminders(today=None):
    """Returns how many people were reminded and how many admin lists were sent."""
    today = today or date.today()
    events = Event.query.filter(Event.wishlist_deadline.isnot(None), Event.wishlist_deadline >= today,
                                Event.status != "completed").all()
    reminded = reports = 0
    for ev in events:
        joining = [p.user for p in EventParticipant.query.filter_by(event_id=ev.id, is_participating=True)]
        have_gifts = {uid for (uid,) in db.session.query(WishlistItem.user_id).filter_by(event_id=ev.id).distinct()}
        empty = sorted((u for u in joining if u.id not in have_gifts),
                       key=lambda u: (u.display_name or u.full_name).lower())
        admins = [m.user_id for m in FamilyMember.query.filter_by(family_id=ev.family_id, role="admin")]
        _clear_old(MEMBER_TYPE, ev.id, [u.id for u in joining])
        _clear_old(ADMIN_TYPE, ev.id, admins)
        db.session.commit()
        if not empty:
            continue
        when = _when(ev.wishlist_deadline, today)
        notify_many([u.id for u in empty], MEMBER_TYPE, f"Please add to your wishlist for {ev.name}",
                    f"Your wishlist is still empty. The last day to add gifts is {when}.",
                    link_path=f"/events/{ev.id}/wishlist", family_id=ev.family_id, event_id=ev.id)
        names = ", ".join(u.display_name or u.full_name for u in empty)
        body = f"Still empty (last day {when}): {names}"
        if len(body) > 500:
            body = body[:497] + "..."
        count = f"{len(empty)} {'person has' if len(empty) == 1 else 'people have'}"
        notify_many(admins, ADMIN_TYPE, f"{count} no wishlist yet for {ev.name}", body,
                    link_path=f"/events/{ev.id}", family_id=ev.family_id, event_id=ev.id)
        reminded += len(empty)
        reports += 1
    return reminded, reports
