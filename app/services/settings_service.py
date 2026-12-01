"""App-wide switches (AppSetting rows) and who may sign in with a texted code."""
from ..extensions import db
from ..models import AppSetting, Family, FamilyMember

PHONE_LOGIN = "phone_login"


def get_flag(key, default=True):
    row = db.session.get(AppSetting, key)
    return default if row is None else row.value == "1"


def set_flag(key, on):
    row = db.session.get(AppSetting, key)
    if row is None:
        row = AppSetting(key=key, value="1" if on else "0")
        db.session.add(row)
    else:
        row.value = "1" if on else "0"
    db.session.commit()


def phone_login_on():
    """The app admin's switch on All Clans: off = nobody signs in with a texted code."""
    return get_flag(PHONE_LOGIN)


def phone_login_allowed(user):
    """The app's switch is on and (when they're in any clan) at least one of their clans
    lets members sign in with a texted code (Clan rules on Manage My Clan)."""
    if not phone_login_on():
        return False
    flags = [f.allow_phone_login for f in Family.query.join(
        FamilyMember, FamilyMember.family_id == Family.id).filter(FamilyMember.user_id == user.id)]
    return not flags or any(flags)
