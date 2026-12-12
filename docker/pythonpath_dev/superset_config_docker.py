# Local Superset config overrides (imported at the end of docker/pythonpath_dev/superset_config.py)

# Base docker config sets ALERT_REPORTS and DATASET_FOLDERS; keep them and enable extensions.
FEATURE_FLAGS = {
    "ALERT_REPORTS": True,
    "DATASET_FOLDERS": True,
    "ENABLE_EXTENSIONS": True,
}

# Extensions dev mode: load extensions straight from disk (./extensions is mounted at /app/extensions).
# Superset reads <path>/dist/, which `superset-extensions dev` keeps rebuilt.
LOCAL_EXTENSIONS = [
    "/app/extensions/planning",
]
