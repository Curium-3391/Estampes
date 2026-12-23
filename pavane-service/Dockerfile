# syntax=docker/dockerfile:1
# The Pavane circuit engine for Estampes: the Pavane SDK plus ngspice behind a
# Unix socket. compose.pavane.yaml gives it no network at all.
#
# The SDK is not on a package index. Pass a checkout of its `sdk/` folder as the
# `pavane-sdk` build context (see README.md); nothing of it is copied into this
# repository. sdk.pin fixes which one is accepted.
#
# Ubuntu 24.04 for its ngspice 42, the version the SDK's measurements are
# validated with.
ARG BASE_IMAGE=ubuntu:24.04
FROM ${BASE_IMAGE}
ARG NGSPICE_VERSION=42+ds-3build1
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 \
    ESTAMPES_PAVANE_SOCKET=/run/estampes-pavane/pavane.sock ESTAMPES_PAVANE_ALLOWED_UID=1000 \
    PATH=/opt/venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv "ngspice=${NGSPICE_VERSION}" \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/venv
WORKDIR /app
COPY requirements.lock ./
RUN pip install --require-hashes -r requirements.lock
COPY estampes_pavane ./estampes_pavane
COPY sdk.pin ./
# Only the SDK that sdk.pin names gets in. Leftover build folders of the
# checkout are dropped, and file modes and timestamps are fixed so the same
# sources give the same wheel.
COPY --from=pavane-sdk . /tmp/pavane-sdk
RUN rm -rf /tmp/pavane-sdk/build /tmp/pavane-sdk/src/*.egg-info \
 && find /tmp/pavane-sdk -name __pycache__ -prune -exec rm -rf {} + \
 && chmod -R u=rwX,go=rX /tmp/pavane-sdk \
 && SOURCE_DATE_EPOCH=315532800 pip wheel --no-deps --no-build-isolation -w /opt/wheel /tmp/pavane-sdk \
 && pip install --no-deps /opt/wheel/*.whl \
 && python -m estampes_pavane.pin check sdk.pin /opt/wheel/*.whl \
 && rm -rf /tmp/pavane-sdk
# Same uid as the Estampes image's "node" user, so the socket (mode 0600)
# is reachable by Estampes and by nothing else. ubuntu:24.04 ships uid 1000.
RUN mkdir -p /run/estampes-pavane && chown 1000:1000 /run/estampes-pavane
USER 1000:1000
VOLUME ["/run/estampes-pavane"]
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 CMD ["python", "-m", "estampes_pavane.healthcheck"]
CMD ["python", "-m", "estampes_pavane"]
