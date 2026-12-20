"""Standalone page /planning/ and its item in the Superset top menu.

Superset 6.1.0 has no extension point for pages (views.PAGE_LOCATION exists only in
unreleased master), so the page is a plain Flask-AppBuilder view registered from the
entrypoint. It serves an HTML shell that loads the extension's page.js bundle.
"""
from flask import Response
from flask_wtf.csrf import generate_csrf
from flask_appbuilder import BaseView, expose
from flask_appbuilder.security.decorators import has_access
from markupsafe import escape
from superset import security_manager

from ..bundle import bundle_url
from .api import PERMISSION_VIEW

# Permissions on SsipPlanning besides "read", reported to the page
ACTION_PERMISSIONS = ("write", "approve", "close")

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


class PlanningView(BaseView):
    route_base = "/planning"
    default_view = "index"
    class_permission_name = PERMISSION_VIEW
    method_permission_name = {"index": "read"}

    @expose("/")
    @has_access
    def index(self) -> Response:
        src = bundle_url(PAGE_BUNDLE)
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
