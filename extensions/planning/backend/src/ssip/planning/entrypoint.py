# Importing the API class triggers the @api decorator registration
from .api import PlanningAPI  # noqa: F401
from .page import register

register()
