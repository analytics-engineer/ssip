"""Standalone page /planning/ and its item in the Superset top menu.

Superset 6.1.0 has no extension point for pages (views.PAGE_LOCATION exists only in
unreleased master), so the page is a plain Flask-AppBuilder view registered from the
entrypoint. It serves an HTML shell that loads the extension's page.js bundle.
"""
import hashlib

from flask import Response
from flask_wtf.csrf import generate_csrf
from flask_appbuilder import BaseView, expose
from flask_appbuilder.security.decorators import has_access
from markupsafe import escape
from superset import security_manager

from .api import PERMISSION_VIEW

# Permissions on SsipPlanning besides "read", reported to the page
ACTION_PERMISSIONS = ("write", "approve", "close")

EXTENSION_ID = "ssip.planning"
ASSETS_URL = "/api/v1/extensions/ssip/planning"
PAGE_BUNDLE = "page.js"

HTML = """<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Планирование</title>
  <meta name="csrf-token" content="{csrf}">
  <meta name="permissions" content="{permissions}">
</head>
<body style="margin:0">
  <div id="root"></div>
  <script src="{src}"></script>
</body>
</html>"""


def _bundle_version() -> str:
    """Content hash of page.js, so the browser reloads it after a rebuild."""
    try:
        from superset.extensions.utils import get_extensions  # host internals

        content = get_extensions()[EXTENSION_ID].frontend.get(PAGE_BUNDLE, b"")
        return hashlib.md5(content).hexdigest()[:12]  # noqa: S324 (cache key only)
    except Exception:  # pylint: disable=broad-except
        return "0"


class PlanningView(BaseView):
    route_base = "/planning"
    default_view = "index"
    class_permission_name = PERMISSION_VIEW
    method_permission_name = {"index": "read"}

    @expose("/")
    @has_access
    def index(self) -> Response:
        src = f"{ASSETS_URL}/{PAGE_BUNDLE}?v={_bundle_version()}"
        # Permissions of the user on SsipPlanning: the page hides the buttons of the others
        # (the API checks them anyway)
        permissions = " ".join(
            p for p in ACTION_PERMISSIONS if security_manager.can_access(f"can_{p}", PERMISSION_VIEW)
        )
        html = HTML.format(
            src=escape(src), csrf=escape(generate_csrf()), permissions=escape(permissions)
        )
        return Response(html, mimetype="text/html")


def register() -> None:
    from superset import appbuilder

    appbuilder.add_view(
        PlanningView,
        "Планирование",
        href="/planning/",
        icon="fa-table",
        category="",
    )
