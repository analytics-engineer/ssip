"""Standalone page /flexrep/ ("Гибкий отчет") and its item in the Superset top menu."""
from flask import Response
from flask_appbuilder import BaseView, expose
from flask_appbuilder.security.decorators import has_access
from markupsafe import escape

from ..bundle import bundle_url
from ..plan.api import PERMISSION_VIEW

PAGE_BUNDLE = "flexrep.js"

HTML = """<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Гибкий отчет</title>
</head>
<body style="margin:0">
  <div id="root"></div>
  <script src="{src}"></script>
</body>
</html>"""


class FlexReportView(BaseView):
    route_base = "/flexrep"
    default_view = "index"
    class_permission_name = PERMISSION_VIEW
    method_permission_name = {"index": "read"}

    @expose("/")
    @has_access
    def index(self) -> Response:
        return Response(HTML.format(src=escape(bundle_url(PAGE_BUNDLE))), mimetype="text/html")


def register() -> None:
    from superset import appbuilder

    appbuilder.add_view(
        FlexReportView,
        "Гибкий отчет",
        href="/flexrep/",
        icon="fa-table",
        category="",
    )
