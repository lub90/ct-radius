# ============================
# 0) Node from the official image
# ============================
# Pinned by version and digest (bumped by hand, like the lockfiles). Only files are copied out of this stage, so
# the Debian userland of the node image does not matter; official Node builds need glibc >= 2.28 (Ubuntu 24.04: 2.39).
FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS node


# ============================
# 1) Base stage: Ubuntu + Node
# ============================
FROM ubuntu:24.04 AS base

ARG DEBIAN_FRONTEND=noninteractive

# Changes with every day of a build (setup/build-docker.sh), so that this layer and all after it, the FreeRADIUS package
# included, are built again with the current updates instead of coming from Docker's cache. --error-on=any: a package list
# that can't be loaded (e.g. only the security updates) stops the build instead of going unnoticed.
ARG PACKAGES_DATE=unset

RUN echo "Packages as of $PACKAGES_DATE" && apt-get update --error-on=any && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Node comes from the official image instead of a curl | bash setup script; the binary is self-contained.
# It lives in /usr/bin because freeradius-configs/inner-tunnel execs /usr/bin/node (the path of the old image);
# /usr/bin is on PATH, so npm's "#!/usr/bin/env node" and every plain "node" still work.
COPY --from=node /usr/local/bin/node /usr/bin/node


# ============================
# 2) Build stage
# ============================

FROM base AS build

# npm is needed only here (the runtime stage never runs npm): the node image keeps it in lib/node_modules
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

WORKDIR /app

# ct-utils is a git dependency (github:lub90/ct-utils#v0.1.1, resolved over https in the lockfile): npm clones it
# and builds it on install, so git and the CA certificates are needed here. Only this stage gets git: the runtime
# stage receives the finished node_modules below and never runs npm, so it needs neither git nor network access.
RUN apt-get update --error-on=any && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

# Copy package files
COPY ./typescript/package*.json ./

# Install ALL dependencies (including dev; ct-utils builds itself with the typescript from its own dev dependencies)
RUN npm ci

# Copy source
COPY ./typescript/tsconfig.json ./
COPY ./typescript/src ./src

# Build TypeScript → dist/
RUN npm run build

# Drop the dev dependencies; the remaining node_modules (ct-utils included) is copied to the runtime stage
RUN npm prune --omit=dev


# ============================
# 3) Runtime stage
# ============================
FROM base AS runtime

# Create app directory
WORKDIR /ct-radius

# Copy package files
COPY ./typescript/package*.json ./

# Production dependencies only, installed in the build stage (see the git note there)
COPY --from=build /app/node_modules ./node_modules

# Copy compiled output
COPY --from=build /app/dist ./dist



# Add a freerad user with a fixed id. 65998 lies outside the ranges hosts hand out themselves (system 100-999,
# users 1000-60000, systemd 60001-65535, rootless containers from 100000), so on the host group 65998 belongs to no
# one else (set-permissions.sh gives it read access to the secrets). -l: no lastlog/faillog entry for the large uid.
RUN groupadd -g 65998 freerad && \
    useradd -l -u 65998 -g freerad -s /bin/bash -m freerad


# Install freeradius in version 3.0 or above
# We tested it with version 3.2.5, yet it should hopefully work with every running version...
RUN apt-get update --error-on=any && apt-get install -y freeradius \
    && rm -rf /var/lib/apt/lists/*


# Copy the config files to freeradius
# The default settings of freeradius
COPY ./freeradius-configs/default /etc/freeradius/3.0/sites-enabled/default
# Copy over the custom attributes
COPY ./freeradius-configs/dictionary /etc/freeradius/3.0/dictionary
# Override the eap file which contains the password to the certificates
COPY ./freeradius-configs/eap /etc/freeradius/3.0/mods-enabled/eap
# Answer cache: a successful ct-radius answer is reused for 15 minutes
COPY ./freeradius-configs/ct_answer_cache /etc/freeradius/3.0/mods-enabled/ct_answer_cache
# Limits of failed logins: the counters and the policies that use them
COPY ./freeradius-configs/ct_login_counters /etc/freeradius/3.0/mods-enabled/ct_login_counters
COPY ./freeradius-configs/ct_login_limits /etc/freeradius/3.0/policy.d/ct_login_limits
# One line per login with its result in radius.log
COPY ./freeradius-configs/ct_login_log /etc/freeradius/3.0/mods-enabled/ct_login_log
COPY ./freeradius-configs/ct_login_result /etc/freeradius/3.0/policy.d/ct_login_result
# At most 8 requests at a time (the package: 32), as each login can run ct-radius. More wait in FreeRADIUS' queue.
RUN sed -i -E 's/^(\s*max_servers = )[0-9]+$/\18/' /etc/freeradius/3.0/radiusd.conf \
    && grep -qE '^\s*max_servers = 8$' /etc/freeradius/3.0/radiusd.conf
# ct-radius answers every request itself: no proxying, and the package's example realms and servers are not loaded
RUN sed -i -E -e 's/^(proxy_requests\s*= )yes$/\1no/' -e '/^\$INCLUDE proxy\.conf$/d' /etc/freeradius/3.0/radiusd.conf \
    && grep -qE '^proxy_requests\s*= no$' /etc/freeradius/3.0/radiusd.conf && ! grep -qE '^\s*\$INCLUDE proxy' /etc/freeradius/3.0/radiusd.conf
# Requests without a Message-Authenticator get no answer (the package: only once a client has sent one). WiFi logins always
# have one, the EAP standard asks for it.
RUN sed -i -E 's/^(\s*require_message_authenticator = )auto$/\1yes/' /etc/freeradius/3.0/radiusd.conf \
    && grep -qE '^\s*require_message_authenticator = yes$' /etc/freeradius/3.0/radiusd.conf
# Copy the inner tunnel settings, where the node js script is invoked
COPY ./freeradius-configs/inner-tunnel /etc/freeradius/3.0/sites-available/inner-tunnel
# Remove the allowed clients, we mount the clients file in the compose file
RUN rm /etc/freeradius/3.0/clients.conf

# Setup the certificates and all that stuff
# Firstly, delete everything in the certificate directory
RUN rm -r -f /etc/freeradius/3.0/certs/*
# No need to copy the new certificates over, we mount them in the compose file

# Shared cache directory (a named volume is mounted here and inherits this ownership)
RUN mkdir -p /ct-radius/cache

# Make sure the whole folder is owned by freerad so that it can access everything
RUN chown -R freerad:freerad /ct-radius

# Start freeradius
WORKDIR /
# First a start check: ct-radius loads the config and the keys with their passphrases (no network call) and writes one
# line to the container log (`docker compose logs ct-radius-server`): "ct-radius check: OK ..." or
# "ct-radius check failed: ...". FreeRADIUS starts either way, so guest logins keep working while member logins wait for
# the fix. Guest logins do stop when ct-groups has no member list yet and can't load one: without it ct-radius can't tell
# whether a name belongs to a member (intended). A log file the logins can't write is reported there, too. The check runs
# as the user of the logins (setpriv), because root could read and write everything.
# -f: foreground. FreeRADIUS logs to /var/log/freeradius/radius.log (the package's radiusd.conf); the compose file
# bind-mounts that file to radius.log in the container's folder.
CMD ["/bin/sh", "-c", "setpriv --reuid=freerad --regid=freerad --init-groups --no-new-privs node /ct-radius/dist/index.js check --config /ct-radius/config.json --env /ct-radius/.env --log /ct-radius/authorize.log; exec freeradius -f"]


