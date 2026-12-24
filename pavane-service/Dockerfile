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

# SKY130 device models: only the 1.8 V nfet and pfet, taken unchanged from
# google/skywater-pdk-libs-sky130_fd_pr at f62031a1 (Apache-2.0,
# LICENSE kept beside them) and checked by hash. sky130/sky130.lib.spice is our
# own entry file, which includes just these. The full library takes about 20 s
# to load per ngspice run; this subset gives the same readings in a fraction.
FROM ${BASE_IMAGE} AS sky130
ADD --checksum=sha256:cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/LICENSE /sky130/LICENSE
ADD --checksum=sha256:6200b50c14eebb68d8009ca68e452d4c045e2d25d7438ee417c155883527fd7c \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/models/parameters/lod.spice /sky130/parameters/lod.spice
ADD --checksum=sha256:0c03b2e5727c414942f1d2b27e19a68724fb84be90b2c73b361ad41779311130 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__tt.corner.spice /sky130/cells/sky130_fd_pr__nfet_01v8__tt.corner.spice
ADD --checksum=sha256:3d706d50cf2e57175aea78bcf27e4ee07d9f750b154a4b06e6090531364a831b \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__tt.pm3.spice /sky130/cells/sky130_fd_pr__nfet_01v8__tt.pm3.spice
ADD --checksum=sha256:896cd2d75e86826556819d92048c99a14bab6b9e4ae9d9295519a1bd64a3210f \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__ss.corner.spice /sky130/cells/sky130_fd_pr__nfet_01v8__ss.corner.spice
ADD --checksum=sha256:5280e1a07ed54547a4393008dccc4c3c1640920a5741f507ad7db9467b809114 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__ss.pm3.spice /sky130/cells/sky130_fd_pr__nfet_01v8__ss.pm3.spice
ADD --checksum=sha256:440a5b78e0aa92f9cae53a7fc750493211c9e08dbdf0169de8396de0a53e7c55 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__ff.corner.spice /sky130/cells/sky130_fd_pr__nfet_01v8__ff.corner.spice
ADD --checksum=sha256:6b7859f53968eb8bd82a8febb6ab252bb98c550b6f2c3f743db9d9728c304405 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__ff.pm3.spice /sky130/cells/sky130_fd_pr__nfet_01v8__ff.pm3.spice
ADD --checksum=sha256:304ad8f1cb845c4e9f638d07a04bb1c7a350a6e04084f858c45af7ac3a4d294c \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__sf.corner.spice /sky130/cells/sky130_fd_pr__nfet_01v8__sf.corner.spice
ADD --checksum=sha256:983078df46b52f41a85a07d83f27bef2baefbed1fdcd05fa8d7aaef2ddb83c59 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__sf.pm3.spice /sky130/cells/sky130_fd_pr__nfet_01v8__sf.pm3.spice
ADD --checksum=sha256:d87e32075fa5b2616fd07e3f6309ef43eebe866e14c3404ea3928ee3631d6664 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__fs.corner.spice /sky130/cells/sky130_fd_pr__nfet_01v8__fs.corner.spice
ADD --checksum=sha256:9f3d40240b7ab8d51a1905f2ebcb20f9e3a2b10ea1a0664f10707016e488f966 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__fs.pm3.spice /sky130/cells/sky130_fd_pr__nfet_01v8__fs.pm3.spice
ADD --checksum=sha256:24a3b29d7d7f26f99098811c31eb5497950a3aed520ab83768a96f35467fe818 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/nfet_01v8/sky130_fd_pr__nfet_01v8__mismatch.corner.spice /sky130/cells/sky130_fd_pr__nfet_01v8__mismatch.corner.spice
ADD --checksum=sha256:641d251a08bf9ddcfc67ba4bd4698ae1978d09447eb6ebf90055fdf3d21917ab \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__tt.corner.spice /sky130/cells/sky130_fd_pr__pfet_01v8__tt.corner.spice
ADD --checksum=sha256:bf40d8c358fc11998f60f3734208dce44c206b0007a51c7bb5680f55d41a5c55 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__tt.pm3.spice /sky130/cells/sky130_fd_pr__pfet_01v8__tt.pm3.spice
ADD --checksum=sha256:8d8b59726b48aa7a435b8f9bf0d0ecce0cef9f6359d4bb206f0a31306712e310 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__ss.corner.spice /sky130/cells/sky130_fd_pr__pfet_01v8__ss.corner.spice
ADD --checksum=sha256:52afa3f88f9c2ed7069990160e13aab8ae464b047a9efea7ef51a93510986e60 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__ss.pm3.spice /sky130/cells/sky130_fd_pr__pfet_01v8__ss.pm3.spice
ADD --checksum=sha256:30ba71bde4024ff291a68352930bf2fc3e07f627efb090e1575b9dbd7b6e75da \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__ff.corner.spice /sky130/cells/sky130_fd_pr__pfet_01v8__ff.corner.spice
ADD --checksum=sha256:7c701f17c39f0649fbc64397f64df00f04355e8aade2f16a375ff17a16966fe8 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__ff.pm3.spice /sky130/cells/sky130_fd_pr__pfet_01v8__ff.pm3.spice
ADD --checksum=sha256:857ce650534be04b5663787f03302f580624d6a6a477d27e293cf6ae93fc7d2f \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__sf.corner.spice /sky130/cells/sky130_fd_pr__pfet_01v8__sf.corner.spice
ADD --checksum=sha256:7de7bcc0f24e98f539835b5f13c4b7c36c89264fe35ed9b21e95d6ad9f275bdc \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__sf.pm3.spice /sky130/cells/sky130_fd_pr__pfet_01v8__sf.pm3.spice
ADD --checksum=sha256:b3dc4e47f87a780ed7de8126839ca4620454b6de85307341672c903b0c164d01 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__fs.corner.spice /sky130/cells/sky130_fd_pr__pfet_01v8__fs.corner.spice
ADD --checksum=sha256:73b33216e4862421728ebd4e46f2ab7b3db56187893842ffe341398e2c345649 \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__fs.pm3.spice /sky130/cells/sky130_fd_pr__pfet_01v8__fs.pm3.spice
ADD --checksum=sha256:f4d560668712678ea60641de923fce7691e64acda951949f840986837c31741a \
  https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_pr/f62031a1be9aefe902d6d54cddd6f59b57627436/cells/pfet_01v8/sky130_fd_pr__pfet_01v8__mismatch.corner.spice /sky130/cells/sky130_fd_pr__pfet_01v8__mismatch.corner.spice
COPY sky130/sky130.lib.spice /sky130/
# Files added by URL are readable by their owner only.
RUN chmod -R u=rwX,go=rX /sky130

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
# A model the deployer mounts instead is named by overriding PAVANE_SKY130_LIB.
COPY --from=sky130 /sky130 /opt/pavane/sky130
ENV PAVANE_SKY130_LIB=/opt/pavane/sky130/sky130.lib.spice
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
# Every corner must load both transistors as the user the service runs as.
RUN set -e; cd /tmp; for c in tt ss ff sf fs; do \
      printf '%s\n' check ".lib \"$PAVANE_SKY130_LIB\" $c" 'vd d 0 0.9' \
        'xn d d 0 0 sky130_fd_pr__nfet_01v8 w=1 l=0.15' 'xp 0 0 d d sky130_fd_pr__pfet_01v8 w=1 l=0.15' \
        '.control' 'op' 'print i(vd)' '.endc' '.end' > sky130.cir; \
      ngspice -b sky130.cir > sky130.log 2>&1 && grep -q '^i(vd) = ' sky130.log || { cat sky130.log; exit 1; }; \
    done; rm sky130.cir sky130.log
VOLUME ["/run/estampes-pavane"]
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 CMD ["python", "-m", "estampes_pavane.healthcheck"]
CMD ["python", "-m", "estampes_pavane"]
