import random
from datetime import datetime, timedelta

from ..extensions import db
from ..models import Event, EventParticipant, Family, FamilyMember, Assignment
from .codenames import generate_codenames
from .notification_service import notify_many


class MatchingError(Exception):
    """Human-readable problem the admin can fix."""


def _ignores_households(event: Event):
    """Anyone can draw anyone: the event allows it, or the clan doesn't use households."""
    return event.allow_same_household or Family.query.get(event.family_id).skip_households


def validate_event(event: Event):
    """Returns list of (user_id, household_id) or raises MatchingError
    with plain-language messages."""
    if event.status not in ("open", "draft"):
        raise MatchingError("Names have already been drawn for this event.")

    parts = (EventParticipant.query
             .filter_by(event_id=event.id, is_participating=True).all())
    if len(parts) < 3:
        raise MatchingError("You need at least 3 people to draw names.")

    memberships = {
        m.user_id: m for m in FamilyMember.query.filter_by(
            family_id=event.family_id).all()
    }

    skip_households = Family.query.get(event.family_id).skip_households
    participants = []
    problems = []
    for p in parts:
        m = memberships.get(p.user_id)
        if m is None:
            problems.append(f"{p.user.display_name or p.user.full_name} is not in this family anymore.")
            continue
        if m.household_id is None and not skip_households:
            problems.append(f"Please put {p.user.display_name or p.user.full_name} in a household first.")
            continue
        participants.append((p.user_id, m.household_id))
    if problems:
        raise MatchingError(" ".join(problems))

    if not _ignores_households(event):
        counts = {}
        for _, h in participants:
            counts[h] = counts.get(h, 0) + 1
        n = len(participants)
        biggest = max(counts.values())
        if biggest > n // 2:
            raise MatchingError(
                "One household has more than half of the people, so a fair draw "
                "is not possible. Add more people, split the household, or allow "
                "matches within the same household.")
    return participants


def _random_matching(allowed, rng):
    """A random perfect matching: every giver gets one receiver from allowed[giver],
    every receiver is used once. Augmenting paths, so it finds one whenever one
    exists. Returns {giver: receiver} or None."""
    graph = {g: rng.sample(rs, len(rs)) for g, rs in allowed.items()}
    taken = {}   # receiver -> giver

    def place(giver, seen):
        for receiver in graph[giver]:
            if receiver in seen:
                continue
            seen.add(receiver)
            if receiver not in taken or place(taken[receiver], seen):
                taken[receiver] = giver
                return True
        return False

    order = list(graph)
    rng.shuffle(order)
    for giver in order:
        if not place(giver, set()):
            return None
    return {giver: receiver for receiver, giver in taken.items()}


def previous_pairs(event: Event):
    """(giver, receiver) pairs of the clan's OTHER events, newest first."""
    others = (Event.query.filter(Event.family_id == event.family_id, Event.id != event.id)
              .order_by(Event.id.desc()).all())
    return [{(a.giver_id, a.receiver_id) for a in Assignment.query.filter_by(event_id=o.id).all()}
            for o in others]


def solve(participants, allow_same_household=False, rng=None):
    """Constrained derangement via randomized block-shift.

    participants: list of (user_id, household_id).
    Returns dict giver_id -> receiver_id or raises MatchingError.

    Method: shuffle members within each household, place the LARGEST
    household first, shuffle the remaining households, lay everyone out
    in one line, then each person gives to the person `m` seats ahead
    (wrapping around), where m = size of the largest household.

    Why it's always valid when max household <= n/2:
    - No self-match: the shift m >= 1.
    - No same-household match: households sit in contiguous blocks, and
      every block has size <= m, so shifting by m always lands outside
      your own block (the wraparound lands inside the first/largest
      block, which the tail positions can never belong to when m <= n/2).
    Runs in O(n) — no backtracking, no pathological cases. It doesn't know about
    earlier events; solve_distinct() is what draws use.
    """
    rng = rng or random
    n = len(participants)
    if n < 3:
        raise MatchingError("You need at least 3 people to draw names.")

    if allow_same_household:
        order = [p[0] for p in participants]
        rng.shuffle(order)
        return {order[i]: order[(i + 1) % n] for i in range(n)}

    groups = {}
    for uid, hh in participants:
        groups.setdefault(hh, []).append(uid)
    for members in groups.values():
        rng.shuffle(members)

    blocks = sorted(groups.values(), key=len, reverse=True)
    m = len(blocks[0])
    if m > n // 2:
        raise MatchingError(
            "No valid way to draw names with the current households.")

    rest = blocks[1:]
    rng.shuffle(rest)
    order = blocks[0] + [uid for block in rest for uid in block]
    return {order[i]: order[(i + m) % n] for i in range(n)}


def solve_distinct(participants, allow_same_household=False, history=(), rng=None):
    """Draws names so that nobody gives to themselves or (unless allowed) to their
    own household, and - a different event means different pairs - nobody
    gets a giftee they already had in an earlier event.

    participants: list of (user_id, household_id); history: pair sets of earlier
    events, newest first. If the group is too small to avoid every earlier
    pairing, it avoids just the most recent event's, and as a last resort none.
    Returns (matches, repeated): {giver_id: receiver_id} and how many of those
    pairs did happen before. Raises MatchingError when no draw is possible."""
    rng = rng or random
    if len(participants) < 3:
        raise MatchingError("You need at least 3 people to draw names.")
    household = dict(participants)
    allowed = {g: [r for r in household
                   if r != g and (allow_same_household or household[r] != household[g])]
               for g in household}
    history = list(history)
    levels = [history] if history else []
    if len(history) > 1:
        levels.append(history[:1])
    levels.append([])
    for level in levels:
        banned = set().union(*level) if level else set()
        matches = _random_matching(
            {g: [r for r in rs if (g, r) not in banned] for g, rs in allowed.items()}, rng)
        if matches:
            everything = set().union(*history) if history else set()
            return matches, sum(1 for pair in matches.items() if pair in everything)
    raise MatchingError("No valid way to draw names with the current households.")


# Seconds from the clan admin's Draw Names to the moment every phone shows its giftee:
# ~5 to notice ("Get ready...") plus the 15-second countdown.
LIVE_DRAW_LEAD_SECONDS = 20


def generate_assignments(event: Event):
    """Validate, solve, persist in one transaction, notify. Idempotent-safe:
    DB unique constraints reject double inserts. Returns (people matched, how many
    of the pairs repeat an earlier event - 0 unless the group is too small)."""
    participants = validate_event(event)
    matches, repeated = solve_distinct(participants, _ignores_households(event), previous_pairs(event))

    try:
        for giver, receiver in matches.items():
            db.session.add(Assignment(event_id=event.id,
                                      giver_id=giver, receiver_id=receiver))
        if event.use_codenames:
            parts = EventParticipant.query.filter_by(
                event_id=event.id, is_participating=True).all()
            names = generate_codenames(len(parts))
            for p, name in zip(parts, names):
                p.codename = name
        event.status = "matched"
        event.matched_at = datetime.utcnow()
        # Live draw: every phone counts down to the same moment (a few seconds to notice,
        # then the 15-second countdown) - see GET /live-draw.
        event.reveal_at = (event.matched_at + timedelta(seconds=LIVE_DRAW_LEAD_SECONDS)
                           if event.live_draw else None)
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    notify_many(list(matches), "assignment",
                "Names are being drawn now! 🎁" if event.live_draw else "Names have been drawn! 🎁",
                f"Open the app to count down together for {event.name}." if event.live_draw
                else f"Tap to see who you're giving a gift to for {event.name}.",
                link_path=f"/events/{event.id}/my-person", family_id=event.family_id, event_id=event.id)
    return len(matches), repeated
