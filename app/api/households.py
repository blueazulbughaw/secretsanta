from flask import Blueprint, request, jsonify

from ..extensions import db
from ..models import Family, Household, FamilyMember
from ..utils import clean_text, json_body
from ..middleware.auth import require_auth, require_family_member, require_family_admin

bp = Blueprint("households", __name__)

HOUSEHOLD_NAME_MAX = 120


@bp.get("/families/<int:family_id>/households")
@require_auth
def list_households(family_id):
    _, err = require_family_member(family_id)
    if err:
        return err
    hs = Household.query.filter_by(family_id=family_id).all()
    return jsonify([{"id": h.id, "name": h.name} for h in hs])


@bp.post("/families/<int:family_id>/households")
@require_auth
def create_household(family_id):
    _, err = require_family_admin(family_id)
    if err:
        return err
    if Family.query.get(family_id).skip_households:
        return jsonify({"error": "This clan doesn't use households."}), 400
    name = clean_text(json_body().get("name"), HOUSEHOLD_NAME_MAX, "Household name")
    if not name:
        return jsonify({"error": "Please give the household a name."}), 400
    if Household.query.filter(Household.family_id == family_id,
                              db.func.lower(Household.name) == name.lower()).first():
        return jsonify({"error": "That household name is already used."}), 400
    h = Household(family_id=family_id, name=name)
    db.session.add(h)
    db.session.commit()
    return jsonify({"ok": True, "household": {"id": h.id, "name": h.name}}), 201


@bp.patch("/households/<int:household_id>")
@require_auth
def update_household(household_id):
    h = Household.query.get_or_404(household_id)
    _, err = require_family_admin(h.family_id)
    if err:
        return err
    name = clean_text(json_body().get("name"), HOUSEHOLD_NAME_MAX, "Household name")
    if not name:
        return jsonify({"error": "Please give the household a name."}), 400
    existing = Household.query.filter(Household.family_id == h.family_id,
                                      db.func.lower(Household.name) == name.lower()).first()
    if existing and existing.id != h.id:
        return jsonify({"error": "That household name is already used."}), 400
    h.name = name
    db.session.commit()
    return jsonify({"ok": True, "household": {"id": h.id, "name": h.name}})


@bp.delete("/households/<int:household_id>")
@require_auth
def delete_household(household_id):
    h = Household.query.get_or_404(household_id)
    _, err = require_family_admin(h.family_id)
    if err:
        return err
    assigned = FamilyMember.query.filter_by(household_id=h.id).count()
    if assigned:
        return jsonify({"error": f"Can't remove — {assigned} "
                        f"{'person is' if assigned == 1 else 'people are'} still assigned to this group. "
                        "Move them to another group first."}), 400
    db.session.delete(h)
    db.session.commit()
    return jsonify({"ok": True})
