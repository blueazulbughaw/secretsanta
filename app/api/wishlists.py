import json
import re
from datetime import date, datetime
from decimal import Decimal

from flask import Blueprint, request, jsonify, g

from ..extensions import db
from ..models import Event, WishlistItem, Assignment, User, EventParticipant, FamilyMember, Family, GiftCardAttempt
from ..middleware.auth import require_auth, require_family_member, require_family_admin, archived_error, require_event_access
from ..services.notification_service import notify, notify_many
from ..services.photo_service import save_photo, remove_photo
from ..utils import normalize_link_url, parse_amount, clean_text, json_body, parse_bool, InputError

bp = Blueprint("wishlists", __name__)


ITEM_NAME_MAX, DESCRIPTION_MAX = 200, 1000


def _form_or_json():
    """Gift forms come as multipart (with a photo) or plain JSON."""
    return request.form if request.form else json_body()


def _item_name(data):
    name = clean_text(data.get("item_name"), ITEM_NAME_MAX, "The gift's name")
    if not name:
        raise InputError("Please type what the gift is.")
    return name


BUNDLE_MAX_EXTRA = 9   # the gift itself + up to 9 more things = 10 in a bundle
BAD_BUNDLE = "Something went wrong with the bundle. Please try again."


def _bundle(data, keepable=()):
    """The other things bundled up with this gift (`bundle`: a JSON list of {item_name,
    description, link_url, price_estimate, keep_photo}, as text in a multipart form; a
    thing's new photo comes as the file `part_photo_<n>`). `keep_photo` may only name a
    photo this gift's bundle already has (`keepable`). Returns the parts, each with a
    pending `_file`, or [] when it isn't a bundle. Nothing is saved yet."""
    raw = data.get("bundle")
    if raw is None or raw == "" or raw == []:
        return []
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            raise InputError(BAD_BUNDLE)
    if not isinstance(raw, list):
        raise InputError(BAD_BUNDLE)
    parts = []
    for n, p in enumerate(raw):
        if not isinstance(p, dict):
            raise InputError(BAD_BUNDLE)
        name = clean_text(p.get("item_name"), ITEM_NAME_MAX, "A bundled thing's name")
        description = clean_text(p.get("description"), DESCRIPTION_MAX, "The notes", multiline=True)
        link_url = normalize_link_url(p.get("link_url")) or None
        price = parse_amount(p.get("price_estimate"), "price")
        f = request.files.get(f"part_photo_{n}")
        f = f if f and f.filename else None
        keep = p.get("keep_photo")
        keep = keep.removeprefix("/static/") if isinstance(keep, str) else None
        keep = keep if keep in keepable else None
        if not (name or description or link_url or price is not None or f or keep):
            continue  # left empty
        if not name:
            raise InputError("Please type what each bundled thing is.")
        parts.append({"name": name, "description": description or None, "link_url": link_url,
                      "price": str(price) if price is not None else None,
                      "photo_path": keep, "_file": f})
    if len(parts) > BUNDLE_MAX_EXTRA:
        raise InputError(f"A bundle can have up to {BUNDLE_MAX_EXTRA + 1} things.")
    return parts


def _bundle_words(parts):
    return [w for p in parts for w in (p["name"], p.get("description"), p.get("link_url"))]


def _save_bundle_photos(parts):
    """Stores the bundled things' new photos. Returns the JSON to keep, or raises
    ValueError (after removing what it already saved)."""
    saved = []
    try:
        for p in parts:
            f = p.pop("_file", None)
            if f:
                p["photo_path"] = save_photo(f, "wishlist")
                saved.append(p["photo_path"])
    except ValueError:
        for path in saved:
            remove_photo(path)
        raise
    return json.dumps(parts) if parts else None


def _uploaded_photo():
    photo = request.files.get("photo")
    return photo if photo and photo.filename else None


# "gift card", "giftcard", "Gift-Cards", "gift certificate", "e-gift voucher", a link to
# amazon.com/gift-cards/... - anything that reads as a gift card.
GIFT_CARD_RE = re.compile(r"gift[\s_-]*(?:cards?|certificates?|vouchers?)", re.I)
NO_GIFT_CARDS = ("Your clan admin has asked for no gift cards, so this one can't go on your list. "
                 "Please pick a different gift.")


def _refuse_gift_card(ev, fields):
    """With the clan's gift-card switch off, refuses a gift whose name, notes or link
    mention a gift card, and tells the clan admins who tried and exactly what they typed.
    Returns the response to send, or None."""
    if Family.query.get(ev.family_id).allow_gift_cards:
        return None
    if not any(GIFT_CARD_RE.search(f or "") for f in fields):
        return None
    who = g.user.display_name or g.user.full_name or g.user.username
    typed = " / ".join(f'"{f}"' for f in fields if f)
    body = f"For {ev.name}, they typed: {typed}"
    if len(body) > 500:
        body = body[:497] + "..."
    db.session.add(GiftCardAttempt(event_id=ev.id, user_id=g.user.id,
                                   typed=typed if len(typed) <= 500 else typed[:497] + "..."))
    db.session.commit()
    admins = [m.user_id for m in FamilyMember.query.filter_by(family_id=ev.family_id, role="admin").all()
              if m.user_id != g.user.id]
    notify_many(admins, "gift_card", f"{who} tried to add a gift card", body,
                link_path=f"/events/{ev.id}", family_id=ev.family_id, event_id=ev.id)
    return jsonify({"error": NO_GIFT_CARDS, "gift_card": True}), 400


def _deadline_passed(ev):
    return ev.wishlist_deadline is not None and date.today() > ev.wishlist_deadline


def _list_frozen(ev, owner_id):
    """Why the owner can no longer change (edit, delete or reorder) the gifts already on
    their list, or None. Two reasons: the clan admin's wishlist deadline has passed, or
    their own Secret Santa has marked one of their gifts bought - from then on the list
    holds still, so nothing they change can undo what their Secret Santa already got.
    (They learn their Secret Santa has started shopping, never which gift.) Before that,
    a gift bought by someone else can still be changed - that buyer is told instead."""
    if _deadline_passed(ev):
        return (f"The last day to change your wishlist was "
                f"{ev.wishlist_deadline.strftime('%B')} {ev.wishlist_deadline.day}, so it can't be changed anymore.")
    santa = Assignment.query.filter_by(event_id=ev.id, receiver_id=owner_id).first()
    if santa and WishlistItem.query.filter_by(event_id=ev.id, user_id=owner_id, is_purchased=True,
                                              purchased_by=santa.giver_id).first():
        return ("Your Secret Santa has started shopping, so the gifts on your list can't be "
                "changed anymore. You can still add new gift ideas.")
    return None


def _my_giftee(event_id):
    cache = g.setdefault("_giftee_by_event", {})
    if event_id not in cache:
        a = Assignment.query.filter_by(event_id=event_id, giver_id=g.user.id).first()
        cache[event_id] = a.receiver_id if a else None
    return cache[event_id]


def _item_dict(item, include_purchase):
    """Like item.to_dict(), plus (when purchase info is included) whether the
    current viewer is the one who bought it - only the buyer can undo a
    purchase, everyone else just sees that it's already been claimed - and, for the
    owner's Secret Santa, whether someone else bought it as an extra gift."""
    d = item.to_dict(include_purchase=include_purchase)
    if include_purchase:
        d["bought_by_me"] = item.purchased_by == g.user.id
        d["extra_gift"] = (item.is_purchased and item.purchased_by != g.user.id
                           and _my_giftee(item.event_id) == item.user_id)
    return d


def _visible_owners(ev, member, admin_sees_all):
    """Whose wishlists the caller may see and buy from in this event, or None for
    everyone's. With the clan's "everyone sees every wishlist" switch off, everyone -
    clan admins included - gets only their own and their giftee's on Clan & Wishlists
    (none of anyone else's before the draw). `admin_sees_all` is for the admin-only
    View Everyone's Wishlists, where a clan admin can still buy from any list."""
    if (admin_sees_all and member.role == "admin") or Family.query.get(ev.family_id).open_wishlists:
        return None
    a = Assignment.query.filter_by(event_id=ev.id, giver_id=g.user.id).first()
    return {g.user.id} | ({a.receiver_id} if a else set())


@bp.get("/events/<int:event_id>/wishlists/mine")
@require_auth
def my_wishlist(event_id):
    ev = Event.query.get_or_404(event_id)
    _, err = require_event_access(ev)
    if err:
        return err
    items = (WishlistItem.query.filter_by(event_id=ev.id, user_id=g.user.id)
             .order_by(WishlistItem.priority, WishlistItem.id).all())
    # Owner NEVER sees purchase status.
    return jsonify({"items": [i.to_dict(include_purchase=False) for i in items],
                    "limit": ev.wishlist_limit, "archived": ev.status == "completed",
                    "deadline": ev.wishlist_deadline.isoformat() if ev.wishlist_deadline else None,
                    "deadline_passed": _deadline_passed(ev),
                    "frozen": _list_frozen(ev, g.user.id),
                    "budget_amount": float(ev.budget_amount) if ev.budget_amount else None,
                    "currency": ev.budget_currency or "USD",
                    "sales_tax_rate": float(ev.sales_tax_rate if ev.sales_tax_rate is not None else 7.25),
                    "gift_cards_allowed": Family.query.get(ev.family_id).allow_gift_cards})


@bp.post("/events/<int:event_id>/wishlists")
@require_auth
def add_item(event_id):
    ev = Event.query.get_or_404(event_id)
    _, err = require_event_access(ev)
    if err:
        return err
    err = archived_error(ev)
    if err:
        return err
    if _deadline_passed(ev):
        return jsonify({"error": f"The last day to add gifts was {ev.wishlist_deadline:%B} "
                                 f"{ev.wishlist_deadline.day}. Please ask your clan admin "
                                 "if you still need to add something."}), 400
    count = WishlistItem.query.filter_by(event_id=ev.id, user_id=g.user.id).count()
    if count >= ev.wishlist_limit:
        return jsonify({"error": f"Your list is full ({ev.wishlist_limit} gifts). "
                                 "Remove one to add another."}), 400
    data = _form_or_json()
    photo = _uploaded_photo()
    name = _item_name(data)
    description = clean_text(data.get("description"), DESCRIPTION_MAX, "The description", multiline=True)
    link_url = normalize_link_url(data.get("link_url")) or None
    price = parse_amount(data.get("price_estimate"), "price")
    parts = _bundle(data)
    refused = _refuse_gift_card(ev, [name, description, link_url] + _bundle_words(parts))
    if refused:
        return refused

    photo_path = None
    try:
        if photo:
            photo_path = save_photo(photo, "wishlist")
        bundle_json = _save_bundle_photos(parts)
    except ValueError as e:
        remove_photo(photo_path)
        return jsonify({"error": str(e)}), 400

    # New gifts go to the bottom of the list; the owner reorders by dragging, and
    # the order is the priority everyone sees.
    last = (db.session.query(db.func.max(WishlistItem.priority))
            .filter_by(event_id=ev.id, user_id=g.user.id).scalar() or 0)
    item = WishlistItem(
        event_id=ev.id, user_id=g.user.id, item_name=name,
        description=description or None,
        link_url=link_url,
        price_estimate=price,
        bundle_parts=bundle_json,
        priority=last + 1,
        photo_path=photo_path,
    )
    db.session.add(item)
    db.session.commit()
    # Nudge their Secret Santa if names are drawn
    giver = Assignment.query.filter_by(event_id=ev.id, receiver_id=g.user.id).first()
    if giver:
        # Their profile shows the wishlist; with codenames on it would name them, so
        # those events go to the reveal page (which shows the codename) instead.
        link = f"/events/{ev.id}/my-person" if ev.use_codenames else f"/events/{ev.id}/clan/{g.user.id}"
        who = g.user.display_name or g.user.full_name
        if ev.use_codenames:
            mine = EventParticipant.query.filter_by(event_id=ev.id, user_id=g.user.id).first()
            who = (mine.codename if mine and mine.codename else "someone")
        notify(giver.giver_id, "wishlist", f"Your giftee {who} added a gift idea",
               "Take a look at their updated wishlist.", link_path=link,
               family_id=ev.family_id, event_id=ev.id)
    return jsonify({"ok": True, "item": item.to_dict()}), 201


@bp.put("/events/<int:event_id>/wishlists/order")
@require_auth
def reorder_wishlist(event_id):
    """Sets the priority of the caller's gifts from the order of `item_ids`
    (first = most wanted). Must list every one of their gifts for this event."""
    ev = Event.query.get_or_404(event_id)
    _, err = require_event_access(ev)
    if err:
        return err
    err = archived_error(ev)
    if err:
        return err
    frozen = _list_frozen(ev, g.user.id)
    if frozen:
        return jsonify({"error": frozen}), 403
    items = {i.id: i for i in WishlistItem.query.filter_by(event_id=ev.id, user_id=g.user.id).all()}
    ids = json_body().get("item_ids")
    if (not isinstance(ids, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids)
            or len(ids) != len(set(ids)) or set(ids) != set(items)):
        return jsonify({"error": "That list doesn't match your gifts. Please refresh and try again."}), 400
    for position, item_id in enumerate(ids, start=1):
        items[item_id].priority = position
    db.session.commit()
    return jsonify({"ok": True})


def _tell_buyer(item, ev, what, body):
    """The owner can still edit or delete a gift someone already bought - refusing would
    tell them it was bought and spoil the surprise - so the buyer is told instead."""
    if not item.is_purchased or not item.purchased_by:
        return
    owner = db.session.get(User, item.user_id)
    who = (owner.display_name or owner.full_name or owner.username) if owner else "Someone"
    link = f"/events/{ev.id}/clan/{item.user_id}"
    if ev.use_codenames:  # a real name or their profile would give the codename away
        mine = EventParticipant.query.filter_by(event_id=ev.id, user_id=item.user_id).first()
        who = mine.codename if mine and mine.codename else "Someone"
        is_giver = Assignment.query.filter_by(event_id=ev.id, giver_id=item.purchased_by,
                                              receiver_id=item.user_id).first()
        link = f"/events/{ev.id}/my-person" if is_giver else f"/events/{ev.id}"
    notify(item.purchased_by, "wishlist", f"{who} {what}"[:200], body[:500],
           link_path=link, family_id=ev.family_id, event_id=ev.id)


@bp.patch("/wishlists/<int:item_id>")
@require_auth
def edit_item(item_id):
    item = WishlistItem.query.get_or_404(item_id)
    if item.user_id != g.user.id:
        return jsonify({"error": "You can only edit your own list."}), 403
    ev = Event.query.get(item.event_id)
    err = archived_error(ev)
    if err:
        return err
    frozen = _list_frozen(ev, g.user.id)
    if frozen:
        return jsonify({"error": frozen}), 403
    data = _form_or_json()
    photo = _uploaded_photo()
    name = _item_name(data) if "item_name" in data else item.item_name
    description = item.description
    if "description" in data:
        description = clean_text(data.get("description"), DESCRIPTION_MAX, "The description",
                                 multiline=True) or None
    link_url = normalize_link_url(data.get("link_url")) or None if "link_url" in data else item.link_url
    price = parse_amount(data.get("price_estimate"), "price") if "price_estimate" in data else item.price_estimate
    old_parts = item.raw_parts()
    old_part_photos = {p.get("photo_path") for p in old_parts if p.get("photo_path")}
    parts = _bundle(data, keepable=old_part_photos) if "bundle" in data else None
    words = _bundle_words(parts) if parts is not None else _bundle_words(
        [{"name": p.get("name"), "description": p.get("description"), "link_url": p.get("link_url")} for p in old_parts])
    refused = _refuse_gift_card(ev, [name, description, link_url] + words)
    if refused:
        return refused
    old_photos = []
    new_photo = None
    bundle_json = item.bundle_parts
    try:
        if photo:
            new_photo = save_photo(photo, "wishlist")
        if parts is not None:
            bundle_json = _save_bundle_photos(parts)
    except ValueError as e:
        remove_photo(new_photo)
        return jsonify({"error": str(e)}), 400
    if new_photo:
        old_photos.append(item.photo_path)
        item.photo_path = new_photo
    if parts is not None:  # bundled things' photos that were replaced or removed
        kept = {p.get("photo_path") for p in parts}
        old_photos += [x for x in old_part_photos if x not in kept]
    before = item.item_name
    changed = (name, description, link_url, price, bundle_json) != (
        item.item_name, item.description, item.link_url, item.price_estimate, item.bundle_parts) or photo
    item.item_name, item.description, item.link_url, item.price_estimate = name, description, link_url, price
    item.bundle_parts = bundle_json
    db.session.commit()
    if changed:
        _tell_buyer(item, ev, f"changed a gift you bought: \"{before}\"",
                    f"It now says: \"{name}\"" + (f" - {description}" if description else "")
                    + ". Take a look in case you need to change what you got.")
    for old in old_photos:  # replaced or removed - drop the files so uploads don't pile up
        remove_photo(old)
    return jsonify({"ok": True, "item": item.to_dict()})


@bp.delete("/wishlists/<int:item_id>")
@require_auth
def delete_item(item_id):
    item = WishlistItem.query.get_or_404(item_id)
    if item.user_id != g.user.id:
        return jsonify({"error": "You can only edit your own list."}), 403
    ev = Event.query.get(item.event_id)
    err = archived_error(ev)
    if err:
        return err
    frozen = _list_frozen(ev, g.user.id)
    if frozen:
        return jsonify({"error": frozen}), 403
    _tell_buyer(item, ev, f"removed a gift you bought: \"{item.item_name}\"",
                "It's no longer on their wishlist. You may want to check with the family.")
    photos = item.photo_paths()
    db.session.delete(item)
    db.session.commit()
    for photo in photos:
        remove_photo(photo)
    return jsonify({"ok": True})


@bp.post("/wishlists/<int:item_id>/purchase")
@require_auth
def mark_purchased(item_id):
    item = WishlistItem.query.get_or_404(item_id)
    ev = Event.query.get_or_404(item.event_id)
    m, err = require_event_access(ev)
    if err:
        return err
    err = archived_error(ev)
    if err:
        return err
    if item.user_id == g.user.id:
        return jsonify({"error": "You can't mark your own wishlist."}), 403
    visible = _visible_owners(ev, m, admin_sees_all=True)
    if visible is not None and item.user_id not in visible:
        return jsonify({"error": "In this clan you can only buy from your giftee's wishlist."}), 403
    # `purchased` says which state the caller wants, so a repeat (double-tap, two tabs)
    # is a no-op rather than flipping it back. No body = toggle, for older cached pages.
    data = json_body()
    want = parse_bool(data["purchased"], "Bought") if "purchased" in data else not item.is_purchased
    if want == item.is_purchased and (not want or item.purchased_by == g.user.id):
        return jsonify({"ok": True, "is_purchased": item.is_purchased})
    if item.is_purchased and item.purchased_by != g.user.id:
        if want:
            return jsonify({"error": "Someone else already bought this one."}), 409
        return jsonify({"error": "Only the person who bought this can undo it."}), 403
    item.is_purchased = want
    item.purchased_by = g.user.id if want else None
    item.purchased_at = datetime.utcnow() if want else None
    db.session.commit()
    return jsonify({"ok": True, "is_purchased": item.is_purchased})


@bp.get("/events/<int:event_id>/wishlists/clan")
@require_auth
def clan_wishlists(event_id):
    """Every participating member's wishlist, for the whole family - not just
    the assigned Secret Santa. Purchase status is visible for everyone's
    items except your own, so the clan can coordinate on gifts beyond just
    the one drawn assignment. Owners still never see their own status.
    When the clan admin has turned that off (Family.open_wishlists), everyone is
    still listed, but other people's entries come with no items and
    `wishlist_hidden` - only your giftee's list is shown (see _visible_owners)."""
    ev = Event.query.get_or_404(event_id)
    member, err = require_event_access(ev)
    if err:
        return err
    visible = _visible_owners(ev, member, admin_sees_all=False)
    parts = EventParticipant.query.filter_by(event_id=ev.id, is_participating=True).all()
    households = {m.user_id: (m.household.name if m.household else "")
                  for m in FamilyMember.query.filter_by(family_id=ev.family_id).all()}
    out = []
    for p in parts:
        if visible is not None and p.user_id not in visible:
            out.append({"user": p.user.clan_dict(), "household_name": households.get(p.user_id, ""),
                        "items": [], "wishlist_hidden": True})
            continue
        items = (WishlistItem.query.filter_by(event_id=ev.id, user_id=p.user_id)
                 .order_by(WishlistItem.priority, WishlistItem.id).all())
        out.append({"user": p.user.clan_dict(), "household_name": households.get(p.user_id, ""),
                    "items": [_item_dict(i, p.user_id != g.user.id) for i in items]})
    return jsonify(out)


@bp.get("/events/<int:event_id>/wishlists")
@require_auth
def all_wishlists(event_id):
    """Admin: every participant's wishlist. Purchase status visible the same
    way as My Clan (everyone except the item's own owner) so admins can also
    buy/coordinate gifts from here, not just view the lists."""
    ev = Event.query.get_or_404(event_id)
    _, err = require_family_admin(ev.family_id)
    if err:
        return err
    parts = EventParticipant.query.filter_by(event_id=ev.id, is_participating=True).all()
    households = {m.user_id: (m.household.name if m.household else "")
                  for m in FamilyMember.query.filter_by(family_id=ev.family_id).all()}
    out = []
    for p in parts:
        items = (WishlistItem.query.filter_by(event_id=ev.id, user_id=p.user_id)
                 .order_by(WishlistItem.priority, WishlistItem.id).all())
        out.append({"user": p.user.clan_dict(), "household_name": households.get(p.user_id, ""),
                    "items": [_item_dict(i, p.user_id != g.user.id) for i in items]})
    return jsonify(out)
