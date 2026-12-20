# Importing the API class triggers the @api decorator registration
from .plan.api import PlanningAPI  # noqa: F401
from .plan.page import register as register_plan
from .flexrep.page import register as register_flexrep

# Order of the items in the top menu
register_plan()
register_flexrep()
