# Copy this file to secret_settings.py (same directory) on each deployment.
# NEVER COMMIT secret_settings.py to the repository!
# settings.py imports everything here last, so these values override it.
# Local development needs no secret_settings.py at all.

DEBUG = False

# A long random value, unique per deployment:
#   python3 -c "import secrets; print(secrets.token_urlsafe(50))"
SECRET_KEY = ""

ALLOWED_HOSTS = ["example.com"]  # use your actual domain

# Required behind the Apache TLS proxy (deploy/apache-vhost-example.conf).
# WARNING Modifying this setting can compromise your site's security. Only keep
# SECURE_PROXY_SSL_HEADER if ALL of the following are true:
# * Django is reachable only through the proxy (the Quadlet publishes the port
#   on 127.0.0.1 only).
# * The proxy discards any X-Forwarded-Proto header sent by clients.
# * The proxy sets X-Forwarded-Proto itself, only for requests that came in
#   over HTTPS.
# The example vhost satisfies these with `RequestHeader set X-Forwarded-Proto
# "https"` inside the *:443 VirtualHost, which replaces any client copy.
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
CSRF_TRUSTED_ORIGINS = ["https://example.com"]
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True

TIME_ZONE = "America/Denver"
