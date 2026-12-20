"""URLs of the page bundles (page.js, flexrep.js) served from the extension's dist."""
import hashlib

EXTENSION_ID = "ssip.planning"
ASSETS_URL = "/api/v1/extensions/ssip/planning"


def _bundle_version(bundle: str) -> str:
    """Content hash of the bundle, so the browser reloads it after a rebuild."""
    try:
        from superset.extensions.utils import get_extensions  # host internals

        content = get_extensions()[EXTENSION_ID].frontend.get(bundle, b"")
        return hashlib.md5(content).hexdigest()[:12]  # noqa: S324 (cache key only)
    except Exception:  # pylint: disable=broad-except
        return "0"


def bundle_url(bundle: str) -> str:
    return f"{ASSETS_URL}/{bundle}?v={_bundle_version(bundle)}"
