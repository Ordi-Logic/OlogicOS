# OlogicOS — image unique : API + MCP + application web compilée (port 3000).
# Construction : docker build -t ologicos .   |   Usage courant : docker compose up -d

# --- 1. builder : compile le frontend (UI de tous les modules présents ; les dossiers optionnels sont vides dans une release) ---
FROM node:22-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY core ./core
COPY modules ./modules
COPY modules-homelab ./modules-homelab
COPY modules-pro ./modules-pro
COPY modules-enterprise ./modules-enterprise
# Sous-modules optionnels initialisés (build depuis un poste de développement) : le lockfile ne les couvre pas, `npm ci` échouerait.
RUN if ls modules-*/*/package.json >/dev/null 2>&1; then npm install --no-save; else npm ci; fi && npm run build -w @ologicos/frontend

# --- 2. runtime : image légère, dépendances de production uniquement, utilisateur non-root ---
FROM node:22-slim AS runtime
ENV NODE_ENV=production DEPLOYMENT_MODE=docker OLOGICOS_DATA_DIR=/data/ologicos HOST=0.0.0.0 PORT=3000
RUN apt-get update && apt-get install -y --no-install-recommends iputils-ping iproute2 nmap libcap2-bin openssh-client curl ipmitool mariadb-client smbclient ca-certificates postgresql-common \
    # Clients PostgreSQL du dépôt officiel, un par version majeure : postgres-manager prend celui de la version du serveur
    # (un pg_restore plus récent envoie des réglages qu'un serveur plus ancien refuse).
    # `env -u HOST` : le script du dépôt prendrait notre HOST=0.0.0.0 pour le nom du dépôt.
    && mkdir -p /usr/share/man/man1 /usr/share/man/man7 \
    && env -u HOST /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
    && apt-get install -y --no-install-recommends postgresql-client-14 postgresql-client-15 postgresql-client-16 postgresql-client-17 postgresql-client-18 postgresql-client-19 \
    # mongodump / mongorestore (mongodb-manager). Le dépôt officiel MongoDB ne les publie pour Debian qu'en amd64.
    && if [ "$(dpkg --print-architecture)" = amd64 ]; then \
         curl -fsSL https://pgp.mongodb.com/server-8.0.asc -o /usr/share/keyrings/mongodb-server.asc \
         && echo 'deb [signed-by=/usr/share/keyrings/mongodb-server.asc] https://repo.mongodb.org/apt/debian bookworm/mongodb-org/8.0 main' > /etc/apt/sources.list.d/mongodb-tools.list \
         && apt-get update && apt-get install -y --no-install-recommends mongodb-database-tools; \
       fi \
    && rm -rf /var/lib/apt/lists/* \
    && setcap cap_net_raw,cap_net_admin+eip "$(command -v nmap)" \
    && setcap cap_net_bind_service+ep "$(command -v node)" \
    && useradd --system --create-home --uid 10001 --shell /usr/sbin/nologin ologicos \
    && mkdir -p /data/ologicos && chown -R ologicos:ologicos /data/ologicos
WORKDIR /app
COPY package.json package-lock.json ./
COPY core/backend/package.json core/backend/
COPY core/frontend/package.json core/frontend/
COPY core/shared/package.json core/shared/
COPY modules ./modules
COPY modules-homelab ./modules-homelab
COPY modules-pro ./modules-pro
COPY modules-enterprise ./modules-enterprise
# Les modules déclarent leurs propres dépendances (@peculiar/x509, pdfkit, bson…) : leurs workspaces doivent aussi être installés,
# sinon le module est ignoré au démarrage (« Cannot find package »). Le frontend reste exclu (compilé dans le builder).
RUN set -e; W=""; for f in modules*/*/package.json; do W="$W -w $(dirname "$f")"; done; \
    CMD=ci; if ls modules-*/*/package.json >/dev/null 2>&1; then CMD="install --no-save"; fi; \
    npm $CMD --omit=dev -w @ologicos/backend -w @ologicos/shared $W --include-workspace-root
# Pas de « chown -R /app » : il récrit tout node_modules dans une couche de plus (minutes, aucune sortie). Les fichiers de l'appli sont
# lisibles par tous ; seuls le dossier racine et les copies qui suivent npm ci appartiennent à l'utilisateur non-root.
RUN chown ologicos:ologicos /app
COPY --chown=ologicos:ologicos core/backend ./core/backend
COPY --chown=ologicos:ologicos core/shared ./core/shared
# Sources du frontend : un lot du catalogue de modules recompile l'interface à côté de l'image (npm télécharge alors les outils de build).
COPY --chown=ologicos:ologicos core/frontend ./core/frontend
COPY --chown=ologicos:ologicos --from=builder /app/core/frontend/dist ./core/frontend/dist
COPY --chown=ologicos:ologicos --from=builder /app/core/frontend/build-modules.json ./core/frontend/build-modules.json
# Extension navigateur : le ZIP téléchargé depuis le profil est assemblé à la demande à partir de ces sources.
COPY --chown=ologicos:ologicos extension ./extension
# Identifiant de l'image : un build de modules fait pour une autre image est ignoré. Dérivé du contenu (même contenu = même identifiant).
RUN find package.json package-lock.json core extension modules modules-homelab modules-pro modules-enterprise -type f -not -path '*/node_modules/*' -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-32 > /tmp/image-id \
    && install -o ologicos -g ologicos -m 0644 /tmp/image-id /app/.image-id && rm /tmp/image-id \
    && mkdir -p /srv/ologicos/builds && chown -R ologicos:ologicos /srv/ologicos
USER ologicos
VOLUME ["/data/ologicos"]
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health >/dev/null || exit 1
# Superviseur : lance le build de modules actif (ou l'image) et revient en arrière si un lot échoue.
CMD ["node", "core/backend/scripts/docker-supervisor.mjs"]
