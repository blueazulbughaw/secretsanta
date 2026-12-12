import logging

from flask import current_app
from twilio.rest import Client

logger = logging.getLogger(__name__)


class SmsSendError(Exception):
    """Raised when an SMS fails to send so callers can surface a
    plain-language error instead of a false 'ok'."""


def can_text() -> bool:
    """Whether a sign-in code would actually reach a phone. Without Twilio settings the
    code is only printed to the log - fine on a developer's machine (debug/testing), but on
    the live site the sign-in page must not offer "Text Me a Sign-In Code" then, or people
    would wait for a text that never comes (GET /auth/options)."""
    cfg = current_app.config
    configured = bool(cfg.get("TWILIO_ACCOUNT_SID") and cfg.get("TWILIO_AUTH_TOKEN")
                      and cfg.get("TWILIO_FROM_NUMBER"))
    return configured or current_app.debug or current_app.testing


def send_otp_sms(to_phone_e164: str, code: str):
    """Sends the sign-in code by text. In dev (no Twilio config), prints
    to console so you can test without a Twilio account."""
    sid = current_app.config.get("TWILIO_ACCOUNT_SID")
    token = current_app.config.get("TWILIO_AUTH_TOKEN")
    from_number = current_app.config.get("TWILIO_FROM_NUMBER")
    if not (sid and token and from_number):
        print(f"\n=== Secret Santa sign-in code for {to_phone_e164}: {code} ===\n")
        if not current_app.debug:
            logger.warning(
                "TWILIO_* is not configured; OTP code for %s was only "
                "printed to the app log, not texted.", to_phone_e164
            )
        return
    # The trailing "@domain #code" line is the WebOTP binding format: Android Chrome
    # auto-fills the code field from it (see startOtpAutofill() in app.js) when the page
    # requesting it is served from that exact domain. Invisible in practice - a human
    # reads the sentence above it and has no reason to look past it.
    domain = current_app.config.get("SITE_DOMAIN") or "secretsanta.glad.codes"
    body = (
        f"Genri Labs: Your verification code is {code}. This code expires in 10 minutes. "
        f"Do not share this code with anyone.\n@{domain} #{code}"
    )
    # Never log the code itself: anyone who can read the log could sign in as that person.
    logger.info("Sign-in code text queued via Twilio for %s", to_phone_e164)
    try:
        Client(sid, token).messages.create(to=to_phone_e164, from_=from_number, body=body)
    except Exception:
        logger.exception("Failed to send OTP SMS to %s", to_phone_e164)
        raise SmsSendError(
            "We couldn't send the sign-in text right now. Please try again in a moment."
        )
