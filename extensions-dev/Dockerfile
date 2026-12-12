# Toolchain for Superset extension development (no tools on the host).
# Versions match apache/superset:6.1.0:
#   Node 22.22.0 (superset-frontend/.nvmrc), CLI + core 0.1.0rc3 (superset-extensions-cli, superset-core)
FROM node:22.22.0-bookworm

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3-venv \
 && rm -rf /var/lib/apt/lists/*

ARG EXT_CLI_VERSION=0.1.0rc3
ARG SUPERSET_CORE_VERSION=0.1.0rc3
RUN python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir \
      "apache-superset-extensions-cli==${EXT_CLI_VERSION}" \
      "apache-superset-core==${SUPERSET_CORE_VERSION}"
ENV PATH="/opt/venv/bin:${PATH}"

# `superset-extensions dev` without the Linux read-event rebuild loop (see the script)
COPY superset-extensions-dev.py /opt/superset-extensions-dev.py

# node image already has user "node" with uid/gid 1000 (matches the host user)
USER node
WORKDIR /workspace
