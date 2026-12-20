"""Superset roles of the planning page, and demo users to try them.

Roles add up in Superset, so a user can hold several (the director: approver + period admin).
Each role has only the permissions of the planning page: users see nothing else in Superset.

Run in the Superset container (idempotent: the roles get exactly these permissions):

    docker compose exec superset superset shell
    >>> from ssip.planning.roles import sync_roles, create_demo_users
    >>> sync_roles(); create_demo_users()
"""
from superset import db, security_manager as sm

from .plan.api import PERMISSION_VIEW

# Page menu item, see plan/page.py register()
MENU = "Планирование"

# role -> permissions on SsipPlanning besides "read" (every role can open the page)
ROLES = {
    "Planning Planner": ("write",),  # enters plan values, notes and comments, submits
    "Planning Approver": ("approve",),  # approves, rejects, puts back to work; comments
    "Planning Period Admin": ("close",),  # opens and closes periods for input
}

# login -> (first name, last name, roles); password = login (demo only, like admin / admin).
# Gamma - the Superset built-in role: dashboards and charts
DEMO_USERS = {
    "planner": ("Плановик", "Демо", ("Gamma", "Planning Planner")),
    "director": ("Директор", "Демо", ("Gamma", "Planning Approver", "Planning Period Admin")),
}


def _permission(permission: str, view: str):
    pv = sm.find_permission_view_menu(permission, view)
    if pv is None:
        raise RuntimeError(f"Нет права «{permission} on {view}»: Superset запущен с расширением?")
    return pv


def sync_roles() -> None:
    """Create the roles or reset their permissions to ROLES."""
    for name, permissions in ROLES.items():
        role = sm.find_role(name) or sm.add_role(name)
        role.permissions = [
            _permission("menu_access", MENU),
            # The page loads its bundle page.js from the extensions API
            _permission("can_content", "ExtensionsRestApi"),
            _permission("can_read", PERMISSION_VIEW),
            *(_permission(f"can_{p}", PERMISSION_VIEW) for p in permissions),
        ]
        print(f"{name}: {', '.join(str(pv) for pv in role.permissions)}")
    db.session.commit()


def create_demo_users() -> None:
    """Create the demo users that do not exist yet; existing ones get the missing roles of
    DEMO_USERS (their other roles and the password stay)."""
    for login, (first_name, last_name, role_names) in DEMO_USERS.items():
        roles = [sm.find_role(r) for r in role_names]
        if None in roles:
            raise RuntimeError("Сначала создайте роли: sync_roles()")
        user = sm.find_user(username=login)
        if user is None:
            sm.add_user(login, first_name, last_name, f"{login}@example.com", roles, password=login)
            print(f"{login}: создан, роли {', '.join(role_names)}")
            continue
        missing = [r for r in roles if r not in user.roles]
        user.roles.extend(missing)
        db.session.commit()
        print(f"{login}: уже есть, добавлены роли: {', '.join(r.name for r in missing) or 'нет'}")
