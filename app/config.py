import os
from dotenv import load_dotenv

load_dotenv()


class Config:
    SECRET_KEY = os.getenv("SECRET_KEY", "dev-secret-change-me")
    JWT_SECRET = os.getenv("JWT_SECRET", "dev-jwt-change-me")
    OTP_PEPPER = os.getenv("OTP_PEPPER", "dev-pepper-change-me")

    # Falls back to a local SQLite file so you can run instantly;
    # set DATABASE_URL to your MySQL URL for real use.
    SQLALCHEMY_DATABASE_URI = os.getenv(
        "DATABASE_URL", "sqlite:///giftcircle_dev.db"
    )
    SQLALCHEMY_TRACK_MODIFICATIONS = False
    # The live MySQL closes connections that sit idle, and the next request on one failed
    # with "MySQL server has gone away" - the error people saw on a page's first load after
    # a quiet spell. Check each pooled connection before use and replace old ones early.
    SQLALCHEMY_ENGINE_OPTIONS = {"pool_pre_ping": True, "pool_recycle": 280}
    # Whole-request cap: photos are limited to 8MB (photo_service), with room so a 9MB photo still gets that friendly message.
    MAX_CONTENT_LENGTH = 12 * 1024 * 1024

    MAIL_SERVER = os.getenv("MAIL_SERVER", "")
    MAIL_PORT = int(os.getenv("MAIL_PORT", "465"))
    MAIL_USE_SSL = os.getenv("MAIL_USE_SSL", "true").lower() == "true"
    MAIL_USERNAME = os.getenv("MAIL_USERNAME", "")
    MAIL_PASSWORD = os.getenv("MAIL_PASSWORD", "")
    MAIL_DEFAULT_SENDER = os.getenv("MAIL_USERNAME", "no-reply@giftcircle.local")

    TWILIO_ACCOUNT_SID = os.getenv("TWILIO_ACCOUNT_SID", "")
    TWILIO_AUTH_TOKEN = os.getenv("TWILIO_AUTH_TOKEN", "")
    TWILIO_FROM_NUMBER = os.getenv("TWILIO_FROM_NUMBER", "")

    # Web Push (phone/computer notifications - services/push_service.py). Both keys are
    # base64url; leave them empty and nothing is pushed (the in-app bell still works).
    # On the live server they're in the .env file next to DATABASE_URL.
    VAPID_PUBLIC_KEY = os.getenv("VAPID_PUBLIC_KEY", "")
    VAPID_PRIVATE_KEY = os.getenv("VAPID_PRIVATE_KEY", "")
    VAPID_SUBJECT = os.getenv("VAPID_SUBJECT", "https://secretsanta.glad.codes")

    OTP_TTL_MINUTES = 10
    OTP_MAX_ATTEMPTS = 5
    OTP_REQUESTS_PER_WINDOW = 3       # per phone number
    OTP_WINDOW_MINUTES = 15
    # Long on purpose: older family members find being signed out the hardest part of the
    # app. "Sign Out Other Devices" / a new password still end every session at once.
    JWT_DAYS = 90

    # The bare domain (no scheme) the sign-in code SMS is bound to for WebOTP autofill
    # (see sms_service.py) - Android Chrome only auto-fills the code when the text ends
    # with "@<this domain> #<code>" and the page requesting it is served from that domain.
    SITE_DOMAIN = os.getenv("SITE_DOMAIN", "secretsanta.glad.codes")
